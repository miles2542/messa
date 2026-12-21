import { int64, moduleFunction, type Runtime } from '../runtime.ts';
import {
  ATTR_LIST_PANE,
  ATTR_PIN_ITEM,
  ATTR_PIN_SOURCE,
  ATTR_PINNED_ROW,
  ATTR_THREAD_ID,
  ID_PINNED_FALLBACK_MENU,
  ID_PINNED_STYLE,
} from '../theme/contract.ts';

export interface AccountPins {
  pinned: string[];
  hidden: string[];
  order: string[];
}

export interface ServerPinnedThread {
  id: string;
  lastActivity: number;
}

export interface EffectivePin {
  id: string;
  source: 'synced' | 'local';
}

export interface PinnedMenuSpec {
  action: string;
  label: string;
  icon: string;
  run: () => boolean;
}

export interface PinnedChatsDeps {
  enabled: boolean;
  onChatsPage: () => boolean;
  onSplashReadyChange?: () => void;
  ElementCtor?: typeof Element;
  NodeCtor?: typeof Node;
  KeyboardEventCtor?: typeof KeyboardEvent;
  MutationObserverCtor?: typeof MutationObserver;
}

export interface PinnedChatsController {
  readonly active: boolean;
  splashReady: () => boolean;
  onCurrentUserReady: () => void;
  wrapFactory: (factory: (...args: unknown[]) => unknown) => (...args: unknown[]) => unknown;
  applySettings: () => void;
  // Internal testing hooks present only when active:
  pinnedStore?: {
    subscribe: (listener: () => void) => () => boolean;
    getSnapshot: () => EffectivePin[];
    getIds: () => Set<string>;
  };
  computeEffectivePins?: (serverList: ServerPinnedThread[], local: AccountPins) => EffectivePin[];
  normalizeAccountPins?: (raw: unknown) => AccountPins;
  mergeVisibleOrder?: (previous: readonly string[], reordered: readonly string[], maxOrder?: number) => string[] | null;
  pinThread?: (threadId: string) => boolean;
  unpinThread?: (threadId: string) => boolean;
  movePinnedThread?: (threadId: string, delta: number) => boolean;
  isPinnedListView?: (props: Record<string, unknown> | null | undefined, idToString: (v: unknown) => string) => boolean;
  isServerPinnedThread?: (thread: { threadTags?: unknown } | null | undefined, nativeCheck?: unknown) => boolean;
  createPinnedParts?: (load: (name: string) => unknown) => {
    Section: unknown;
    utils: (original: Record<string, unknown>) => Record<string, unknown>;
    wrapList: (List: unknown) => unknown;
  } | null;
  pinMenuSpecFor?: (threadId: string) => PinnedMenuSpec[];
  noteThreadMenuOpen?: (row: Element) => void;
  injectIntoNativeMenu?: () => boolean;
  clearInjectedMenuItems?: (root?: ParentNode) => void;
  setServerPins?: (list: ServerPinnedThread[]) => void;
  recompute?: (forceEmit?: boolean) => void;
}

const PINNED_SECTION_SLOT = 'cr:34927';
const PINNED_UTILS_MODULE = 'MWLSPinnedThreadUtils';
const INBOX_ENTRY_POINT = 'inboxThreadList';
const PINNED_TAG_BIT = 16384n;
const MAX_PINNED_CHATS = 50;
const MAX_PINNED_ORDER = 100;
const MAX_SERVER_PIN_SCAN = 250;
const MAX_SYNC_ATTEMPTS = 4;
const MAX_HYDRATE_ATTEMPTS = 8;
const MAX_ACCOUNT_RETRY_ATTEMPTS = 8;
const THREAD_ID_RE = /^\d{1,32}$/;
const SYNC_RETRY_DELAYS = [100, 300, 800];
const HYDRATE_RETRY_DELAYS = [200, 500, 1000, 2000, 4000, 4000, 4000];
const ACCOUNT_RETRY_DELAYS = [200, 500, 1000, 2000, 4000, 4000, 4000];
const PIN_SVG_PATH =
  'M16 3a1 1 0 0 1 .7 1.7L15 6.4v3.2l2.4 2.4a1 1 0 0 1-.7 1.7H13v5.8a1 1 0 1 1-2 0v-5.8H7.3a1 1 0 0 1-.7-1.7L9 9.6V6.4L7.3 4.7A1 1 0 0 1 8 3h8Z';

const emptyAccountPins = (): AccountPins => ({ pinned: [], hidden: [], order: [] });

const sanitizePinIds = (list: unknown, limit = MAX_PINNED_CHATS): string[] => {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list) {
    if (out.length >= limit) break;
    const id = typeof raw === 'string' ? raw : '';
    if (THREAD_ID_RE.test(id) && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
};

export const normalizeAccountPins = (raw: unknown): AccountPins => {
  if (!raw || typeof raw !== 'object') return emptyAccountPins();
  const obj = raw as Record<string, unknown>;
  const hidden = sanitizePinIds(obj.hidden, MAX_PINNED_CHATS);
  const hiddenSet = new Set(hidden);
  const pinned = sanitizePinIds(obj.pinned, MAX_PINNED_CHATS).filter((id) => !hiddenSet.has(id));
  const order = sanitizePinIds(obj.order, MAX_PINNED_ORDER).filter((id) => !hiddenSet.has(id));
  return { pinned, hidden, order };
};

export const mergeVisibleOrder = (
  previous: readonly string[],
  reordered: readonly string[],
  maxOrder = MAX_PINNED_ORDER,
): string[] | null => {
  const prevClean = sanitizePinIds(previous, Number.MAX_SAFE_INTEGER);
  const reorderedClean = sanitizePinIds(reordered, Number.MAX_SAFE_INTEGER);
  const reorderedSet = new Set(reorderedClean);
  const merged: string[] = [];
  let cursor = 0;
  for (const id of prevClean) {
    if (reorderedSet.has(id)) {
      const next = reorderedClean[cursor++];
      if (next !== undefined) merged.push(next);
    } else {
      merged.push(id);
    }
  }
  while (cursor < reorderedClean.length) {
    const next = reorderedClean[cursor++];
    if (next !== undefined) merged.push(next);
  }
  return merged.length > maxOrder ? null : merged;
};

export const computeEffectivePins = (serverList: ServerPinnedThread[], local: AccountPins): EffectivePin[] => {
  const hiddenSet = new Set(local.hidden);
  const serverSet = new Set<string>();
  const byId = new Map<string, EffectivePin>();
  const defaults: EffectivePin[] = [];
  for (const entry of serverList) {
    if (!entry?.id || !THREAD_ID_RE.test(entry.id)) continue;
    serverSet.add(entry.id);
    if (hiddenSet.has(entry.id) || byId.has(entry.id)) continue;
    const item: EffectivePin = { id: entry.id, source: 'synced' };
    byId.set(entry.id, item);
    defaults.push(item);
  }
  for (const id of local.pinned) {
    if (serverSet.has(id) || hiddenSet.has(id) || byId.has(id)) continue;
    const item: EffectivePin = { id, source: 'local' };
    byId.set(id, item);
    defaults.push(item);
  }
  if (!local.order.length) return defaults;
  const ordered: EffectivePin[] = [];
  const placed = new Set<string>();
  for (const id of local.order) {
    const item = byId.get(id);
    if (item && !placed.has(id)) {
      placed.add(id);
      ordered.push(item);
    }
  }
  for (const item of defaults) {
    if (!placed.has(item.id)) ordered.push(item);
  }
  return ordered;
};

export const isServerPinnedThread = (
  thread: { threadTags?: unknown } | null | undefined,
  nativeCheck?: unknown,
): boolean => {
  if (!thread) return false;
  if (typeof nativeCheck === 'function') {
    try {
      return Boolean((nativeCheck as (tags: unknown) => unknown)(thread.threadTags));
    } catch {}
  }
  try {
    return (int64(thread.threadTags) & PINNED_TAG_BIT) !== 0n;
  } catch {
    return false;
  }
};

type AnyFn = (...args: unknown[]) => unknown;

const hasMethods = <const K extends string>(
  value: unknown,
  names: readonly K[],
): value is Record<K, AnyFn> & Record<string, unknown> =>
  Boolean(
    value &&
      (typeof value === 'object' || typeof value === 'function') &&
      names.every((name) => typeof (value as Record<string, unknown>)[name] === 'function'),
  );

const listExports = (result: unknown, args: unknown[]): Record<string, unknown> | null => {
  for (const candidate of [result, ...args.slice(-2)]) {
    const candObj = candidate as { exports?: unknown } | null | undefined;
    for (const value of [candidate, candObj?.exports]) {
      if (value && typeof value === 'object' && typeof (value as Record<string, unknown>).default === 'function') {
        return value as Record<string, unknown>;
      }
    }
  }
  return null;
};

const sameArity = <T extends AnyFn>(fn: T, original: AnyFn): T => {
  try {
    Object.defineProperty(fn, 'length', { value: original.length });
  } catch {}
  return fn;
};

export function createPinnedChatsController(rt: Runtime, deps: PinnedChatsDeps): PinnedChatsController {
  const { win, doc, loc } = rt;

  if (!deps.enabled || win.opener) {
    return {
      active: false,
      splashReady: () => true,
      onCurrentUserReady: () => {},
      wrapFactory: (factory) => factory,
      applySettings: () => {},
    };
  }

  const ElementCtor = deps.ElementCtor ?? Element;
  const NodeCtor = deps.NodeCtor ?? Node;
  const KeyboardEventCtor = deps.KeyboardEventCtor ?? KeyboardEvent;
  const ObserverCtor = deps.MutationObserverCtor ?? MutationObserver;

  interface PinSession {
    account: string;
    local: AccountPins | null;
    server: ServerPinnedThread[];
    serverIds: Set<string>;
    serverSettled: boolean;
    settledRows: Map<string, number>;
    hydrateInFlight: boolean;
    persistInFlight: boolean;
    persistPending: AccountPins | null;
    hydrateTimer: ReturnType<typeof rt.setTimeout> | 0;
    hydrateAttempts: number;
  }

  let currentSession: PinSession | null = null;
  let pinnedSnapshot: EffectivePin[] = [];
  let pinnedIdSet = new Set<string>();
  const pinnedListeners = new Set<() => void>();
  let failed = false;
  let inboxMounted = false;
  let nonInboxMounted = false;
  let accountRetryTimer: ReturnType<typeof rt.setTimeout> | 0 = 0;
  let accountRetryAttempts = 0;

  let serverDb: { tables: { threads: { index?: (name: string) => unknown } } } | null = null;
  let serverReQL: {
    fromTableDescending?: (src: unknown) => { take: (n: number) => unknown };
    fromTableAscending: (src: unknown) => { take: (n: number) => unknown; subscribe?: (cb: () => void) => unknown };
    toArrayAsync: (query: unknown) => Promise<Array<Record<string, unknown>>>;
  } | null = null;
  let serverNativeIsPinned: unknown = null;
  let serverSyncSubscribed = false;
  let serverSyncConnecting = false;
  let serverSyncAttempts = 0;
  let serverSyncTimer: ReturnType<typeof rt.setTimeout> | 0 = 0;
  let serverSyncRetryTimer: ReturnType<typeof rt.setTimeout> | null = null;
  let serverReadInFlight: PinSession | null = null;
  let serverReadPending = false;
  let serverReadGen = 0;

  const isExplicitlyLoggedOut = (): boolean => String(rt.currentUserId()) === '0';

  const currentPinnedAccount = (): string | null => {
    const id = rt.currentUserId();
    if (id == null) return null;
    const text = String(id);
    return THREAD_ID_RE.test(text) && text !== '0' ? text : null;
  };

  const clearHydrateTimer = (session: PinSession | null): void => {
    if (!session || !session.hydrateTimer) return;
    rt.clearTimeout(session.hydrateTimer);
    session.hydrateTimer = 0;
  };

  const clearAccountRetryTimer = (): void => {
    if (accountRetryTimer) {
      rt.clearTimeout(accountRetryTimer);
      accountRetryTimer = 0;
    }
    accountRetryAttempts = 0;
  };

  const clearServerSyncDebounce = (): void => {
    if (serverSyncTimer) {
      rt.clearTimeout(serverSyncTimer);
      serverSyncTimer = 0;
    }
  };

  const resetServerReadState = (): void => {
    serverReadGen += 1;
    serverReadInFlight = null;
    serverReadPending = false;
  };

  const emitSnapshot = (forceEmit = false): void => {
    const session = currentSession;
    const next = session && session.local !== null ? computeEffectivePins(session.server, session.local) : [];
    const same =
      !forceEmit &&
      next.length === pinnedSnapshot.length &&
      next.every((item, i) => item.id === pinnedSnapshot[i]?.id && item.source === pinnedSnapshot[i]?.source);
    if (same) return;
    pinnedSnapshot = next;
    pinnedIdSet = new Set(next.map((item) => item.id));
    for (const listener of [...pinnedListeners]) listener();
  };

  let refreshOpenMenuIfNeeded = (): void => {};
  let resetMenuUi = (): void => {};
  const notifySplashReady = (): void => {
    deps.onSplashReadyChange?.();
  };

  const scheduleAccountRetry = (): void => {
    if (accountRetryTimer || accountRetryAttempts >= MAX_ACCOUNT_RETRY_ATTEMPTS || isExplicitlyLoggedOut()) return;
    const delay = ACCOUNT_RETRY_DELAYS[accountRetryAttempts] ?? ACCOUNT_RETRY_DELAYS.at(-1)!;
    accountRetryAttempts += 1;
    accountRetryTimer = rt.setTimeout(() => {
      accountRetryTimer = 0;
      reconcileAccount();
    }, delay);
  };

  const scheduleHydrateRetry = (session: PinSession): void => {
    if (session !== currentSession || session.local !== null) return;
    clearHydrateTimer(session);
    if (session.hydrateAttempts >= MAX_HYDRATE_ATTEMPTS) return;
    const delay = HYDRATE_RETRY_DELAYS[session.hydrateAttempts - 1] ?? HYDRATE_RETRY_DELAYS.at(-1)!;
    session.hydrateTimer = rt.setTimeout(() => {
      session.hydrateTimer = 0;
      void loadLocalPins(session);
    }, delay);
  };

  const loadLocalPins = async (session: PinSession): Promise<void> => {
    if (session !== currentSession || session.local !== null || session.hydrateInFlight) return;
    if (session.hydrateAttempts >= MAX_HYDRATE_ATTEMPTS) return;
    clearHydrateTimer(session);
    session.hydrateInFlight = true;
    session.hydrateAttempts += 1;
    try {
      const raw = await rt.invoke('get_pinned_chats');
      if (session !== currentSession || session.local !== null) return;
      if (currentPinnedAccount() !== session.account) {
        reconcileAccount();
        return;
      }
      if (raw && typeof raw === 'object' && 'status' in raw) {
        const resp = raw as { status?: unknown; account?: unknown; chats?: unknown };
        if (resp.status === 'ok' && typeof resp.account === 'string' && resp.account === session.account) {
          session.local = normalizeAccountPins(resp.chats);
          emitSnapshot(false);
          refreshOpenMenuIfNeeded();
          notifySplashReady();
          return;
        }
      }
      scheduleHydrateRetry(session);
    } catch {
      if (session !== currentSession || session.local !== null) return;
      if (currentPinnedAccount() !== session.account) {
        reconcileAccount();
        return;
      }
      scheduleHydrateRetry(session);
    } finally {
      session.hydrateInFlight = false;
    }
  };

  const runServerRead = async (session: PinSession): Promise<void> => {
    if (session !== currentSession || !serverDb || !serverReQL) return;
    const gen = ++serverReadGen;
    serverReadInFlight = session;
    serverReadPending = false;
    let runAgain = false;
    try {
      const query =
        typeof serverDb.tables.threads.index === 'function' && typeof serverReQL.fromTableDescending === 'function'
          ? serverReQL.fromTableDescending(serverDb.tables.threads.index('lastActivityTimestampMs')).take(MAX_SERVER_PIN_SCAN)
          : serverReQL.fromTableAscending(serverDb.tables.threads).take(MAX_SERVER_PIN_SCAN);
      const rows = await serverReQL.toArrayAsync(query);
      if (gen !== serverReadGen || session !== currentSession) return;
      const found: ServerPinnedThread[] = [];
      for (const thread of rows) {
        if (thread.folderName !== 'inbox' || int64(thread.parentThreadKey) !== 0n) continue;
        if (!isServerPinnedThread(thread, serverNativeIsPinned)) continue;
        const id = String(int64(thread.threadKey));
        if (!THREAD_ID_RE.test(id)) continue;
        found.push({ id, lastActivity: Number(int64(thread.lastActivityTimestampMs)) });
      }
      found.sort((a, b) => b.lastActivity - a.lastActivity || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const same =
        found.length === session.server.length &&
        found.every((entry, i) => entry.id === session.server[i]?.id && entry.lastActivity === session.server[i]?.lastActivity);
      if (!same) {
        session.server = found;
        session.serverIds = new Set(found.map((entry) => entry.id));
        emitSnapshot(false);
        refreshOpenMenuIfNeeded();
      }
      if (rows.length > 0 || !serverSyncSubscribed) {
        session.serverSettled = true;
        notifySplashReady();
      }
    } catch {
      if (gen === serverReadGen && session === currentSession) {
        session.serverSettled = true;
        notifySplashReady();
      }
    } finally {
      if (gen === serverReadGen) {
        runAgain = serverReadPending && session === currentSession;
        serverReadInFlight = null;
        serverReadPending = false;
      }
    }
    if (runAgain && session === currentSession) {
      void runServerRead(session);
    }
  };

  const requestServerRead = (session: PinSession): void => {
    if (session !== currentSession) return;
    if (!serverDb || !serverReQL) {
      if (serverSyncAttempts >= MAX_SYNC_ATTEMPTS && !serverSyncConnecting) {
        session.serverSettled = true;
        notifySplashReady();
        return;
      }
      void startServerPinnedSync();
      return;
    }
    if (serverReadInFlight === session) {
      serverReadPending = true;
      return;
    }
    void runServerRead(session);
  };

  const reconcileAccount = (): PinSession | null => {
    const account = currentPinnedAccount();
    if (account === (currentSession?.account ?? null)) {
      if (account === null) {
        if (isExplicitlyLoggedOut()) clearAccountRetryTimer();
        else scheduleAccountRetry();
      }
      return currentSession;
    }

    const prev = currentSession;
    currentSession = null;
    if (prev) {
      clearHydrateTimer(prev);
      prev.persistPending = null;
    }
    clearServerSyncDebounce();
    resetServerReadState();
    resetMenuUi();

    if (account === null) {
      emitSnapshot(false);
      if (isExplicitlyLoggedOut()) clearAccountRetryTimer();
      else scheduleAccountRetry();
      return null;
    }

    clearAccountRetryTimer();
    const next: PinSession = {
      account,
      local: null,
      server: [],
      serverIds: new Set(),
      serverSettled: false,
      settledRows: new Map(),
      hydrateInFlight: false,
      persistInFlight: false,
      persistPending: null,
      hydrateTimer: 0,
      hydrateAttempts: 0,
    };
    currentSession = next;
    emitSnapshot(false);
    void loadLocalPins(next);
    requestServerRead(next);
    return next;
  };

  const recomputePinnedSnapshot = (forceEmit = false): void => {
    reconcileAccount();
    emitSnapshot(forceEmit);
    refreshOpenMenuIfNeeded();
  };

  const syncPinnedSnapshotIfIdle = (): void => {
    if (pinnedListeners.size === 0 && currentPinnedAccount() !== (currentSession?.account ?? null)) {
      reconcileAccount();
    }
  };

  const pinnedStore = {
    subscribe(listener: () => void) {
      pinnedListeners.add(listener);
      if (currentPinnedAccount() !== (currentSession?.account ?? null)) {
        Promise.resolve().then(() => reconcileAccount());
      }
      return () => pinnedListeners.delete(listener);
    },
    getSnapshot() {
      syncPinnedSnapshotIfIdle();
      return pinnedSnapshot;
    },
    getIds() {
      syncPinnedSnapshotIfIdle();
      return pinnedIdSet;
    },
  };

  const flushPersist = (session: PinSession): void => {
    if (session !== currentSession || session.persistInFlight || !session.persistPending) return;
    const next = session.persistPending;
    session.persistPending = null;
    session.persistInFlight = true;
    const expectedAccount = session.account;
    void rt
      .invoke('set_pinned_chats', { chats: next, expectedAccount })
      .catch(() => {})
      .finally(() => {
        if (session !== currentSession) return;
        session.persistInFlight = false;
        if (session.persistPending) flushPersist(session);
      });
  };

  const persistLocalPins = (session: PinSession, next: AccountPins): void => {
    if (session !== currentSession || session.local === null) return;
    const clean = normalizeAccountPins(next);
    session.local = clean;
    emitSnapshot(false);
    session.persistPending = clean;
    flushPersist(session);
  };

  const getWritableSession = (): PinSession | null => {
    const session = reconcileAccount();
    if (!session || session.local === null) return null;
    return session;
  };

  const pinThread = (threadId: string): boolean => {
    const session = getWritableSession();
    if (!session || !session.local || !THREAD_ID_RE.test(threadId)) return false;
    const cur = session.local;
    if (cur.hidden.includes(threadId) && session.serverIds.has(threadId)) {
      persistLocalPins(session, {
        pinned: cur.pinned,
        hidden: cur.hidden.filter((id) => id !== threadId),
        order: cur.order,
      });
      return true;
    }
    if (pinnedIdSet.has(threadId) || cur.pinned.length >= MAX_PINNED_CHATS) return false;
    persistLocalPins(session, {
      pinned: [...cur.pinned, threadId],
      hidden: cur.hidden.filter((id) => id !== threadId),
      order: cur.order.length ? [...cur.order, threadId] : [],
    });
    return true;
  };

  const unpinThread = (threadId: string): boolean => {
    const session = getWritableSession();
    if (!session || !session.local || !THREAD_ID_RE.test(threadId)) return false;
    const cur = session.local;
    const isServer = session.serverIds.has(threadId);
    const nextPinned = cur.pinned.filter((id) => id !== threadId);
    const nextHidden = isServer && !cur.hidden.includes(threadId) ? [...cur.hidden, threadId] : cur.hidden;
    const nextOrder = cur.order.filter((id) => id !== threadId);
    if (
      nextPinned.length === cur.pinned.length &&
      nextHidden.length === cur.hidden.length &&
      nextOrder.length === cur.order.length
    ) {
      return false;
    }
    persistLocalPins(session, { pinned: nextPinned, hidden: nextHidden, order: nextOrder });
    return true;
  };

  const movePinnedThread = (threadId: string, delta: number): boolean => {
    const session = getWritableSession();
    if (!session || !session.local || !delta) return false;
    const ids = pinnedSnapshot.map((item) => item.id);
    const index = ids.indexOf(threadId);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= ids.length) return false;
    const reordered = [...ids];
    const a = reordered[index];
    const b = reordered[target];
    if (a === undefined || b === undefined) return false;
    reordered[index] = b;
    reordered[target] = a;
    const merged = mergeVisibleOrder(session.local.order, reordered, MAX_PINNED_ORDER);
    if (!merged) return false;
    persistLocalPins(session, { pinned: session.local.pinned, hidden: session.local.hidden, order: merged });
    return true;
  };

  const applySettings = (): void => {
    recomputePinnedSnapshot(true);
  };

  const scheduleServerSyncRetry = (): void => {
    serverSyncConnecting = false;
    if (serverSyncRetryTimer !== null) {
      rt.clearTimeout(serverSyncRetryTimer);
      serverSyncRetryTimer = null;
    }
    if (serverSyncAttempts < MAX_SYNC_ATTEMPTS) {
      const delay = SYNC_RETRY_DELAYS[serverSyncAttempts - 1] ?? SYNC_RETRY_DELAYS.at(-1)!;
      serverSyncRetryTimer = rt.setTimeout(() => {
        serverSyncRetryTimer = null;
        void startServerPinnedSync();
      }, delay);
    } else if (currentSession && !currentSession.serverSettled) {
      currentSession.serverSettled = true;
      notifySplashReady();
    }
  };

  async function startServerPinnedSync(): Promise<void> {
    if (serverSyncRetryTimer !== null) {
      rt.clearTimeout(serverSyncRetryTimer);
      serverSyncRetryTimer = null;
    }
    if (serverDb && serverReQL) {
      const session = reconcileAccount();
      if (session) requestServerRead(session);
      return;
    }
    if (serverSyncConnecting || serverSyncAttempts >= MAX_SYNC_ATTEMPTS) return;
    serverSyncConnecting = true;
    serverSyncAttempts += 1;
    try {
      await rt.loadModules(['ReQL', 'LSDatabaseSingleton']);
      const ReQL = win.require?.('ReQL');
      const db = await win.require?.('LSDatabaseSingleton').LSDatabaseSingleton;
      if (!db?.tables?.threads || typeof ReQL?.toArrayAsync !== 'function') {
        scheduleServerSyncRetry();
        return;
      }
      serverReQL = ReQL;
      serverDb = db;
      serverSyncConnecting = false;
      try {
        serverNativeIsPinned = win.require?.(PINNED_UTILS_MODULE)?.isPinnedThread ?? null;
      } catch {}
      const table = typeof ReQL.fromTableAscending === 'function' ? ReQL.fromTableAscending(db.tables.threads) : null;
      if (typeof table?.subscribe === 'function' && !serverSyncSubscribed) {
        serverSyncSubscribed = true;
        table.subscribe(() => {
          clearServerSyncDebounce();
          const session = reconcileAccount();
          if (!session) return;
          if (!session.serverSettled) {
            requestServerRead(session);
            return;
          }
          serverSyncTimer = rt.setTimeout(() => {
            serverSyncTimer = 0;
            const active = reconcileAccount();
            if (active) requestServerRead(active);
          }, 1000);
        });
      }
      const session = reconcileAccount();
      if (session) requestServerRead(session);
    } catch {
      scheduleServerSyncRetry();
    }
  }

  win.addEventListener('load', () => {
    reconcileAccount();
    void startServerPinnedSync();
  });

  const isNonInboxRoute = (): boolean =>
    /^\/messages\/(archived|requests|filtered|marketplace|spam)(\/|$)/.test(loc.pathname);

  const splashReady = (): boolean => {
    if (failed || isNonInboxRoute() || isExplicitlyLoggedOut() || (nonInboxMounted && !inboxMounted)) {
      return true;
    }
    const session = reconcileAccount();
    if (!session || session.account !== currentPinnedAccount()) return false;
    if (!session.local || !session.serverSettled) return false;
    return pinnedSnapshot.every((p) => (session.settledRows.get(p.id) ?? 0) > 0);
  };

  const isPinnedListView = (props: Record<string, unknown> | null | undefined, idToString: (v: unknown) => string): boolean => {
    if (!props || typeof props !== 'object') return false;
    if (props.lsEntryPoint !== INBOX_ENTRY_POINT || props.customThreadFilter != null) return false;
    if (isNonInboxRoute()) return false;
    if (props.filter == null) return true;
    try {
      return String(idToString(props.filter)) === '0';
    } catch {
      return false;
    }
  };

  const pinTooltip = (source: 'synced' | 'local'): string =>
    source === 'synced'
      ? rt.say('Pinned (synced across devices)', 'Đã ghim (đồng bộ các thiết bị)')
      : rt.say('Pinned on this device only', 'Chỉ ghim trên thiết bị này');

  function createPinnedParts(load: (name: string) => unknown) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const react = load('react') as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const i64 = load('I64') as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const queries = load('ReQL') as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const suspense = load('ReQLSuspense') as any;
    const useReStore = moduleFunction(load('useReStore')) as () => { tables?: { threads?: unknown } };
    const ThreadListItem = moduleFunction(load('MWThreadListItem.react'));
    const ThreadKeyProvider = (load('MWThreadKey.react') as { MWThreadKeyProvider?: unknown } | null)?.MWThreadKeyProvider;
    const DialogProvider = moduleFunction(load('CometTransientDialogProvider.react'));
    if (
      !hasMethods(react, ['createElement', 'createContext', 'useContext', 'useLayoutEffect', 'useSyncExternalStore', 'useMemo']) ||
      !react.Suspense ||
      typeof react.Component !== 'function' ||
      !hasMethods(i64, ['of_string', 'to_string', 'equal']) ||
      !hasMethods(queries, ['fromTableAscending']) ||
      !hasMethods(suspense, ['useFirst']) ||
      typeof useReStore !== 'function' ||
      !ThreadListItem ||
      !ThreadKeyProvider ||
      !DialogProvider
    ) {
      return null;
    }

    const h = react.createElement;
    const { Suspense, useContext, useLayoutEffect, useMemo, useSyncExternalStore } = react;
    let authority: { CLIENT_PARTIAL?: number } | null = null;
    let intEnum: Record<string, AnyFn> | null = null;
    try {
      const rawAuth = load('LSAuthorityLevel') as { default?: { CLIENT_PARTIAL?: number }; CLIENT_PARTIAL?: number } | null;
      authority = rawAuth?.default ?? rawAuth ?? null;
      intEnum = (load('LSIntEnum') as Record<string, AnyFn> | null) ?? null;
    } catch {}
    const partial = authority?.CLIENT_PARTIAL;
    const complete = (thread: { authorityLevel?: unknown }) =>
      typeof partial !== 'number' || !hasMethods(intEnum, ['toNumber']) || (intEnum.toNumber(thread.authorityLevel) as number) > partial;

    let routerContext: { Provider?: unknown } | null = null;
    try {
      routerContext = moduleFunction(win.require?.('CometRouterDispatcherContext')) as { Provider?: unknown } | null;
    } catch {}
    const router = routerContext?.Provider ? routerContext : react.createContext(null);
    const ListView = react.createContext(false) as { Provider: unknown };

    const failureListeners = new Set<() => void>();
    const subscribeFailure = (listener: () => void) => {
      failureListeners.add(listener);
      return () => failureListeners.delete(listener);
    };
    const hasFailed = () => failed;

    const BaseComponent = react.Component as unknown as new (props: { children?: unknown }) => {
      props: { children?: unknown };
      state: { failed: boolean };
    };
    class Boundary extends BaseComponent {
      constructor(props: { children?: unknown }) {
        super(props);
        this.props = props;
        this.state = { failed: false };
      }
      static getDerivedStateFromError() {
        return { failed: true };
      }
      componentDidCatch(error: unknown) {
        rt.note('pinned', [error]);
        if (failed) return;
        failed = true;
        for (const listener of [...failureListeners]) listener();
      }
      render() {
        return this.state.failed ? null : (this.props.children ?? null);
      }
    }

    function PinBadge(props: { source: 'synced' | 'local' }) {
      const source = props.source;
      const tip = pinTooltip(source);
      const isSynced = source === 'synced';
      return h(
        'span',
        {
          className: 'fmess-pin-badge',
          [ATTR_PIN_SOURCE]: source,
          title: tip,
          'aria-label': tip,
        },
        h(
          'svg',
          { viewBox: '0 0 24 24', width: 13, height: 13, 'aria-hidden': 'true' },
          h('path', {
            d: PIN_SVG_PATH,
            fill: isSynced ? 'currentColor' : 'none',
            stroke: isSynced ? 'none' : 'currentColor',
            strokeWidth: isSynced ? 0 : 1.75,
            strokeLinejoin: 'round',
          }),
        ),
      );
    }

    function FallbackRow(props: { pin: EffectivePin }) {
      const pin = props.pin;
      const dispatcher = useContext(router) as { go?: (path: string, opts: Record<string, unknown>) => void } | null;
      const path = `/messages/t/${pin.id}/`;
      const label = rt.say('Pinned chat', 'Đoạn chat đã ghim');
      const open = (event: MouseEvent) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        if (!hasMethods(dispatcher, ['go'])) return;
        event.preventDefault();
        try {
          dispatcher.go!(path, {});
        } catch {
          loc.assign(path);
        }
      };
      return h(
        'div',
        {
          role: 'row',
          className: 'fmess-pinned-fallback',
          [ATTR_PINNED_ROW]: pin.source,
          [ATTR_THREAD_ID]: pin.id,
        },
        h(
          'div',
          { role: 'gridcell' },
          h(
            'a',
            {
              href: path,
              role: 'link',
              'aria-label': label,
              onClick: open,
            },
            h(
              'svg',
              { className: 'fmess-pinned-fallback-avatar', viewBox: '0 0 40 40', 'aria-hidden': 'true' },
              h('circle', { cx: 20, cy: 20, r: 20 }),
              h('path', {
                d: 'M20 11a4 4 0 1 1 0 8 4 4 0 0 1 0-8Zm0 10c4.4 0 8 2.2 8 5v2H12v-2c0-2.8 3.6-5 8-5Z',
                fill: 'currentColor',
                opacity: 0.55,
              }),
            ),
            h('span', { dir: 'auto' }, label),
          ),
        ),
        h(PinBadge, { source: pin.source }),
      );
    }

    function PinnedRow(props: { pin: EffectivePin; list: Record<string, unknown> }) {
      const { pin, list } = props;
      const db = useReStore();
      const thread = suspense.useFirst(
        () => queries.fromTableAscending(db?.tables?.threads).getKeyRange(i64.of_string(pin.id)),
        [db, pin.id],
        'FMessPinnedChats.row',
      );
      const renderSession = currentSession;
      useLayoutEffect(() => {
        if (!renderSession) return;
        const id = pin.id;
        renderSession.settledRows.set(id, (renderSession.settledRows.get(id) ?? 0) + 1);
        notifySplashReady();
        return () => {
          const next = (renderSession.settledRows.get(id) ?? 0) - 1;
          if (next > 0) renderSession.settledRows.set(id, next);
          else renderSession.settledRows.delete(id);
          notifySplashReady();
        };
      }, [pin.id, renderSession]);
      if (!thread || !complete(thread)) return h(FallbackRow, { pin });
      if (thread.folderName && thread.folderName !== 'inbox') return null;
      if (list.parentThreadKey != null && !i64.equal(thread.parentThreadKey, list.parentThreadKey)) return null;
      const selected = list.selectedThreadKey != null && i64.equal(list.selectedThreadKey, thread.threadKey);
      return h(
        'div',
        {
          className: 'fmess-pinned-row',
          [ATTR_PINNED_ROW]: pin.source,
          [ATTR_THREAD_ID]: pin.id,
        },
        h(
          ThreadKeyProvider,
          { id: thread.threadKey },
          h(
            DialogProvider,
            null,
            h(ThreadListItem, {
              lsEntryPoint: list.lsEntryPoint,
              lsSubEntryPoint: list.lsSubEntryPoint,
              messagingEntrypoint: list.messagingEntrypoint,
              onClose: list.onClose,
              selected,
              showFollowUpReminder: false,
              size: 56,
              thread,
            }),
          ),
        ),
        h(PinBadge, { source: pin.source }),
      );
    }

    function FMessPinnedChats(props: Record<string, unknown>) {
      const shown = useContext(ListView) as boolean;
      const pins = useSyncExternalStore(pinnedStore.subscribe, pinnedStore.getSnapshot) as EffectivePin[];
      const broken = useSyncExternalStore(subscribeFailure, hasFailed) as boolean;
      if (!shown || broken || pins.length === 0) return null;
      return h(
        Boundary,
        null,
        h(
          'div',
          { className: 'fmess-pinned-chats', 'data-fmess-ui': 'pinned-chats', role: 'rowgroup' },
          ...pins.map((pin) => h(Suspense, { key: pin.id, fallback: null }, h(PinnedRow, { pin, list: props }))),
        ),
      );
    }

    const utilsCache = new WeakMap<object, Record<string, unknown>>();
    return {
      Section: FMessPinnedChats,
      utils(original: Record<string, unknown>) {
        if (!original || typeof original !== 'object' || typeof original.useFilterPinnedThreads !== 'function') {
          return original;
        }
        let patched = utilsCache.get(original);
        if (!patched) {
          const originalFilterHook = original.useFilterPinnedThreads as AnyFn;
          function useFMessFilterPinnedThreads(this: unknown, ...args: unknown[]) {
            const baseFilter = originalFilterHook.apply(this, args) as ((thread: { threadKey?: unknown }) => boolean) | null;
            const shown = useContext(ListView) as boolean;
            const ids = useSyncExternalStore(pinnedStore.subscribe, pinnedStore.getIds) as Set<string>;
            const broken = useSyncExternalStore(subscribeFailure, hasFailed) as boolean;
            return useMemo(() => {
              if (!shown || broken || !ids.size || typeof baseFilter !== 'function') return baseFilter;
              return (thread: { threadKey?: unknown }) => {
                if (!baseFilter(thread)) return false;
                try {
                  const key = thread?.threadKey;
                  return key == null || !ids.has(String(i64.to_string(key)));
                } catch {
                  return true;
                }
              };
            }, [baseFilter, shown, broken, ids]);
          }
          patched = { ...original, useFilterPinnedThreads: useFMessFilterPinnedThreads };
          utilsCache.set(original, patched);
        }
        return patched;
      },
      wrapList(List: unknown) {
        return function FMessThreadList(props: Record<string, unknown>) {
          const shown = isPinnedListView(props, (value) => String(i64.to_string(value)));
          if (shown) {
            inboxMounted = true;
            nonInboxMounted = false;
          } else {
            nonInboxMounted = true;
          }
          return h(ListView.Provider, { value: shown }, h(List, props));
        };
      },
    };
  }

  const wrapFactory = (factory: AnyFn): AnyFn =>
    sameArity(function (this: unknown, ...args: unknown[]) {
      recomputePinnedSnapshot();
      startServerPinnedSync();
      const req = args[1];
      const load = args[3];
      if (typeof req !== 'function' || typeof load !== 'function') {
        failed = true;
        return Reflect.apply(factory, this, args);
      }
      let parts: ReturnType<typeof createPinnedParts> = null;
      try {
        parts = createPinnedParts(load as (name: string) => unknown);
        if (!parts) failed = true;
      } catch (error) {
        failed = true;
        rt.note('pinned', [error]);
      }
      args[1] = sameArity(function (this: unknown, ...names: unknown[]) {
        if (parts && names[0] === PINNED_SECTION_SLOT) return parts.Section;
        const value = Reflect.apply(req as AnyFn, this, names);
        return parts && names[0] === PINNED_UTILS_MODULE ? parts.utils(value as Record<string, unknown>) : value;
      }, req as AnyFn);
      args[3] = sameArity(function (this: unknown, ...names: unknown[]) {
        if (parts && names[0] === PINNED_SECTION_SLOT) return parts.Section;
        const value = Reflect.apply(load as AnyFn, this, names);
        return parts && names[0] === PINNED_UTILS_MODULE ? parts.utils(value as Record<string, unknown>) : value;
      }, load as AnyFn);
      const result = Reflect.apply(factory, this, args);
      try {
        const exports = parts && listExports(result, args);
        if (parts && exports) exports.default = parts.wrapList(exports.default);
        else if (parts) failed = true;
      } catch (error) {
        failed = true;
        rt.note('pinned', [error]);
      }
      return result;
    }, factory);

  let pendingMenu: { threadId: string; previousMenu: Element | null; expiresAt: number } | null = null;
  let lastNoted: { id: string | null; at: number } = { id: null, at: 0 };
  let menuObserver: MutationObserver | null = null;
  let menuTimeout: ReturnType<typeof rt.setTimeout> | 0 = 0;
  let menuDefer: ReturnType<typeof rt.setTimeout> | 0 = 0;

  const threadIdFromRow = (row: Element): string | null => {
    const direct = row?.closest?.(`[${ATTR_THREAD_ID}]`)?.getAttribute(ATTR_THREAD_ID);
    if (direct && THREAD_ID_RE.test(direct)) return direct;
    const href = row?.querySelector?.('a[href*="/t/"]')?.getAttribute('href') ?? '';
    const match = href.match(/\/t\/(\d+)/);
    return match?.[1] ?? null;
  };

  const stopMenuWatch = (): void => {
    rt.clearTimeout(menuTimeout);
    menuTimeout = 0;
    rt.clearTimeout(menuDefer);
    menuDefer = 0;
    menuObserver?.disconnect();
    menuObserver = null;
    pendingMenu = null;
  };

  const pinMenuSpecFor = (threadId: string): PinnedMenuSpec[] => {
    const session = reconcileAccount();
    if (!session || !session.local || !THREAD_ID_RE.test(threadId)) return [];
    const cur = session.local;
    const entry = pinnedSnapshot.find((item) => item.id === threadId);
    const items: PinnedMenuSpec[] = [];
    if (entry) {
      if (entry.source === 'synced') {
        items.push({
          action: 'unpin',
          label: rt.say('Hide pin (this device)', 'Ẩn ghim (thiết bị này)'),
          icon: 'unpin',
          run: () => unpinThread(threadId),
        });
      } else {
        items.push({
          action: 'unpin',
          label: rt.say('Unpin chat', 'Bỏ ghim đoạn chat'),
          icon: 'unpin',
          run: () => unpinThread(threadId),
        });
      }
      const index = pinnedSnapshot.findIndex((item) => item.id === threadId);
      if (index > 0) {
        items.push({
          action: 'move-up',
          label: rt.say('Move pin up', 'Đưa ghim lên'),
          icon: 'up',
          run: () => movePinnedThread(threadId, -1),
        });
      }
      if (index >= 0 && index < pinnedSnapshot.length - 1) {
        items.push({
          action: 'move-down',
          label: rt.say('Move pin down', 'Đưa ghim xuống'),
          icon: 'down',
          run: () => movePinnedThread(threadId, 1),
        });
      }
    } else if (cur.hidden.includes(threadId) && session.serverIds.has(threadId)) {
      items.push({
        action: 'restore',
        label: rt.say('Restore synced pin', 'Khôi phục ghim đồng bộ'),
        icon: 'pin-synced',
        run: () => pinThread(threadId),
      });
    } else if (cur.pinned.length < MAX_PINNED_CHATS) {
      items.push({
        action: 'pin',
        label: rt.say('Pin chat (this device)', 'Ghim đoạn chat (thiết bị này)'),
        icon: 'pin-local',
        run: () => pinThread(threadId),
      });
    }
    return items;
  };

  const menuIconSvg = (kind: string): SVGElement => {
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '18');
    svg.setAttribute('height', '18');
    svg.setAttribute('aria-hidden', 'true');
    const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
    if (kind === 'up') {
      path.setAttribute('d', 'M12 6l-6 6h4v6h4v-6h4l-6-6Z');
      path.setAttribute('fill', 'currentColor');
    } else if (kind === 'down') {
      path.setAttribute('d', 'M12 18l6-6h-4V6h-4v6H6l6 6Z');
      path.setAttribute('fill', 'currentColor');
    } else if (kind === 'unpin') {
      path.setAttribute(
        'd',
        'M3.3 3.3a1 1 0 0 1 1.4 0l16 16a1 1 0 1 1-1.4 1.4l-6.3-6.3v5.1a1 1 0 1 1-2 0v-5.8H7.3a1 1 0 0 1-.7-1.7L9 9.6V8.4L3.3 4.7a1 1 0 0 1 0-1.4ZM16 3a1 1 0 0 1 .7 1.7L15 6.4v3.2l1.6 1.6-6.9-6.9L8 3h8Z',
      );
      path.setAttribute('fill', 'currentColor');
    } else if (kind === 'pin-synced') {
      path.setAttribute('d', PIN_SVG_PATH);
      path.setAttribute('fill', 'currentColor');
    } else {
      path.setAttribute('d', PIN_SVG_PATH);
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', 'currentColor');
      path.setAttribute('stroke-width', '1.75');
      path.setAttribute('stroke-linejoin', 'round');
    }
    svg.append(path);
    return svg;
  };

  const dismissOpenMenu = (): void => {
    doc.dispatchEvent(
      new KeyboardEventCtor('keydown', {
        key: 'Escape',
        code: 'Escape',
        keyCode: 27,
        which: 27,
        bubbles: true,
        cancelable: true,
      }),
    );
  };

  const buildMenuItem = (spec: PinnedMenuSpec, threadId: string, signature: string): HTMLDivElement => {
    const el = doc.createElement('div');
    el.className = 'fmess-pin-menuitem';
    el.setAttribute('role', 'menuitem');
    el.setAttribute('tabindex', '0');
    el.setAttribute(ATTR_PIN_ITEM, spec.action);
    el.dataset.threadId = threadId;
    el.dataset.signature = signature;
    const icon = doc.createElement('span');
    icon.className = 'fmess-pin-menuitem-icon';
    icon.append(menuIconSvg(spec.icon));
    const text = doc.createElement('span');
    text.className = 'fmess-pin-menuitem-label';
    text.textContent = spec.label;
    el.append(icon, text);
    const activate = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      spec.run();
      clearInjectedMenuItems();
      dismissOpenMenu();
    };
    el.addEventListener('click', activate);
    el.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') activate(event);
    });
    return el;
  };

  const visibleThreadMenu = (): Element | null =>
    [...doc.querySelectorAll(`[role="menu"]:not([data-fmess-ui="reactions"]):not(#${ID_PINNED_FALLBACK_MENU})`)]
      .filter((menu) => {
        if (menu.closest('[role="main"]')) return false;
        const box = menu.getBoundingClientRect();
        if (box.width <= 0 || box.height <= 0) return false;
        const nativeItems = [...menu.querySelectorAll('[role="menuitem"]')].filter(
          (item) => !item.hasAttribute(ATTR_PIN_ITEM),
        );
        return nativeItems.length >= 2;
      })
      .at(-1) ?? null;

  let activeNativeMenu: Element | null = null;
  let openMenuContext: { menu: Element; threadId: string } | null = null;
  let menuCloseObserver: MutationObserver | null = null;
  let menuCloseFrame = 0;

  const stopMenuCloseWatch = (): void => {
    if (menuCloseFrame) rt.cancelAnimationFrame(menuCloseFrame);
    menuCloseFrame = 0;
    menuCloseObserver?.disconnect();
    menuCloseObserver = null;
    activeNativeMenu = null;
    openMenuContext = null;
  };

  const clearInjectedMenuItems = (root: ParentNode = doc): void => {
    for (const el of root.querySelectorAll(`[${ATTR_PIN_ITEM}]`)) el.remove();
    if (root === doc || root === activeNativeMenu) stopMenuCloseWatch();
  };

  const watchMenuClose = (menu: Element): void => {
    if (activeNativeMenu === menu) return;
    stopMenuCloseWatch();
    activeNativeMenu = menu;
    const checkClosed = () => {
      menuCloseFrame = 0;
      if (!activeNativeMenu) return;
      const box = activeNativeMenu.isConnected ? activeNativeMenu.getBoundingClientRect() : null;
      if (!box || box.width <= 0 || box.height <= 0) clearInjectedMenuItems(activeNativeMenu);
    };
    const scheduleCheck = () => {
      if (menuCloseFrame) return;
      menuCloseFrame = rt.requestAnimationFrame(checkClosed);
    };
    menuCloseObserver = new ObserverCtor(scheduleCheck);
    if (doc.body) {
      menuCloseObserver.observe(doc.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['style', 'hidden', 'aria-hidden', 'class'],
      });
    }
  };

  const renderMenuItems = (menu: Element, threadId: string): boolean => {
    const specs = pinMenuSpecFor(threadId);
    const signature = `${threadId}|${rt.getLocale()}|${specs.map((s) => `${s.action}:${s.label}`).join(',')}`;
    const existing = [...menu.querySelectorAll<HTMLElement>(`[${ATTR_PIN_ITEM}]`)];
    const unchanged = existing.length === specs.length && existing.every((el) => el.dataset.signature === signature);
    if (!unchanged) {
      for (const old of existing) old.remove();
      if (specs.length) {
        const firstNative = [...menu.querySelectorAll('[role="menuitem"]')].find(
          (item) => !item.hasAttribute(ATTR_PIN_ITEM),
        );
        const container = firstNative?.parentElement ?? menu;
        const fragment = doc.createDocumentFragment();
        for (const spec of specs) fragment.append(buildMenuItem(spec, threadId, signature));
        container.insertBefore(fragment, firstNative ?? container.firstChild);
      }
    }
    return specs.length > 0;
  };

  const injectIntoNativeMenu = (): boolean => {
    if (!pendingMenu) return false;
    if (Date.now() > pendingMenu.expiresAt) {
      stopMenuWatch();
      return false;
    }
    const menu = visibleThreadMenu();
    if (!menu) return false;
    const { threadId, previousMenu } = pendingMenu;
    const hasItems = renderMenuItems(menu, threadId);
    if (hasItems || (currentSession && currentSession.local === null)) {
      watchMenuClose(menu);
      openMenuContext = { menu, threadId };
    } else {
      stopMenuCloseWatch();
    }
    if (menu !== previousMenu) stopMenuWatch();
    return true;
  };

  refreshOpenMenuIfNeeded = (): void => {
    if (!openMenuContext) return;
    const { menu, threadId } = openMenuContext;
    if (!menu.isConnected || isNonInboxRoute() || !deps.onChatsPage()) {
      clearInjectedMenuItems(menu);
      return;
    }
    const box = menu.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) {
      clearInjectedMenuItems(menu);
      return;
    }
    renderMenuItems(menu, threadId);
  };

  const noteThreadMenuOpen = (row: Element): void => {
    if (!deps.onChatsPage() || isNonInboxRoute() || !currentPinnedAccount()) {
      stopMenuWatch();
      clearInjectedMenuItems();
      return;
    }
    const threadId = threadIdFromRow(row);
    if (!threadId) {
      stopMenuWatch();
      clearInjectedMenuItems();
      return;
    }
    const now = Date.now();
    if (lastNoted.id === threadId && now - lastNoted.at < 120) return;
    lastNoted = { id: threadId, at: now };
    const previousMenu = visibleThreadMenu();
    stopMenuWatch();
    pendingMenu = { threadId, previousMenu, expiresAt: now + 2000 };
    menuDefer = rt.setTimeout(() => {
      menuDefer = 0;
      injectIntoNativeMenu();
    }, 0);
    menuObserver = new ObserverCtor(() => {
      injectIntoNativeMenu();
    });
    if (doc.body) menuObserver.observe(doc.body, { childList: true, subtree: true });
    menuTimeout = rt.setTimeout(stopMenuWatch, 2000);
  };

  let fallbackMenu: HTMLDivElement | null = null;
  const closeFallbackMenu = (): void => {
    fallbackMenu?.remove();
    fallbackMenu = null;
  };
  const openFallbackMenu = (threadId: string, x: number, y: number): void => {
    closeFallbackMenu();
    const specs = pinMenuSpecFor(threadId);
    if (!specs.length) return;
    const menu = doc.createElement('div');
    menu.id = ID_PINNED_FALLBACK_MENU;
    menu.setAttribute('role', 'menu');
    const signature = `${threadId}|${rt.getLocale()}`;
    for (const spec of specs) {
      const item = buildMenuItem(
        {
          ...spec,
          run: () => {
            const result = spec.run();
            closeFallbackMenu();
            return result;
          },
        },
        threadId,
        signature,
      );
      menu.append(item);
    }
    menu.style.left = `${Math.min(x, Math.max(8, win.innerWidth - 220))}px`;
    menu.style.top = `${Math.min(y, Math.max(8, win.innerHeight - 120))}px`;
    doc.body.append(menu);
    fallbackMenu = menu;
  };

  const THREAD_ROW_SELECTOR = `[${ATTR_LIST_PANE}] [role="row"], [role="navigation"] [role="grid"] [role="row"]`;
  const handleMenuTrigger = (target: EventTarget | null): void => {
    if (!(target instanceof ElementCtor)) return;
    const btn = target.closest('[role="button"][aria-haspopup="menu"]');
    if (!btn) return;
    const row = btn.closest(THREAD_ROW_SELECTOR);
    if (row) noteThreadMenuOpen(row);
    else {
      stopMenuWatch();
      clearInjectedMenuItems();
    }
  };

  doc.addEventListener(
    'mousedown',
    (event) => {
      if (fallbackMenu && event.target instanceof NodeCtor && !fallbackMenu.contains(event.target)) closeFallbackMenu();
      if (event.button !== 0 || !(event.target instanceof ElementCtor)) return;
      handleMenuTrigger(event.target);
    },
    { capture: true, passive: true },
  );
  doc.addEventListener('click', (event) => handleMenuTrigger(event.target), { capture: true, passive: true });
  doc.addEventListener(
    'contextmenu',
    (event) => {
      if (!(event.target instanceof ElementCtor) || !deps.onChatsPage()) return;
      const fallback = event.target.closest('.fmess-pinned-fallback');
      if (fallback) {
        const id = fallback.getAttribute(ATTR_THREAD_ID);
        if (id && !fallbackMenu) {
          event.preventDefault();
          openFallbackMenu(id, event.clientX, event.clientY);
        } else {
          closeFallbackMenu();
        }
        return;
      }
      const row = event.target.closest(THREAD_ROW_SELECTOR);
      if (row) noteThreadMenuOpen(row);
      else {
        stopMenuWatch();
        clearInjectedMenuItems();
      }
    },
    true,
  );
  doc.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Escape') {
        closeFallbackMenu();
        clearInjectedMenuItems();
        return;
      }
      if (event.key === 'Enter' || event.key === ' ') handleMenuTrigger(event.target);
    },
    { capture: true, passive: true },
  );
  win.addEventListener(
    'blur',
    () => {
      closeFallbackMenu();
      clearInjectedMenuItems();
    },
    { passive: true },
  );

  const pinnedStyle = doc.createElement('style');
  pinnedStyle.id = ID_PINNED_STYLE;
  pinnedStyle.textContent = `
    .fmess-pinned-chats { container-type: inline-size; }
    .fmess-pinned-row, .fmess-pinned-fallback { position: relative; }
    .fmess-pin-badge {
      position: absolute;
      top: 7px;
      inset-inline-end: 14px;
      z-index: 2;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 18px;
      height: 18px;
      border-radius: 999px;
      pointer-events: auto;
      opacity: 0.85;
      transition: opacity 0.12s ease;
    }
    .fmess-pin-badge[${ATTR_PIN_SOURCE}="synced"] {
      color: var(--accent, #0866ff);
    }
    .fmess-pin-badge[${ATTR_PIN_SOURCE}="local"] {
      color: var(--secondary-icon, #65676b);
    }
    .fmess-pinned-row:hover .fmess-pin-badge,
    .fmess-pinned-fallback:hover .fmess-pin-badge { opacity: 1; }
    @container (max-width: 120px) {
      .fmess-pin-badge { top: 4px; inset-inline-end: 8px; }
      .fmess-pinned-fallback span { display: none; }
    }
    .fmess-pinned-fallback a {
      display: flex;
      align-items: center;
      gap: 12px;
      margin: 0 8px;
      padding: 8px;
      border-radius: 8px;
      color: var(--primary-text, #050505);
      text-decoration: none;
      font-size: 15px;
      line-height: 20px;
      font-weight: 500;
    }
    .fmess-pinned-fallback a:hover { background: var(--hover-overlay, rgba(0, 0, 0, 0.05)); }
    .fmess-pinned-fallback-avatar { flex: none; width: 56px; height: 56px; color: var(--secondary-icon, #65676b); }
    .fmess-pinned-fallback-avatar circle { fill: var(--secondary-button-background, rgba(127, 127, 127, 0.2)); }
    .fmess-pinned-fallback span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .fmess-pin-menuitem {
      display: flex;
      align-items: center;
      gap: 12px;
      margin: 0 8px;
      padding: 8px;
      border-radius: 6px;
      cursor: pointer;
      color: var(--primary-text, #050505);
      font-size: 15px;
      line-height: 20px;
      font-weight: 500;
      user-select: none;
    }
    .fmess-pin-menuitem:hover,
    .fmess-pin-menuitem:focus-visible {
      background: var(--hover-overlay, rgba(0, 0, 0, 0.05));
      outline: none;
    }
    .fmess-pin-menuitem-icon {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 20px;
      height: 20px;
      flex: none;
      color: var(--primary-icon, var(--primary-text, #050505));
    }
    #${ID_PINNED_FALLBACK_MENU} {
      position: fixed;
      z-index: 2147483000;
      min-width: 200px;
      padding: 6px 0;
      border-radius: 8px;
      background: var(--card-background, var(--surface-background, #fff));
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.2);
    }
  `;
  resetMenuUi = (): void => {
    stopMenuWatch();
    clearInjectedMenuItems();
    closeFallbackMenu();
  };

  rt.withRoot((root) => root.append(pinnedStyle));

  if (win.__fmessDebug) {
    win.__fmessPinned = {
      state: () => ({
        account: currentSession?.account ?? currentPinnedAccount(),
        serverPinned: currentSession?.server ?? [],
        local: currentSession?.local ?? emptyAccountPins(),
        effective: pinnedSnapshot,
      }),
      pin: pinThread,
      unpin: unpinThread,
      move: movePinnedThread,
    };
  }

  reconcileAccount();

  return {
    active: true,
    splashReady,
    onCurrentUserReady: () => {
      reconcileAccount();
      notifySplashReady();
    },
    wrapFactory,
    applySettings,
    pinnedStore,
    computeEffectivePins,
    normalizeAccountPins,
    mergeVisibleOrder,
    pinThread,
    unpinThread,
    movePinnedThread,
    isPinnedListView,
    isServerPinnedThread,
    createPinnedParts,
    pinMenuSpecFor,
    noteThreadMenuOpen,
    injectIntoNativeMenu,
    clearInjectedMenuItems,
    setServerPins(list) {
      const session = reconcileAccount();
      if (!session) return;
      session.server = list;
      session.serverIds = new Set(list.map((e) => e.id));
      emitSnapshot(false);
      refreshOpenMenuIfNeeded();
    },
    recompute: recomputePinnedSnapshot,
  };
}
