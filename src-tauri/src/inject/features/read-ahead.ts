import type { ActivityTracker } from '../dom/activity.ts';
import type { FMessSettings } from '../globals.ts';
import { int64, moduleFunction, type Runtime } from '../runtime.ts';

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
  activity: Pick<ActivityTracker, 'isIdle' | 'waitUntilIdle'>;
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
  let started = false;
  let warmTimer: ReturnType<typeof rt.setTimeout> | null = null;
  let lastWarm = 0;
  let skipGap = false;

  const canWarmNow = (): boolean => !doc.hidden && deps.activity.isIdle(WARM.idleMs);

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
      const ts = now();
      while (asks[0] !== undefined && asks[0] < ts - 3600e3) asks.shift();
      if (asks.length >= WARM.plainPerHour) return true;
      asks.push(ts);
      askedAt.set(String(int64(chat.threadKey)), ts);
      const query = moduleFunction(win.require?.('LSIssueMessagesRangeQueryStoredProcedure')) as (
        store: unknown,
        args: unknown,
      ) => unknown;
      const factory = moduleFunction(win.require?.('LSFactory')) as (tx: unknown) => unknown;
      const before = win.require?.('LSIntEnum').ofNumber(0);
      await db.runInTransaction(
        (tx) => query(factory(tx), { direction: before, referenceTimestampMs: range.minTimestampMs, threadKey: chat.threadKey }),
        'readwrite',
      );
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
  ): Promise<void> => {
    const ts = now();
    const activity = int64(chat.lastActivityTimestampMs);
    const cached = warmedSecureAt.get(key);
    if (cached && cached.activity === activity && ts - cached.at < WARM.secureAgainMs) return;
    if (!(await ReQL.firstAsync(ReQL.fromTableAscending(db.tables.mi_act_mapping_table).getKeyRange(chat.threadKey)))) return;
    const { preloadSecureMessages } = win.require?.('MAWPreloadSecureMessages');
    await Promise.race([
      preloadSecureMessages(db, chat.threadKey, WARM.messages, chat.authorityLevel),
      rt.pause(15000),
    ]);
    warmedSecureAt.set(key, { at: now(), activity });
    await rt.pause(WARM.secureGapMs);
  };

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
    rt.setInterval(() => {
      if (!doc.hidden) scheduleWarm(0);
    }, 4 * 60 * 1000);
    try {
      await rt.loadModules(['ReQL', 'LSDatabaseSingleton']);
      const db = await win.require?.('LSDatabaseSingleton').LSDatabaseSingleton;
      win.require?.('ReQL').fromTableAscending(db.tables.threads).subscribe(() => scheduleWarm(WARM.retryMs));
    } catch {}
  };

  const onListReady = (): void => {
    if (started || !warmChats || win.opener) return;
    started = true;
    void startWarming();
  };

  return { onListReady };
}
