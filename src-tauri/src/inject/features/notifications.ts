import { chatLinks } from '../dom/queries.ts';
import type { MessageNotificationMeta } from '../facebook/modules.ts';
import { int64, int64Key, LATE_MS, moduleFunction, type Runtime } from '../runtime.ts';

export interface MessageDetails {
  thread: string;
  sender: string;
  senderPicture: string | null;
  group: { name: string | null; picture: string | null } | null;
}

export interface FMessNotificationLike {
  readonly fmessId: number;
  title: string;
  body: string;
  tag: string;
  icon: string;
  image: string;
  data: unknown;
  silent: boolean;
  onclick: ((event: Event) => void) | null;
  onshow: ((event: Event) => void) | null;
  onclose: ((event: Event) => void) | null;
  onerror: ((event: Event) => void) | null;
  close(): void;
  fmessFire(type: 'show' | 'error' | 'close' | 'click'): void;
}

export interface UnreadChatList extends Array<HTMLAnchorElement> {
  fromMessenger?: boolean;
}

export interface FallbackNotifierEnv {
  chatLinks: () => HTMLAnchorElement[];
  unreadChats: (rows: HTMLAnchorElement[]) => Promise<UnreadChatList>;
  chatSummary: (row: HTMLAnchorElement) => { name: string; preview: string };
  currentUserId: () => string | null;
  loadModules: (names: string[]) => Promise<void>;
  require: (name: string) => unknown;
  int64: (value: unknown) => bigint;
  int64Key: (id: string | number | bigint) => unknown;
  serverNow: () => number;
  lateMs: number;
  pageNotifiedUpTo: Map<string, number>;
  isMuted: () => boolean;
  getLastPageNotification: () => number;
  withFallbackFlag: (fn: () => void) => void;
  createNotification: (title: string, options: { body: string; icon?: string }) => { onclick: ((ev: Event) => void) | null };
  say: (en: string, vi: string) => string;
}

/** Creates the fallback notifier used when Messenger fails to raise a web notification. */
export function createFallbackNotifier(env: FallbackNotifierEnv): () => Promise<void> {
  const fallbackShown = new Map<string, { said: string; activity: number | null }>();

  const chatRecord = async (row: HTMLAnchorElement): Promise<{ thread: string; chat: Record<string, unknown> } | null> => {
    const thread = row.getAttribute('href')?.match(/\/t\/(\d+)/)?.[1];
    if (!thread) return null;
    await env.loadModules(['ReQL', 'LSDatabaseSingleton']);
    const ReQL = env.require('ReQL') as {
      firstAsync: (q: unknown) => Promise<Record<string, unknown> | null>;
      fromTableAscending: (t: unknown) => { getKeyRange: (k: unknown) => unknown };
    };
    const db = await (env.require('LSDatabaseSingleton') as { LSDatabaseSingleton: Promise<{ tables: { threads: unknown } }> })
      .LSDatabaseSingleton;
    const chat = await ReQL.firstAsync(ReQL.fromTableAscending(db.tables.threads).getKeyRange(env.int64Key(thread)));
    return chat ? { thread, chat } : null;
  };

  const nothingNew = ({ thread, chat }: { thread: string; chat: Record<string, unknown> }): boolean => {
    const me = env.currentUserId();
    if (!me) return false;
    const lastActivity = Number(env.int64(chat.lastActivityTimestampMs));
    return (
      env.int64(chat.snippetSenderContactId) === BigInt(me) ||
      env.serverNow() - lastActivity > env.lateMs ||
      lastActivity <= (env.pageNotifiedUpTo.get(thread) ?? -1)
    );
  };

  const saidAlready = (
    href: string,
    said: string,
    record: { thread: string; chat: Record<string, unknown> } | null,
  ): boolean => {
    const before = fallbackShown.get(href);
    if (!before) return false;
    const activity = record ? Number(env.int64(record.chat.lastActivityTimestampMs)) : null;
    if (activity !== null && activity === before.activity) return true;
    if (said !== before.said) return false;
    const readUpTo = record ? Number(env.int64(record.chat.lastReadWatermarkTimestampMs)) : null;
    return readUpTo === null || before.activity === null || readUpTo < before.activity;
  };

  return async () => {
    const links = env.chatLinks();
    const unread = await env.unreadChats(links);
    let link: HTMLAnchorElement | undefined;
    let record: { thread: string; chat: Record<string, unknown> } | null = null;
    for (const row of unread.length || unread.fromMessenger ? unread : links.slice(0, 1)) {
      const found = await chatRecord(row).catch(() => null);
      if (!found || !nothingNew(found)) {
        link = row;
        record = found;
        break;
      }
    }
    if (!link || env.isMuted() || Date.now() - env.getLastPageNotification() < 4000) return;
    const chat = env.chatSummary(link);
    const href = link.getAttribute('href') ?? '';
    const said = `${chat.name}\n${chat.preview}`;
    if (saidAlready(href, said, record)) return;
    fallbackShown.set(href, { said, activity: record ? Number(env.int64(record.chat.lastActivityTimestampMs)) : null });
    if (fallbackShown.size > 100) {
      const oldest = fallbackShown.keys().next().value;
      if (oldest !== undefined) fallbackShown.delete(oldest);
    }
    env.withFallbackFlag(() => {
      const notification = env.createNotification(chat.name || 'Messenger', {
        body: chat.preview || env.say('New message', 'Tin nhắn mới'),
        icon: link!.querySelector('img')?.currentSrc,
      });
      notification.onclick = () => env.chatLinks().find((row) => row.getAttribute('href') === href)?.click();
    });
  };
}

export interface NotificationsDeps {
  isMuted: () => boolean;
  isHideAvatars: () => boolean;
  shouldRing: (notification: { silent?: boolean }) => Promise<boolean>;
  messageDetails: Map<string, Promise<unknown>>;
  pageMessages: Map<string, MessageNotificationMeta>;
}

export interface NotificationsHandle {
  shown: Map<number, FMessNotificationLike>;
  createNotification: (title: string, options?: NotificationOptions) => FMessNotificationLike;
  readMessageDetails: (db: unknown, message: unknown) => Promise<MessageDetails | null>;
  isOldNews: (db: unknown, message: unknown) => Promise<boolean>;
  unreadChats: (rows: HTMLAnchorElement[]) => Promise<UnreadChatList>;
  notifyNewestChat: () => Promise<void>;
}

export function installNotifications(rt: Runtime, deps: NotificationsDeps): NotificationsHandle {
  const { win, doc, nav } = rt;
  const shown = new Map<number, FMessNotificationLike>();
  let nextId = Math.floor(Math.random() * 1e9);
  let lastPageNotification = 0;
  let raisingFallback = false;
  const shownTags = new Set<string>();
  const pageNotifiedUpTo = new Map<string, number>();

  const isOldNews = async (db: unknown, message: unknown): Promise<boolean> => {
    const msg = message as { timestampMs?: unknown; threadKey?: unknown } | null | undefined;
    const sent = int64(msg?.timestampMs);
    if (sent && rt.serverNow() - Number(sent) > LATE_MS) return true;
    const ReQL = win.require?.('ReQL');
    const database = db as { tables: { threads: unknown } };
    const chat = await ReQL.firstAsync(ReQL.fromTableAscending(database.tables.threads).getKeyRange(msg?.threadKey));
    return Boolean(chat && sent) && int64(chat.lastReadWatermarkTimestampMs) >= sent;
  };

  const readMessageDetails = async (db: unknown, message: unknown): Promise<MessageDetails | null> => {
    const msg = message as { threadKey?: unknown; senderId?: unknown };
    const database = db as { tables: { threads: unknown; contacts: unknown; participants: unknown } };
    const ReQL = win.require?.('ReQL');
    const first = (table: unknown, ...key: unknown[]) =>
      ReQL.firstAsync(ReQL.fromTableAscending(table).getKeyRange(...key));
    const [thread, contact, participant] = await Promise.all([
      first(database.tables.threads, msg.threadKey),
      first(database.tables.contacts, msg.senderId),
      first(database.tables.participants, msg.threadKey, msg.senderId),
    ]);
    if (!thread || !contact) return null;
    const picture = (name: string, row: unknown): string | null => {
      try {
        return (moduleFunction(win.require?.(name)) as (r: unknown) => string | null | undefined)(row) ?? null;
      } catch {
        return null;
      }
    };
    const isGroup = win.require?.('LSMessagingThreadTypeUtil').isGroup(thread.threadType);
    return {
      thread: String(int64(msg.threadKey)),
      sender: participant?.nickname || contact.name || '',
      senderPicture:
        picture('getLSMediaContactProfilePictureLargeUrl', contact) ??
        picture('getLSMediaContactProfilePictureUrl', contact),
      group: isGroup ? { name: thread.threadName || null, picture: picture('getLSMediaThreadPictureUrl', thread) } : null,
    };
  };

  const pictureData = async (url: string | null | undefined): Promise<string | null> => {
    if (!url || typeof url !== 'string') return null;
    try {
      const response = await fetch(url);
      const blob = response.ok ? await response.blob() : null;
      if (!blob || blob.size > 4_000_000) return null;
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = '';
      for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      return btoa(binary);
    } catch {
      return null;
    }
  };

  const sendNotification = async (notification: FMessNotificationLike): Promise<unknown> => {
    const ring = deps.shouldRing(notification);
    const details = (await rt.within(
      deps.messageDetails.get(String(notification.tag)) ?? Promise.resolve(null),
      2000,
    )) as MessageDetails | null;
    const pictures = !deps.isHideAvatars();
    const [icon, image, senderPicture, groupPicture] =
      (await rt.within(
        Promise.all([
          details || !pictures ? null : pictureData(notification.icon),
          pictureData(notification.image),
          details && pictures ? pictureData(details.senderPicture) : null,
          details?.group && pictures ? pictureData(details.group.picture) : null,
        ]),
        3000,
      )) ?? [];
    const message = details && {
      thread: details.thread,
      sender: details.sender,
      senderPicture: senderPicture ?? null,
      group: details.group && { name: details.group.name, picture: groupPicture ?? null },
    };
    return rt.invoke('notify', {
      id: notification.fmessId,
      title: notification.title,
      body: notification.body,
      icon: icon ?? null,
      image: image ?? null,
      message: message || null,
      sound: await ring,
    });
  };

  class FMessNotification extends EventTarget implements FMessNotificationLike {
    static get permission(): NotificationPermission {
      return 'granted';
    }
    static set permission(_: NotificationPermission) {}
    static requestPermission(callback?: NotificationPermissionCallback): Promise<NotificationPermission> {
      callback?.('granted');
      return Promise.resolve('granted');
    }

    readonly fmessId: number;
    title: string;
    body: string;
    tag: string;
    icon: string;
    image: string;
    data: unknown;
    silent: boolean;
    onclick: ((event: Event) => void) | null = null;
    onshow: ((event: Event) => void) | null = null;
    onclose: ((event: Event) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;

    constructor(title: string, options: NotificationOptions & { image?: string } = {}) {
      super();
      this.title = String(title ?? '');
      this.body = String(options.body ?? '');
      this.tag = options.tag ?? '';
      this.icon = options.icon ?? '';
      this.image = options.image ?? '';
      this.data = options.data ?? null;
      this.silent = Boolean(options.silent);
      this.fmessId = 0;
      if (!raisingFallback) lastPageNotification = Date.now();
      if (this.tag) {
        if (shownTags.has(this.tag)) return;
        shownTags.add(this.tag);
        if (shownTags.size > 500) {
          const oldest = shownTags.values().next().value;
          if (oldest !== undefined) shownTags.delete(oldest);
        }
        const message = deps.pageMessages.get(String(this.tag));
        if (message && !raisingFallback && message.sent > (pageNotifiedUpTo.get(message.thread) ?? 0)) {
          pageNotifiedUpTo.set(message.thread, message.sent);
        }
      }
      this.fmessId = nextId++ % 0x7fffffff;
      shown.set(this.fmessId, this);
      if (shown.size > 100) {
        const oldest = shown.keys().next().value;
        if (oldest !== undefined) shown.delete(oldest);
      }
      sendNotification(this).then(
        () => this.fmessFire('show'),
        () => this.fmessFire('error'),
      );
    }

    close(): void {
      if (shown.delete(this.fmessId)) this.fmessFire('close');
    }

    fmessFire(type: 'show' | 'error' | 'close' | 'click'): void {
      const event = new Event(type);
      const handler = this[`on${type}`];
      handler?.call(this, event);
      this.dispatchEvent(event);
    }
  }

  win.Notification = FMessNotification as unknown as typeof Notification;

  if (win.ServiceWorkerRegistration) {
    win.ServiceWorkerRegistration.prototype.showNotification = function (title: string, options?: NotificationOptions) {
      new FMessNotification(title, options);
      return Promise.resolve();
    };
  }

  const query = nav.permissions?.query?.bind(nav.permissions);
  if (query) {
    nav.permissions.query = (descriptor: PermissionDescriptor) =>
      descriptor?.name === 'notifications'
        ? Promise.resolve({
            name: 'notifications',
            state: 'granted',
            onchange: null,
            addEventListener() {},
            removeEventListener() {},
            dispatchEvent: () => false,
          } as unknown as PermissionStatus)
        : query(descriptor);
  }

  const rowTexts = (row: Element): Array<{ text: string; visible: boolean }> => {
    const texts: Array<{ text: string; visible: boolean }> = [];
    const walker = doc.createTreeWalker(row, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const img = node instanceof HTMLImageElement ? node : null;
      const isEmoji = Boolean(img && img.alt && img.getBoundingClientRect().width <= 24);
      if (node.nodeType !== Node.TEXT_NODE && !isEmoji) continue;
      const text = isEmoji && img ? img.alt : (node.textContent?.trim() ?? '');
      const box = (isEmoji && img ? img : node.parentElement)?.getBoundingClientRect();
      if (text && box) texts.push({ text, visible: box.width > 1 && box.height > 1 });
    }
    return texts;
  };

  const isUnreadChat = (row: Element): boolean => {
    const texts = rowTexts(row);
    const name = texts.findIndex((part) => part.visible);
    return name >= 0 && texts.slice(name + 1).some((part) => !part.visible);
  };

  const isMutedChat = (chat: { muteExpireTimeMs?: unknown }): boolean => {
    const until = int64(chat.muteExpireTimeMs);
    return until === -1n || until > BigInt(Math.floor(rt.serverNow()));
  };

  const unreadChats = async (rows: HTMLAnchorElement[]): Promise<UnreadChatList> => {
    let isUnreadInMessenger: ((thread: string) => Promise<boolean | undefined>) | null = null;
    try {
      await rt.loadModules(['ReQL', 'LSDatabaseSingleton', 'MWPIsThreadUnread']);
      const ReQL = win.require?.('ReQL');
      const db = await win.require?.('LSDatabaseSingleton').LSDatabaseSingleton;
      const { isThreadUnreadForViewer } = win.require?.('MWPIsThreadUnread');
      if (typeof isThreadUnreadForViewer === 'function') {
        isUnreadInMessenger = async (thread: string) => {
          const chat = await ReQL.firstAsync(ReQL.fromTableAscending(db.tables.threads).getKeyRange(int64Key(thread)));
          return chat ? isThreadUnreadForViewer(chat) && !isMutedChat(chat) : undefined;
        };
      }
    } catch {}
    const counted = new Set<string | null>();
    const unread: UnreadChatList = [];
    for (const row of rows) {
      const href = row.getAttribute('href');
      if (counted.has(href)) continue;
      counted.add(href);
      const thread = href?.match(/\/t\/(\d+)/)?.[1];
      const known =
        thread && isUnreadInMessenger ? await isUnreadInMessenger(thread).catch(() => undefined) : undefined;
      if (known ?? isUnreadChat(row)) unread.push(row);
    }
    unread.fromMessenger = Boolean(isUnreadInMessenger);
    return unread;
  };

  const chatSummary = (row: HTMLAnchorElement): { name: string; preview: string } => {
    const texts = rowTexts(row)
      .filter((part) => part.visible)
      .map((part) => part.text);
    const age = texts.lastIndexOf('·');
    const preview = (age > 0 ? texts.slice(1, age) : texts.slice(1)).join(' ').replace(/\s+/g, ' ');
    return { name: texts[0] ?? '', preview };
  };

  const notifyNewestChat = createFallbackNotifier({
    chatLinks: () => chatLinks(doc),
    unreadChats,
    chatSummary,
    currentUserId: () => rt.currentUserId(),
    loadModules: (names) => rt.loadModules(names),
    require: (name) => win.require?.(name),
    int64,
    int64Key,
    serverNow: () => rt.serverNow(),
    lateMs: LATE_MS,
    pageNotifiedUpTo,
    isMuted: deps.isMuted,
    getLastPageNotification: () => lastPageNotification,
    withFallbackFlag: (fn) => {
      raisingFallback = true;
      try {
        fn();
      } finally {
        raisingFallback = false;
      }
    },
    createNotification: (title, options) => new FMessNotification(title, options),
    say: (en, vi) => rt.say(en, vi),
  });

  return {
    shown,
    createNotification: (title, options) => new FMessNotification(title, options),
    readMessageDetails,
    isOldNews,
    unreadChats,
    notifyNewestChat,
  };
}
