import { int64, type Runtime } from '../../runtime.ts';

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

export interface PinSession {
  account: string;
  local: AccountPins | null;
  server: ServerPinnedThread[];
  serverIds: Set<string>;
  serverSettled: boolean;
  settledRows: Map<string, number>;
  hydrateInFlight: boolean;
  persistInFlight: boolean;
  persistPending: AccountPins | null;
  hydrateTimer: ReturnType<Runtime['setTimeout']> | 0;
  hydrateAttempts: number;
}

export const PINNED_UTILS_MODULE = 'MWLSPinnedThreadUtils';
export const INBOX_ENTRY_POINT = 'inboxThreadList';
export const PINNED_TAG_BIT = 16384n;
export const MAX_PINNED_CHATS = 50;
export const MAX_PINNED_ORDER = 100;
export const THREAD_ID_RE = /^\d{1,32}$/;
export const PIN_SVG_PATH =
  'M16 3a1 1 0 0 1 .7 1.7L15 6.4v3.2l2.4 2.4a1 1 0 0 1-.7 1.7H13v5.8a1 1 0 1 1-2 0v-5.8H7.3a1 1 0 0 1-.7-1.7L9 9.6V6.4L7.3 4.7A1 1 0 0 1 8 3h8Z';

const MAX_SERVER_PIN_SCAN = 250;
const MAX_SYNC_ATTEMPTS = 4;
const MAX_HYDRATE_ATTEMPTS = 8;
const MAX_ACCOUNT_RETRY_ATTEMPTS = 8;
const SYNC_RETRY_DELAYS = [100, 300, 800];
const HYDRATE_RETRY_DELAYS = [200, 500, 1000, 2000, 4000, 4000, 4000];
const ACCOUNT_RETRY_DELAYS = [200, 500, 1000, 2000, 4000, 4000, 4000];

export const emptyAccountPins = (): AccountPins => ({ pinned: [], hidden: [], order: [] });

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

export interface PinSessionHooks {
  onSnapshotChanged: () => void;
  onAccountReset: () => void;
  onSplashReadyChange: () => void;
}

export interface PinSessionApi {
  getCurrentSession: () => PinSession | null;
  getSnapshot: () => EffectivePin[];
  currentPinnedAccount: () => string | null;
  isNonInboxRoute: () => boolean;
  isPinnedListView: (props: Record<string, unknown> | null | undefined, idToString: (v: unknown) => string) => boolean;
  isFailed: () => boolean;
  markFailed: () => void;
  markInboxMounted: () => void;
  markNonInboxMounted: () => void;
  notifySplashReady: () => void;
  splashReady: () => boolean;
  reconcileAccount: () => PinSession | null;
  recomputePinnedSnapshot: (forceEmit?: boolean) => void;
  startServerPinnedSync: () => Promise<void>;
  pinnedStore: {
    subscribe: (listener: () => void) => () => boolean;
    getSnapshot: () => EffectivePin[];
    getIds: () => Set<string>;
  };
  pinThread: (threadId: string) => boolean;
  unpinThread: (threadId: string) => boolean;
  movePinnedThread: (threadId: string, delta: number) => boolean;
  applySettings: () => void;
  setServerPins: (list: ServerPinnedThread[]) => void;
}

export function createPinSession(rt: Runtime, hooks: PinSessionHooks): PinSessionApi {
  const { win, loc } = rt;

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

  const notifySplashReady = (): void => {
    hooks.onSplashReadyChange();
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
          hooks.onSnapshotChanged();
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
        hooks.onSnapshotChanged();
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
    hooks.onAccountReset();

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
    hooks.onSnapshotChanged();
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

  const setServerPins = (list: ServerPinnedThread[]): void => {
    const session = reconcileAccount();
    if (!session) return;
    session.server = list;
    session.serverIds = new Set(list.map((e) => e.id));
    emitSnapshot(false);
    hooks.onSnapshotChanged();
  };

  return {
    getCurrentSession: () => currentSession,
    getSnapshot: () => pinnedSnapshot,
    currentPinnedAccount,
    isNonInboxRoute,
    isPinnedListView,
    isFailed: () => failed,
    markFailed: () => {
      failed = true;
    },
    markInboxMounted: () => {
      inboxMounted = true;
      nonInboxMounted = false;
    },
    markNonInboxMounted: () => {
      nonInboxMounted = true;
    },
    notifySplashReady,
    splashReady,
    reconcileAccount,
    recomputePinnedSnapshot,
    startServerPinnedSync,
    pinnedStore,
    pinThread,
    unpinThread,
    movePinnedThread,
    applySettings,
    setServerPins,
  };
}
