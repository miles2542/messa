import { int64, LATE_MS, type Runtime, type TimerId } from '../runtime.ts';
import {
  describeSender,
  extractChatSummary,
  isMutedChat,
  listedChat,
  type FMessNotificationLike,
  type NotificationAbout,
  type NotificationsHandle,
  type NotificationSenderDetails,
  type NotificationTagCoordinator,
} from './notifications.ts';

export type ComposeNotificationFn = (
  db: unknown,
  message: unknown,
  options: Record<string, unknown>,
) => Promise<unknown>;

export type DescribeMessageFn = (
  message: unknown,
  attachments: unknown[],
  chat: unknown,
) => string | undefined;

interface ReQLQueryLike {
  getKeyRange: (...key: unknown[]) => ReQLQueryLike;
  take: (count: number) => ReQLQueryLike;
  subscribe: (
    cb: (key: unknown, change: { operation?: string; value?: Record<string, unknown> }) => void,
  ) => () => void;
}

interface ReQLTableLike {
  index?: (name: string) => unknown;
}

interface ReQLLike {
  fromTableAscending: (table: unknown) => ReQLQueryLike;
  fromTableDescending: (table: unknown) => ReQLQueryLike;
  firstAsync: (query: unknown) => Promise<Record<string, unknown> | null | undefined>;
  toArrayAsync: (query: unknown) => Promise<Array<Record<string, unknown>>>;
}

interface ChatNewsDb {
  ReQL: ReQLLike;
  tables: Record<string, ReQLTableLike>;
  threads: ReQLTableLike;
  isUnread: (chat: Record<string, unknown>) => boolean;
}

export interface ChatNewsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface ChatNewsEnv {
  win: Pick<Window, 'opener' | 'require'>;
  doc: { hasFocus: () => boolean; readonly hidden: boolean };
  perf: Pick<Performance, 'now'>;
  now: () => number;
  serverNow: () => number;
  lateMs?: number;
  setTimeout: (fn: () => void, ms?: number) => TimerId | number;
  clearTimeout: (id: TimerId | number | null | undefined) => void;
  within: <T>(promise: Promise<T>, ms: number) => Promise<T | null>;
  storage: ChatNewsStorage | null;
  currentUserId: () => string | null;
  loadModules: (names: string[]) => Promise<void>;
  isMuted: () => boolean;
  onChatsPage: () => boolean;
  listedChat: (thread: string) => HTMLAnchorElement | undefined;
  chatSummary: (row: HTMLAnchorElement) => { name: string; preview: string };
  openThread: (thread: string, encrypted?: boolean) => void;
  noteAbout: (tag: string, facts: NotificationAbout) => void;
  createNotification: (title: string, options?: NotificationOptions & { image?: string }) => FMessNotificationLike;
  setTagCoordinator: (coordinator: NotificationTagCoordinator | null) => void;
  note: (kind: string, parts: unknown[]) => void;
}

export interface ChatNewsHandle {
  startNews: () => Promise<void>;
  onRouteChange: () => void;
  onDesktopNotificationsModule: (compose: ComposeNotificationFn, describe: DescribeMessageFn | null) => void;
  letMessengerTell: (message: unknown) => Promise<boolean>;
  noteSender: (db: unknown, message: unknown) => Promise<void>;
  isActive: () => boolean;
}

const LEDGER_KEY = 'fmess.news';
const LEDGER_KEPT = 300;
const ROWS_MS = 5000;
const COMPOSE_MS = 4000;
const OTHER_NEWS_MS = 3000;
const START_RETRY_MS = 2000;
const START_AGAIN_MS = 30_000;
const INITIAL_SCAN_LIMIT = 100;
const PLACEHOLDERS = [65536n, 262144n];

export function createChatNews(env: ChatNewsEnv): ChatNewsHandle {
  const lateMs = env.lateMs ?? LATE_MS;

  const ledger = (() => {
    let saved: { since?: unknown; decided?: unknown; toldAt?: unknown } = {};
    try {
      const raw = env.storage?.getItem(LEDGER_KEY);
      if (raw) saved = JSON.parse(raw) ?? {};
    } catch {}
    const decided = new Map<string, boolean>(
      Array.isArray(saved.decided) ? (saved.decided as Array<[string, boolean]>) : undefined,
    );
    const toldAt = new Map<string, number>(
      Array.isArray(saved.toldAt) ? (saved.toldAt as Array<[string, number]>) : undefined,
    );
    let since: number | null = typeof saved.since === 'number' ? saved.since : null;
    const keep = <V>(map: Map<string, V>, key: string, value: V): void => {
      map.delete(key);
      map.set(key, value);
      if (map.size > LEDGER_KEPT) {
        const oldest = map.keys().next().value;
        if (oldest !== undefined) map.delete(oldest);
      }
    };
    const save = (): void => {
      try {
        env.storage?.setItem(
          LEDGER_KEY,
          JSON.stringify({ since, decided: [...decided], toldAt: [...toldAt] }),
        );
      } catch {}
    };
    return {
      start(): void {
        since ??= env.serverNow() - env.perf.now();
        save();
      },
      isRecent: (at: number): boolean => since !== null && at > since && env.serverNow() - at <= lateMs,
      has: (key: string): boolean => decided.has(key),
      wasTold: (key: string): boolean => decided.get(key) === true,
      toldAt: (thread: string): number => toldAt.get(thread) ?? 0,
      quiet(key: string): void {
        if (decided.has(key)) return;
        keep(decided, key, false);
        save();
      },
      told(key: string, thread?: string, at?: number): void {
        keep(decided, key, true);
        if (thread && at !== undefined) keep(toldAt, thread, Math.max(at, toldAt.get(thread) ?? 0));
        save();
      },
    };
  })();

  const telling = new Map<string, FMessNotificationLike | null>();
  env.setTagCoordinator({
    beforeCreate: (tag) => (telling.has(tag) ? Boolean(telling.get(tag)) : ledger.has(tag)),
    onCreated: (tag, notification) => {
      if (telling.has(tag)) telling.set(tag, notification);
      else ledger.told(tag);
    },
  });

  let composeNotification: ComposeNotificationFn | null = null;
  let describeMessage: DescribeMessageFn | null = null;

  const sentAt = (message: Record<string, unknown>): number => {
    const time = Number(int64(message.timestampMs));
    const exact = Number(int64(message.primarySortKey));
    return exact >= time && exact < time + 1000 ? exact : time;
  };
  const threadOf = (row: Record<string, unknown>): string => String(int64(row.threadKey));
  const momentIn = (chat: Record<string, unknown>, time: number): string =>
    `${threadOf(chat)}:${Math.floor(time / 1000)}`;
  const isMine = (sender: unknown): boolean => String(int64(sender)) === env.currentUserId();
  const readUpTo = (chat: Record<string, unknown>): number => Number(int64(chat.lastReadWatermarkTimestampMs));
  const isWatched = (): boolean => env.doc.hasFocus() && !env.doc.hidden;
  const isInInbox = (chat: Record<string, unknown>): boolean =>
    chat.folderName === 'inbox' || int64(chat.parentThreadKey) === -10n;
  const isBlocked = (contact: Record<string, unknown> | null | undefined): boolean =>
    int64(contact?.blockedByViewerStatus) > 0n;
  const mayTell = (chat: Record<string, unknown>): boolean =>
    !isMutedChat(chat, env.serverNow()) && !isWatched();

  const readRow = (
    db: Pick<ChatNewsDb, 'ReQL' | 'tables'>,
    table: string,
    ...key: unknown[]
  ): Promise<Record<string, unknown> | null | undefined> =>
    db.ReQL.firstAsync(db.ReQL.fromTableAscending(db.tables[table]).getKeyRange(...key));

  const readSender = (
    db: Pick<ChatNewsDb, 'ReQL' | 'tables'>,
    threadKey: unknown,
    sender: unknown,
  ): [
    Promise<Record<string, unknown> | null | undefined>,
    Promise<Record<string, unknown> | null | undefined>,
  ] => [readRow(db, 'contacts', sender), readRow(db, 'participants', threadKey, sender)];

  const plainText = (text: unknown): string => {
    if (typeof text !== 'string' || !text) return '';
    try {
      const rsv = env.win.require?.('ReStoreVaulting');
      if (typeof rsv?.maybeUnvault === 'function') {
        const out = rsv.maybeUnvault(text);
        return typeof out === 'string' ? out : '';
      }
    } catch {}
    try {
      const maw = env.win.require?.('MAWVault');
      if (typeof maw?.unvault === 'function') {
        const vaulted = typeof maw.isVaulted === 'function' ? maw.isVaulted(text) : true;
        if (!vaulted) return text;
        const out = maw.unvault(text);
        return typeof out === 'string' ? out : '';
      }
    } catch {}
    return '';
  };

  const messageText = async (
    db: ChatNewsDb,
    message: Record<string, unknown>,
    chat: Record<string, unknown>,
  ): Promise<string> => {
    try {
      if (describeMessage) {
        const attachments = db.tables.attachments
          ? await db.ReQL.toArrayAsync(
              db.ReQL.fromTableAscending(db.tables.attachments).getKeyRange(message.threadKey, message.messageId),
            )
          : [];
        const described = describeMessage(message, attachments, chat);
        if (described) return described;
      }
      return plainText(message.text);
    } catch {
      return plainText(message.text);
    }
  };

  const tell = async (
    tag: string,
    info: {
      chat: Record<string, unknown>;
      at: number;
      noticedAt?: number;
      details: NotificationSenderDetails;
      title: string;
      body: string;
      compose?: () => Promise<unknown>;
    },
  ): Promise<void> => {
    if (!ledger.has(tag)) {
      env.noteAbout(tag, { details: info.details, noticedAt: info.noticedAt });
      telling.set(tag, null);
      try {
        if (info.compose) await env.within(info.compose(), COMPOSE_MS);
        const notification =
          telling.get(tag) ?? env.createNotification(info.title || 'Messenger', { tag, body: info.body });
        let encrypted = false;
        try {
          encrypted = Boolean(
            env.win.require?.('LSMessagingThreadTypeUtil')?.isArmadilloSecure?.(info.chat.threadType),
          );
        } catch {}
        notification.onclick = () => env.openThread(threadOf(info.chat), encrypted);
        await notification.fmessSent;
      } finally {
        telling.delete(tag);
      }
    }
    ledger.told(tag, threadOf(info.chat), info.at);
  };

  const isToldAsNews = (message: Record<string, unknown>): boolean => {
    const moment = momentIn(message, sentAt(message));
    return telling.has(moment) || ledger.wasTold(moment);
  };

  const decideMessage = async (db: ChatNewsDb, message: Record<string, unknown>): Promise<void> => {
    const id = String(message.messageId);
    const at = sentAt(message);
    const noticedAt = env.now();
    if (isMine(message.senderId) || isWatched()) {
      ledger.quiet(id);
      return;
    }
    let row: Record<string, unknown> | null | undefined;
    let chat: Record<string, unknown> | null | undefined;
    let contact: Record<string, unknown> | null | undefined;
    let participant: Record<string, unknown> | null | undefined;
    for (
      const end = env.now() + ROWS_MS;
      ;
      await new Promise<void>((resolve) => {
        env.setTimeout(resolve, 250);
      })
    ) {
      [row, chat, contact, participant] = await Promise.all([
        readRow(db, 'messages', message.threadKey, message.timestampMs, message.messageId),
        readRow(db, 'threads', message.threadKey),
        ...readSender(db, message.threadKey, message.senderId),
      ]);
      const whole =
        Boolean(row && chat && contact && participant) &&
        !PLACEHOLDERS.includes(int64(row?.displayedContentTypes));
      if (whole || env.now() >= end) break;
    }
    if (!row || !chat || !isInInbox(chat)) return;
    const unwanted = row.mentionTypes === 's' || isBlocked(contact);
    if (unwanted || !mayTell(chat) || readUpTo(chat) >= at) {
      ledger.quiet(id);
      return;
    }
    const body = await messageText(db, row, chat);
    if (isToldAsNews(row)) {
      ledger.quiet(id);
      return;
    }
    ledger.quiet(momentIn(row, at));
    const details = describeSender(env.win, chat, contact, participant);
    const { sender, group } = details;
    const threadName = typeof chat.threadName === 'string' ? chat.threadName : '';
    await tell(id, {
      chat,
      at,
      noticedAt,
      details,
      title: group?.name ? `${sender} · ${group.name}` : sender || threadName,
      body,
      compose: async () => Promise.resolve(composeNotification?.(db, row, {})).catch(() => {}),
    });
  };

  const deciding = new Map<string, Promise<void>>();
  const messageCame = (db: ChatNewsDb, message: Record<string, unknown>): Promise<void> | undefined => {
    const id = String(message.messageId ?? '');
    if (!id || message.isAdminMessage || ledger.has(id) || !ledger.isRecent(sentAt(message))) return;
    if (!deciding.has(id)) {
      const decision = decideMessage(db, message)
        .catch((error) => env.note('news', [error]))
        .then(() => {
          deciding.delete(id);
        });
      deciding.set(id, decision);
    }
    return deciding.get(id);
  };

  let newsFrom: ChatNewsDb | null = null;
  const letMessengerTell = async (message: unknown): Promise<boolean> => {
    if (env.win.opener) return false;
    const msg = (message ?? {}) as Record<string, unknown>;
    if (!newsFrom) return env.serverNow() - sentAt(msg) <= lateMs && !isToldAsNews(msg);
    await messageCame(newsFrom, msg);
    return ledger.isRecent(sentAt(msg)) && !ledger.has(String(msg.messageId ?? ''));
  };

  const noteSender = async (dbArg: unknown, message: unknown): Promise<void> => {
    const tables = (dbArg as { tables?: Record<string, ReQLTableLike> } | null | undefined)?.tables;
    const ReQL = env.win.require?.('ReQL') as ReQLLike | undefined;
    const msg = (message ?? {}) as Record<string, unknown>;
    if (!tables || !ReQL) return;
    const db = { ReQL, tables };
    const [chat, contact, participant] = await Promise.all([
      readRow(db, 'threads', msg.threadKey),
      ...readSender(db, msg.threadKey, msg.senderId),
    ]);
    if (!chat) return;
    env.noteAbout(String(msg.messageId ?? ''), {
      details: describeSender(env.win, chat, contact, participant),
    });
  };

  const lastLines = new Map<string, { line: string; at: number }>();
  const activityAt = (chat: Record<string, unknown>): number => Number(int64(chat.lastActivityTimestampMs));
  const activityKey = (chat: Record<string, unknown>): string => momentIn(chat, activityAt(chat));
  const lastLine = (chat: Record<string, unknown>): string =>
    `${int64(chat.snippetSenderContactId)} ${String(chat.snippetMessageOtid ?? '')} ${plainText(chat.snippet)}`;
  const noteLine = (chat: Record<string, unknown>): void => {
    lastLines.set(threadOf(chat), { line: lastLine(chat), at: activityAt(chat) });
  };

  const isNewLine = async (
    db: ChatNewsDb,
    chat: Record<string, unknown>,
    messages: Array<Record<string, unknown>>,
  ): Promise<boolean> => {
    const before = lastLines.get(threadOf(chat));
    const isMessages = before ? messages.some((message) => sentAt(message) > before.at) : false;
    if (before && before.line !== lastLine(chat) && !isMessages) return true;
    if (!db.tables.reactions) return false;
    const reactions = await db.ReQL.toArrayAsync(
      db.ReQL.fromTableAscending(db.tables.reactions).getKeyRange(chat.threadKey),
    );
    return reactions.some(
      (one) => !isMine(one.actorId) && Number(int64(one.reactionCreationTimestampMs)) > readUpTo(chat),
    );
  };

  const parseCallState = (xmaDataclass: unknown): string | null => {
    let parsed: unknown = xmaDataclass;
    if (typeof parsed === 'string') {
      const unvaulted = plainText(parsed);
      const raw = unvaulted || parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return null;
      }
    }
    if (!parsed || typeof parsed !== 'object') return null;
    const data = (
      parsed as { content?: { custom_template_data?: { __typename?: unknown; call_state?: unknown } } }
    ).content?.custom_template_data;
    if (data?.__typename !== 'XMSGXmaCallingTemplateData') return null;
    return typeof data.call_state === 'string' ? data.call_state.toUpperCase() : null;
  };

  const isNonMissedCallEntry = async (
    db: ChatNewsDb,
    chat: Record<string, unknown>,
    messages: Array<Record<string, unknown>>,
    key: string,
  ): Promise<boolean> => {
    const matchingAdmins = messages.filter((m) => Boolean(m.isAdminMessage) && momentIn(m, sentAt(m)) === key);
    if (matchingAdmins.length === 0 || !db.tables.attachments) return false;
    for (const msg of matchingAdmins) {
      try {
        const rows = await db.ReQL.toArrayAsync(
          db.ReQL.fromTableAscending(db.tables.attachments).getKeyRange(chat.threadKey, msg.messageId),
        );
        for (const att of rows) {
          const state = parseCallState(att.xmaDataclass);
          if (state === 'ENDED' || state === 'STARTED') return true;
        }
      } catch {}
    }
    return false;
  };

  const decideOther = async (
    db: ChatNewsDb,
    chat: Record<string, unknown>,
    key: string,
    messages: Array<Record<string, unknown>>,
  ): Promise<void> => {
    const thread = threadOf(chat);
    const answeredAt = Math.max(0, ...messages.filter((message) => isMine(message.senderId)).map(sentAt));
    const hasMatchingMessage = messages.some((message) => momentIn(message, sentAt(message)) === key);
    const isNews =
      !isMine(chat.snippetSenderContactId) &&
      isInInbox(chat) &&
      mayTell(chat) &&
      !env.isMuted() &&
      db.isUnread(chat) &&
      ledger.toldAt(thread) <= Math.max(readUpTo(chat), answeredAt) &&
      (hasMatchingMessage || (await isNewLine(db, chat, messages)));
    if (!isNews) {
      ledger.quiet(key);
      return;
    }
    if (await isNonMissedCallEntry(db, chat, messages, key)) {
      ledger.quiet(key);
      return;
    }
    const sender = chat.snippetSenderContactId ?? chat.threadKey;
    const [contact, participant] = await Promise.all(readSender(db, chat.threadKey, sender));
    if (isBlocked(contact)) {
      ledger.quiet(key);
      return;
    }
    const row = env.listedChat(thread);
    const line = row ? env.chatSummary(row) : { name: '', preview: '' };
    const threadName = typeof chat.threadName === 'string' ? chat.threadName : '';
    const contactName = typeof contact?.name === 'string' ? contact.name : '';
    const title = threadName || line.name || contactName;
    await tell(key, {
      chat,
      at: activityAt(chat),
      details: describeSender(env.win, chat, contact ?? { name: title }, participant),
      title,
      body: line.preview || plainText(chat.snippet),
    });
  };

  const lookAtChat = async (db: ChatNewsDb, threadKey: unknown): Promise<void> => {
    const chat = await readRow(db, 'threads', threadKey);
    if (!chat) return;
    const newest = db.ReQL.fromTableDescending(db.tables.messages).getKeyRange(threadKey).take(50);
    const messages = await db.ReQL.toArrayAsync(newest);
    for (const message of [...messages].reverse()) messageCame(db, message);
    const key = activityKey(chat);
    if (messages.some((message) => !message.isAdminMessage && momentIn(message, sentAt(message)) === key)) {
      ledger.quiet(key);
    } else if (!ledger.has(key)) {
      await decideOther(db, chat, key, messages);
    }
  };

  const watchNews = async (db: ChatNewsDb): Promise<void> => {
    const looking = new Set<string>();
    const look = (chat: Record<string, unknown>): void => {
      const thread = threadOf(chat);
      if (looking.has(thread)) return;
      looking.add(thread);
      env.setTimeout(async () => {
        try {
          await lookAtChat(db, chat.threadKey);
          looking.delete(thread);
          const now = await readRow(db, 'threads', chat.threadKey);
          if (now) chatMoved(now);
        } catch (error) {
          looking.delete(thread);
          env.note('news', [error]);
        }
      }, OTHER_NEWS_MS);
    };
    const chatMoved = (chat: Record<string, unknown>): void => {
      const key = activityKey(chat);
      const isNew = ledger.isRecent(activityAt(chat)) && !ledger.has(key);
      if (isNew && !isWatched()) {
        look(chat);
        return;
      }
      if (isNew) ledger.quiet(key);
      if (!looking.has(threadOf(chat))) noteLine(chat);
    };
    const watch = (
      table: string,
      changed: (value: Record<string, unknown>, operation?: string) => unknown,
    ): (() => void) =>
      db.ReQL.fromTableAscending(db.tables[table]).subscribe((_, { operation, value }) => {
        try {
          if (value) changed(value, operation);
        } catch (error) {
          env.note('news', [error]);
        }
      });
    const stops: Array<() => void> = [];
    try {
      stops.push(watch('messages', (message, operation) => operation === 'add' && messageCame(db, message)));
      stops.push(watch('threads', chatMoved));
      const initialQuery =
        typeof db.tables.threads?.index === 'function' && typeof db.ReQL.fromTableDescending === 'function'
          ? db.ReQL.fromTableDescending(db.tables.threads.index('lastActivityTimestampMs')).take(INITIAL_SCAN_LIMIT)
          : db.ReQL.fromTableAscending(db.tables.threads);
      for (const chat of await db.ReQL.toArrayAsync(initialQuery)) {
        if (ledger.isRecent(activityAt(chat))) look(chat);
        else chatMoved(chat);
      }
    } catch (error) {
      for (const stop of stops) stop();
      throw error;
    }
  };

  const messengerChats = async (): Promise<ChatNewsDb | null> => {
    try {
      const bootloader = env.win.require?.('Bootloader') as { loadModules?: unknown } | undefined;
      if (typeof bootloader?.loadModules !== 'function') return null;
      await env.loadModules(['ReQL', 'LSDatabaseSingleton', 'MWPIsThreadUnread']);
      const ReQL = env.win.require?.('ReQL') as ReQLLike | undefined;
      const db = (await env.win.require?.('LSDatabaseSingleton')?.LSDatabaseSingleton) as
        | { tables?: Record<string, ReQLTableLike> }
        | undefined;
      const tables = db?.tables;
      const threads = tables?.threads;
      const isThreadUnreadForViewer = env.win.require?.('MWPIsThreadUnread')?.isThreadUnreadForViewer;
      if (!ReQL || !tables || !threads || typeof isThreadUnreadForViewer !== 'function') return null;
      return {
        ReQL,
        tables,
        threads,
        isUnread: (chat) => Boolean(isThreadUnreadForViewer(chat)) && !isMutedChat(chat, env.serverNow()),
      };
    } catch {
      return null;
    }
  };

  let newsStarting = false;
  let retryTimer: TimerId | number | 0 = 0;

  const clearRetry = (): void => {
    if (retryTimer) {
      env.clearTimeout(retryTimer);
      retryTimer = 0;
    }
  };

  const scheduleRetry = (ms: number): void => {
    if (newsFrom || env.win.opener || retryTimer) return;
    retryTimer = env.setTimeout(() => {
      retryTimer = 0;
      if (!newsFrom && !env.win.opener && env.onChatsPage()) void startNews();
    }, ms);
  };

  const startNews = async (): Promise<void> => {
    if (newsFrom || newsStarting || env.win.opener) return;
    clearRetry();
    newsStarting = true;
    let retryDelay = 0;
    try {
      const db = await messengerChats();
      if (!db || !env.currentUserId()) {
        retryDelay = START_RETRY_MS;
        return;
      }
      await env.loadModules(['LSMessagingThreadTypeUtil', 'ServerTime']);
      for (const name of ['MWDesktopNotifications', 'ReStoreVaulting', 'MAWVault']) {
        await env.loadModules([name]).catch(() => {});
      }
      ledger.start();
      await watchNews(db);
      newsFrom = db;
      clearRetry();
    } catch (error) {
      env.note('news', [error]);
      retryDelay = START_AGAIN_MS;
    } finally {
      newsStarting = false;
      if (!newsFrom && retryDelay > 0) scheduleRetry(retryDelay);
    }
  };

  return {
    startNews,
    onRouteChange: () => {
      if (!newsFrom && !env.win.opener && env.onChatsPage()) void startNews();
    },
    onDesktopNotificationsModule: (compose, describe) => {
      composeNotification = compose;
      describeMessage = describe;
    },
    letMessengerTell,
    noteSender,
    isActive: () => newsFrom !== null,
  };
}

export interface ChatNewsDeps {
  isMuted: () => boolean;
  onChatsPage: () => boolean;
  notifications: NotificationsHandle;
}

export function installChatNews(rt: Runtime, deps: ChatNewsDeps): ChatNewsHandle {
  let storage: ChatNewsStorage | null = null;
  try {
    storage = rt.win.sessionStorage ?? null;
  } catch {}

  const handle = createChatNews({
    win: rt.win,
    doc: rt.doc,
    perf: rt.perf,
    now: () => Date.now(),
    serverNow: rt.serverNow,
    lateMs: LATE_MS,
    setTimeout: rt.setTimeout,
    clearTimeout: rt.clearTimeout,
    within: rt.within,
    storage,
    currentUserId: rt.currentUserId,
    loadModules: rt.loadModules,
    isMuted: deps.isMuted,
    onChatsPage: deps.onChatsPage,
    listedChat: (thread) => listedChat(rt.doc, thread),
    chatSummary: (row) => extractChatSummary(rt.doc, row),
    openThread: deps.notifications.openThread,
    noteAbout: deps.notifications.noteAbout,
    createNotification: deps.notifications.createNotification,
    setTagCoordinator: deps.notifications.setTagCoordinator,
    note: rt.note,
  });

  rt.onCurrentUserReady(() => {
    if (deps.onChatsPage()) void handle.startNews();
  });
  if (!rt.win.opener) {
    rt.win.addEventListener('load', () => {
      if (deps.onChatsPage()) void handle.startNews();
    });
  }

  return handle;
}
