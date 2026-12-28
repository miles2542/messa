import type { ActivityTracker } from '../dom/activity.ts';
import type { FMessSettings } from '../globals.ts';
import { int64, int64Key, moduleFunction, type Runtime } from '../runtime.ts';

const WARM = {
  chats: 12,
  messages: 40,
  plainRounds: 2,
  plainGapMs: 1200,
  plainPerHour: 60,
  plainAgainMs: 5 * 60 * 1000,
  secureGapMs: 200,
  secureAgainMs: 10 * 60 * 1000,
  securePruneMs: 30 * 60 * 1000,
  bootDelayMs: 15_000,
  idleMs: 3_000,
  idleSliceTimeoutMs: 2_000,
  retryMs: 5_000,
  minGapMs: 20_000,
};

const INTENT = {
  hoverDebounceMs: 90,
  focusDebounceMs: 50,
  scrollSuppressMs: 250,
  secureMessages: 25,
  plainMinCached: 20,
  switchingFallbackMs: 600,
};

const ATTR_SWITCHING = 'data-fmess-switching';
const ID_SWITCHING_STYLE = 'fmess-switching-style';
const CHAT_LINK_SELECTOR = '[data-fmess-list] a[href*="/t/"]';
const THREAD_PATH_RE = /\/messages\/(?:e2ee\/)?t\/(\d+)/;

const WARM_MODULES = [
  'ReQL',
  'LSDatabaseSingleton',
  'LSFactory',
  'LSIntEnum',
  'LSIssueMessagesRangeQueryStoredProcedure',
  'LSMessagingThreadTypeUtil',
];
const SECURE_MODULES = ['MAWPreloadSecureMessages'];
const AUTHORITATIVE = 80n;
const HIDDEN_ROW = 2n;

export interface ReadAheadDeps {
  activity: Pick<ActivityTracker, 'isIdle' | 'waitUntilIdle'> & Partial<Pick<ActivityTracker, 'lastScrollAt'>>;
  onChatsPage: () => boolean;
  now?: () => number;
}

export interface ReadAheadHandle {
  onListReady: () => void;
}

export function installReadAhead(rt: Runtime, settings: FMessSettings, deps: ReadAheadDeps): ReadAheadHandle {
  const { win, doc, nav, loc } = rt;
  const now = deps.now ?? Date.now;
  let warmChats = settings.warmChats !== false;
  try {
    const changed = localStorage.getItem('fmess.warmChats');
    if (changed !== null) warmChats = changed !== '0';
  } catch {}

  const askedAt = new Map<string, number>();
  const warmedSecureAt = new Map<string, { at: number; activity: bigint }>();
  const asks: number[] = [];
  let warming = false;
  let intentPreloading = false;
  let started = false;
  let warmTimer: ReturnType<typeof rt.setTimeout> | null = null;
  let hoverTimer: ReturnType<typeof rt.setTimeout> | null = null;
  let hoverLink: HTMLAnchorElement | null = null;
  let focusTimer: ReturnType<typeof rt.setTimeout> | null = null;
  let switchingLink: HTMLAnchorElement | null = null;
  let switchingFromPath: string | null = null;
  let switchingTimer: ReturnType<typeof rt.setTimeout> | null = null;
  let lastWarm = 0;
  let skipGap = false;

  const canWarmNow = (): boolean => !doc.hidden && deps.activity.isIdle(WARM.idleMs);
  const currentThreadId = (): string | null => loc.pathname.match(/\/t\/(\d+)/)?.[1] ?? null;
  const extractThreadId = (href: string | null | undefined): string | null => href?.match(THREAD_PATH_RE)?.[1] ?? null;
  const isRecentlyScrolling = (): boolean => {
    const lastScroll = deps.activity.lastScrollAt?.() ?? 0;
    return lastScroll > 0 && rt.perf.now() - lastScroll < INTENT.scrollSuppressMs;
  };
  const findChatLink = (target: EventTarget | null): HTMLAnchorElement | null => {
    if (!target || typeof (target as Element).closest !== 'function') return null;
    return (target as Element).closest<HTMLAnchorElement>(CHAT_LINK_SELECTOR);
  };
  const containsNode = (parent: Element | null, child: EventTarget | null): boolean =>
    Boolean(parent && child && typeof parent.contains === 'function' && parent.contains(child as Node));

  const pruneCaches = (ts: number): void => {
    for (const [key, at] of askedAt) {
      if (ts - at > WARM.plainAgainMs) askedAt.delete(key);
    }
    for (const [key, entry] of warmedSecureAt) {
      if (ts - entry.at > WARM.securePruneMs) warmedSecureAt.delete(key);
    }
  };

  const recentChats = async (db: { tables: Record<string, unknown> }, ReQL: typeof window.require extends undefined ? never : ReturnType<NonNullable<typeof window.require>>) => {
    const util = win.require?.('LSMessagingThreadTypeUtil');
    const threads = db.tables.threads as { index: (name: string) => unknown };
    const rows = (await ReQL.toArrayAsync(
      ReQL.fromTableDescending(threads.index('lastActivityTimestampMs')).take(WARM.chats * 3),
    )) as Array<Record<string, unknown>>;
    return rows
      .filter((chat) => util.isMessengerOrE2EEInbox(chat.folderName) && util.isOpenOrArmadilloFnFThread(chat))
      .filter((chat) => (!chat.isHidden || util.isArmadilloSecure(chat.threadType)) && !chat.isDisappearingMode)
      .filter((chat) => int64(chat.authorityLevel) === AUTHORITATIVE)
      .slice(0, WARM.chats)
      .map((chat) => ({ chat, secure: Boolean(util.isArmadilloSecure(chat.threadType)) }));
  };

  const newestRange = (db: { tables: Record<string, unknown> }, ReQL: ReturnType<NonNullable<typeof window.require>>, chat: Record<string, unknown>) =>
    ReQL.firstAsync(ReQL.fromTableDescending(db.tables.messages_ranges_v2__generated).getKeyRange(chat.threadKey));

  const rowsInRange = async (
    db: { tables: Record<string, unknown> },
    ReQL: ReturnType<NonNullable<typeof window.require>>,
    chat: Record<string, unknown>,
    range: { minTimestampMs?: unknown },
  ): Promise<number> => {
    const rows = (await ReQL.toArrayAsync(
      ReQL.fromTableDescending(db.tables.messages).getKeyRange(chat.threadKey).take(WARM.messages + 10),
    )) as Array<Record<string, unknown>>;
    const from = int64(range.minTimestampMs);
    return rows.filter(
      (row) => int64(row.timestampMs) >= from && row.isCollapsed !== true && int64(row.messageRenderingType) !== HIDDEN_ROW,
    ).length;
  };

  const tryClaimPlainBudget = (key: string): boolean => {
    const ts = now();
    while (asks[0] !== undefined && asks[0] < ts - 3600e3) asks.shift();
    if (asks.length >= WARM.plainPerHour) return false;
    asks.push(ts);
    askedAt.set(key, ts);
    return true;
  };

  const issuePlainRangeQuery = async (
    db: { tables: Record<string, unknown>; runInTransaction: (fn: (tx: unknown) => unknown, mode: string) => Promise<unknown> },
    chat: Record<string, unknown>,
    minTimestampMs: unknown,
  ): Promise<void> => {
    const query = moduleFunction(win.require?.('LSIssueMessagesRangeQueryStoredProcedure')) as (
      store: unknown,
      args: unknown,
    ) => unknown;
    const factory = moduleFunction(win.require?.('LSFactory')) as (tx: unknown) => unknown;
    const before = win.require?.('LSIntEnum').ofNumber(0);
    await db.runInTransaction(
      (tx) => query(factory(tx), { direction: before, referenceTimestampMs: minTimestampMs, threadKey: chat.threadKey }),
      'readwrite',
    );
  };

  const warmPlainChat = async (
    db: { tables: Record<string, unknown>; runInTransaction: (fn: (tx: unknown) => unknown, mode: string) => Promise<unknown> },
    ReQL: ReturnType<NonNullable<typeof window.require>>,
    chat: Record<string, unknown>,
  ): Promise<boolean> => {
    for (let round = 0; round < WARM.plainRounds; round++) {
      if (!canWarmNow()) return false;
      const range = (await newestRange(db, ReQL, chat)) as {
        hasMoreBefore?: boolean;
        isLoadingBefore?: boolean;
        minTimestampMs?: unknown;
      } | null;
      if (!range || !range.hasMoreBefore || range.isLoadingBefore) return true;
      if ((await rowsInRange(db, ReQL, chat, range)) >= WARM.messages) return true;
      if (!tryClaimPlainBudget(String(int64(chat.threadKey)))) return true;
      await issuePlainRangeQuery(db, chat, range.minTimestampMs);
      for (
        let wait = 0;
        wait < 20 && ((await newestRange(db, ReQL, chat)) as { isLoadingBefore?: boolean } | null)?.isLoadingBefore;
        wait++
      ) {
        if (!canWarmNow()) return false;
        await rt.pause(300);
      }
      await rt.pause(WARM.plainGapMs);
    }
    return true;
  };

  const warmSecureChat = async (
    db: { tables: Record<string, unknown> },
    ReQL: ReturnType<NonNullable<typeof window.require>>,
    chat: Record<string, unknown>,
    key: string,
    messageCount = WARM.messages,
    pauseAfter = true,
  ): Promise<void> => {
    const ts = now();
    const activity = int64(chat.lastActivityTimestampMs);
    const cached = warmedSecureAt.get(key);
    if (cached && cached.activity === activity && ts - cached.at < WARM.secureAgainMs) return;
    if (!(await ReQL.firstAsync(ReQL.fromTableAscending(db.tables.mi_act_mapping_table).getKeyRange(chat.threadKey)))) return;
    const { preloadSecureMessages } = win.require?.('MAWPreloadSecureMessages');
    await Promise.race([
      preloadSecureMessages(db, chat.threadKey, messageCount, chat.authorityLevel),
      rt.pause(15000),
    ]);
    warmedSecureAt.set(key, { at: now(), activity });
    if (pauseAfter) await rt.pause(WARM.secureGapMs);
  };

  const warmIntentThread = async (threadId: string): Promise<void> => {
    if (!warmChats || win.opener || doc.hidden || !deps.onChatsPage() || intentPreloading) return;
    if (threadId === currentThreadId()) return;
    intentPreloading = true;
    try {
      pruneCaches(now());
      await rt.loadModules(WARM_MODULES);
      const ReQL = win.require?.('ReQL');
      const db = await win.require?.('LSDatabaseSingleton').LSDatabaseSingleton;
      const chat = (await ReQL.firstAsync(
        ReQL.fromTableAscending(db.tables.threads).getKeyRange(int64Key(threadId)),
      )) as Record<string, unknown> | null;
      if (!chat) return;
      const util = win.require?.('LSMessagingThreadTypeUtil');
      if (!util.isMessengerOrE2EEInbox(chat.folderName) || !util.isOpenOrArmadilloFnFThread(chat)) return;
      const secure = Boolean(util.isArmadilloSecure(chat.threadType));
      if ((!secure && chat.isHidden) || chat.isDisappearingMode) return;
      if (int64(chat.authorityLevel) !== AUTHORITATIVE) return;
      if (secure) {
        const secureReady = await rt.loadModules(SECURE_MODULES).then(
          () => true,
          () => false,
        );
        if (secureReady) await warmSecureChat(db, ReQL, chat, threadId, INTENT.secureMessages, false);
        return;
      }
      if (nav.onLine === false) return;
      if (now() - (askedAt.get(threadId) ?? 0) <= WARM.plainAgainMs) return;
      const range = (await newestRange(db, ReQL, chat)) as {
        hasMoreBefore?: boolean;
        isLoadingBefore?: boolean;
        minTimestampMs?: unknown;
      } | null;
      if (!range || !range.hasMoreBefore || range.isLoadingBefore) return;
      if ((await rowsInRange(db, ReQL, chat, range)) >= INTENT.plainMinCached) return;
      if (!tryClaimPlainBudget(threadId)) return;
      await issuePlainRangeQuery(db, chat, range.minTimestampMs);
    } catch {
    } finally {
      intentPreloading = false;
    }
  };

  const cancelHover = (): void => {
    if (hoverTimer !== null) {
      rt.clearTimeout(hoverTimer);
      hoverTimer = null;
    }
    hoverLink = null;
  };

  const cancelFocus = (): void => {
    if (focusTimer !== null) {
      rt.clearTimeout(focusTimer);
      focusTimer = null;
    }
  };

  const clearSwitching = (): void => {
    if (switchingTimer !== null) {
      rt.clearTimeout(switchingTimer);
      switchingTimer = null;
    }
    if (switchingLink) {
      switchingLink.removeAttribute(ATTR_SWITCHING);
      switchingLink = null;
    }
    switchingFromPath = null;
  };

  const markSwitching = (link: HTMLAnchorElement): void => {
    clearSwitching();
    link.setAttribute(ATTR_SWITCHING, '');
    switchingLink = link;
    switchingFromPath = loc.pathname;
    switchingTimer = rt.setTimeout(clearSwitching, INTENT.switchingFallbackMs);
  };

  const onPossibleRouteChange = (): void => {
    if (switchingLink && loc.pathname !== switchingFromPath) clearSwitching();
  };

  const installSwitchingStyle = (): void => {
    if (typeof rt.withRoot !== 'function' || typeof doc.createElement !== 'function') return;
    rt.withRoot((root) => {
      if (typeof doc.getElementById === 'function' && doc.getElementById(ID_SWITCHING_STYLE)) return;
      const parent = doc.head ?? root;
      if (typeof parent?.appendChild !== 'function') return;
      const style = doc.createElement('style');
      style.id = ID_SWITCHING_STYLE;
      style.textContent = `[data-fmess-list] a[${ATTR_SWITCHING}] { background: var(--hover-overlay, rgba(128, 128, 128, 0.12)) !important; }`;
      parent.appendChild(style);
    });
  };

  const installIntentListeners = (): void => {
    if (win.opener || typeof doc.addEventListener !== 'function') return;
    installSwitchingStyle();

    doc.addEventListener(
      'pointerover',
      (event) => {
        if (!warmChats || doc.hidden) return;
        const link = findChatLink(event.target);
        if (!link) return;
        if (containsNode(link, (event as PointerEvent).relatedTarget)) return;
        const threadId = extractThreadId(link.getAttribute('href') ?? link.href);
        if (!threadId || threadId === currentThreadId()) return;
        if (isRecentlyScrolling()) return;
        cancelHover();
        hoverLink = link;
        hoverTimer = rt.setTimeout(() => {
          hoverTimer = null;
          hoverLink = null;
          if (doc.hidden || isRecentlyScrolling()) return;
          void warmIntentThread(threadId);
        }, INTENT.hoverDebounceMs);
      },
      { passive: true },
    );

    doc.addEventListener(
      'pointerout',
      (event) => {
        if (hoverTimer === null) return;
        if (containsNode(hoverLink, (event as PointerEvent).relatedTarget)) return;
        cancelHover();
      },
      { passive: true },
    );

    doc.addEventListener(
      'focusin',
      (event) => {
        if (!warmChats || doc.hidden) return;
        const link = findChatLink(event.target);
        if (!link) return;
        const threadId = extractThreadId(link.getAttribute('href') ?? link.href);
        if (!threadId || threadId === currentThreadId()) return;
        cancelFocus();
        focusTimer = rt.setTimeout(() => {
          focusTimer = null;
          if (doc.hidden) return;
          void warmIntentThread(threadId);
        }, INTENT.focusDebounceMs);
      },
      { passive: true },
    );

    doc.addEventListener(
      'focusout',
      () => {
        cancelFocus();
      },
      { passive: true },
    );

    doc.addEventListener(
      'pointerdown',
      (event) => {
        if (!warmChats || doc.hidden) return;
        if ((event as PointerEvent).button !== 0) return;
        const link = findChatLink(event.target);
        if (!link) return;
        const threadId = extractThreadId(link.getAttribute('href') ?? link.href);
        if (!threadId || threadId === currentThreadId()) return;
        cancelHover();
        cancelFocus();
        void warmIntentThread(threadId);
      },
      { passive: true },
    );

    doc.addEventListener(
      'click',
      (event) => {
        const click = event as MouseEvent;
        if (click.button !== 0 || click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return;
        const link = findChatLink(click.target);
        if (!link) return;
        const threadId = extractThreadId(link.getAttribute('href') ?? link.href);
        if (!threadId || threadId === currentThreadId()) return;
        markSwitching(link);
      },
      { passive: true, capture: true },
    );

    if (typeof win.addEventListener === 'function') {
      win.addEventListener('popstate', onPossibleRouteChange, { passive: true });
    }
    win.navigation?.addEventListener('currententrychange', onPossibleRouteChange);
    if (win.history) {
      for (const method of ['pushState', 'replaceState'] as const) {
        const original = win.history[method];
        if (typeof original !== 'function') continue;
        win.history[method] = function (this: History, ...args: Parameters<History['pushState']>) {
          const result = original.apply(this, args);
          onPossibleRouteChange();
          return result;
        };
      }
    }
  };

  installIntentListeners();

  const scheduleWarm = (delay: number, bypassGap = false): void => {
    if (!warmChats || warmTimer) return;
    if (bypassGap) skipGap = true;
    warmTimer = rt.setTimeout(() => {
      warmTimer = null;
      const bypass = skipGap;
      skipGap = false;
      if (doc.hidden) return;
      if (!canWarmNow()) {
        scheduleWarm(WARM.retryMs, true);
        return;
      }
      const wait = bypass ? 0 : lastWarm + WARM.minGapMs - now();
      if (wait > 0) {
        scheduleWarm(wait);
        return;
      }
      lastWarm = now();
      void warmRecentChats();
    }, delay);
  };

  const warmRecentChats = async (): Promise<void> => {
    if (warming || !deps.onChatsPage() || nav.onLine === false || doc.hidden) return;
    if (!canWarmNow()) {
      scheduleWarm(WARM.retryMs, true);
      return;
    }
    warming = true;
    let requeue = false;
    try {
      pruneCaches(now());
      await rt.loadModules(WARM_MODULES);
      const ReQL = win.require?.('ReQL');
      const db = await win.require?.('LSDatabaseSingleton').LSDatabaseSingleton;
      const secureReady = await rt.loadModules(SECURE_MODULES).then(
        () => true,
        () => false,
      );
      for (const { chat, secure } of await recentChats(db, ReQL)) {
        if (!canWarmNow()) {
          requeue = true;
          break;
        }
        const idleOk = await deps.activity.waitUntilIdle(WARM.idleMs, WARM.idleSliceTimeoutMs);
        if (!idleOk || !canWarmNow()) {
          requeue = true;
          break;
        }
        const key = String(int64(chat.threadKey));
        if (loc.pathname.match(/\/t\/(\d+)/)?.[1] === key) continue;
        if (secure) {
          if (secureReady) await warmSecureChat(db, ReQL, chat, key);
        } else if (now() - (askedAt.get(key) ?? 0) > WARM.plainAgainMs) {
          if (!(await warmPlainChat(db, ReQL, chat))) {
            requeue = true;
            break;
          }
        }
      }
    } catch {
    } finally {
      warming = false;
      if (requeue && !doc.hidden) scheduleWarm(WARM.retryMs, true);
    }
  };

  const startWarming = async (): Promise<void> => {
    scheduleWarm(WARM.bootDelayMs);
    win.addEventListener('blur', () => {
      if (!doc.hidden) scheduleWarm(2000);
    });
    if (typeof doc.addEventListener === 'function') {
      doc.addEventListener(
        'visibilitychange',
        () => {
          if (!doc.hidden) scheduleWarm(WARM.retryMs);
        },
        { passive: true },
      );
    }
    try {
      await rt.loadModules(['ReQL', 'LSDatabaseSingleton']);
      const db = await win.require?.('LSDatabaseSingleton').LSDatabaseSingleton;
      win.require?.('ReQL').fromTableAscending(db.tables.threads).subscribe(() => scheduleWarm(WARM.retryMs));
    } catch {
      rt.setInterval(() => {
        if (!doc.hidden) scheduleWarm(0);
      }, 4 * 60 * 1000);
    }
  };

  const onListReady = (): void => {
    if (started || !warmChats || win.opener) return;
    started = true;
    void startWarming();
  };

  return { onListReady };
}
