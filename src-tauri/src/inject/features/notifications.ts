import { chatLinks } from '../dom/queries.ts';
import type { MessageNotificationMeta } from '../facebook/modules.ts';
import { int64, int64Key, LATE_MS, type Runtime } from '../runtime.ts';
import { ATTR_SIDEBAR_COLLAPSED } from '../theme/contract.ts';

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
  shouldRing: (notification: { silent?: boolean }) => Promise<boolean>;
  pageMessages: Map<string, MessageNotificationMeta>;
}

export interface NotificationsHandle {
  shown: Map<number, FMessNotificationLike>;
  createNotification: (title: string, options?: NotificationOptions) => FMessNotificationLike;
  isOldNews: (db: unknown, message: unknown) => Promise<boolean>;
  unreadChats: (rows: HTMLAnchorElement[]) => Promise<UnreadChatList>;
  notifyNewestChat: () => Promise<void>;
}

const MAX_SHOWN_NOTIFICATIONS = 50;
const SHOWN_TTL_MS = 60 * 60 * 1000;
const MAX_PAGE_NOTIFIED_UP_TO = 200;

export const isMutedChat = (chat: { muteExpireTimeMs?: unknown }, serverNowMs: number): boolean => {
  const until = int64(chat.muteExpireTimeMs);
  return until === -1n || until > BigInt(Math.floor(serverNowMs));
};

const isSrOnlyElement = (el: Element | null, win: Window | null | undefined): boolean => {
  if (!el) return false;
  if (el.closest?.('[aria-hidden="true"]')) return true;
  const getStyle = win?.getComputedStyle ?? (typeof getComputedStyle === 'function' ? getComputedStyle : null);
  if (!getStyle) return false;
  try {
    const style = getStyle(el);
    if (style.visibility === 'hidden') return true;
    if (style.clip === 'rect(0px, 0px, 0px, 0px)' || style.clip === 'rect(0, 0, 0, 0)') return true;
    if (style.clipPath === 'inset(50%)') return true;
    if (style.position === 'absolute' && style.width === '1px' && style.height === '1px') return true;
  } catch {}
  return false;
};

export function collectRowTexts(
  doc: Document,
  row: Element,
): Array<{ text: string; visible: boolean; srOnly: boolean }> {
  const isCollapsed = Boolean(doc.documentElement?.hasAttribute?.(ATTR_SIDEBAR_COLLAPSED));
  const texts: Array<{ text: string; visible: boolean; srOnly: boolean }> = [];
  const walker = doc.createTreeWalker(row, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const img =
      node.nodeType === 1 && (node as Element).tagName === 'IMG' ? (node as HTMLImageElement) : null;
    const imgBox = img?.getBoundingClientRect();
    const imgWidth = imgBox?.width ?? 0;
    const attrWidth = img ? Number(img.getAttribute('width')) : 0;
    const isEmoji = Boolean(
      img &&
        img.alt &&
        ((imgWidth > 0 && imgWidth <= 24) ||
          (isCollapsed && imgWidth === 0 && (img.src?.includes('emoji') || (attrWidth > 0 && attrWidth <= 24)))),
    );
    if (node.nodeType !== 3 && !isEmoji) continue;
    const text = isEmoji && img ? img.alt : (node.textContent?.trim() ?? '');
    const host = isEmoji && img ? img : node.parentElement;
    const box = host?.getBoundingClientRect();
    if (text && box) {
      texts.push({
        text,
        visible: box.width > 1 && box.height > 1,
        srOnly: isCollapsed ? isSrOnlyElement(host, doc.defaultView) : false,
      });
    }
  }
  return texts;
}

export function extractChatSummary(doc: Document, row: Element): { name: string; preview: string } {
  const parts = collectRowTexts(doc, row);
  let texts = parts.filter((part) => part.visible).map((part) => part.text);
  if (texts.length === 0 && doc.documentElement?.hasAttribute?.(ATTR_SIDEBAR_COLLAPSED)) {
    texts = parts.filter((part) => !part.srOnly).map((part) => part.text);
  }
  const age = texts.lastIndexOf('·');
  const preview = (age > 0 ? texts.slice(1, age) : texts.slice(1)).join(' ').replace(/\s+/g, ' ');
  return { name: texts[0] ?? '', preview };
}

export function installNotifications(rt: Runtime, deps: NotificationsDeps): NotificationsHandle {
  const { win, doc, nav } = rt;
  const shown = new Map<number, FMessNotificationLike>();
  const shownAt = new Map<number, number>();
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

  const sendNotification = async (notification: FMessNotificationLike): Promise<unknown> =>
    rt.invoke('notify', {
      id: notification.fmessId,
      title: notification.title,
      body: notification.body,
      sound: await deps.shouldRing(notification),
    });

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
          if (pageNotifiedUpTo.size > MAX_PAGE_NOTIFIED_UP_TO) {
            const oldest = pageNotifiedUpTo.keys().next().value;
            if (oldest !== undefined) pageNotifiedUpTo.delete(oldest);
          }
        }
      }
      this.fmessId = nextId++ % 0x7fffffff;
      const now = Date.now();
      const cutoff = now - SHOWN_TTL_MS;
      for (const [id, at] of shownAt) {
        if (at < cutoff) {
          shownAt.delete(id);
          shown.delete(id);
        } else {
          break;
        }
      }
      shown.set(this.fmessId, this);
      shownAt.set(this.fmessId, now);
      while (shown.size > MAX_SHOWN_NOTIFICATIONS) {
        const oldest = shown.keys().next().value;
        if (oldest === undefined) break;
        shown.delete(oldest);
        shownAt.delete(oldest);
      }
      sendNotification(this).then(
        () => this.fmessFire('show'),
        () => this.fmessFire('error'),
      );
    }

    close(): void {
      shownAt.delete(this.fmessId);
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

  const isUnreadChat = (row: Element): boolean => {
    const texts = collectRowTexts(doc, row);
    const name = texts.findIndex((part) => part.visible);
    return name >= 0 && texts.slice(name + 1).some((part) => !part.visible);
  };

  const unreadChats = async (rows: HTMLAnchorElement[]): Promise<UnreadChatList> => {
    let isUnreadInMessenger: ((thread: string) => Promise<boolean | undefined>) | null = null;
    try {
      await rt.loadModules(['ReQL', 'LSDatabaseSingleton', 'MWPIsThreadUnread']);
      const ReQL = win.require?.('ReQL');
      const db = await win.require?.('LSDatabaseSingleton').LSDatabaseSingleton;
      const { isThreadUnreadForViewer } = win.require?.('MWPIsThreadUnread');
      if (typeof isThreadUnreadForViewer === 'function') {
        const nowMs = rt.serverNow();
        isUnreadInMessenger = async (thread: string) => {
          const chat = await ReQL.firstAsync(ReQL.fromTableAscending(db.tables.threads).getKeyRange(int64Key(thread)));
          return chat ? isThreadUnreadForViewer(chat) && !isMutedChat(chat, nowMs) : undefined;
        };
      }
    } catch {}
    const counted = new Set<string | null>();
    const uniqueRows: HTMLAnchorElement[] = [];
    for (const row of rows) {
      const href = row.getAttribute('href');
      if (counted.has(href)) continue;
      counted.add(href);
      uniqueRows.push(row);
    }
    const matches = await Promise.all(
      uniqueRows.map(async (row) => {
        const thread = row.getAttribute('href')?.match(/\/t\/(\d+)/)?.[1];
        const known =
          thread && isUnreadInMessenger ? await isUnreadInMessenger(thread).catch(() => undefined) : undefined;
        return known ?? isUnreadChat(row);
      }),
    );
    const unread: UnreadChatList = uniqueRows.filter((_, index) => matches[index]);
    unread.fromMessenger = Boolean(isUnreadInMessenger);
    return unread;
  };

  const chatSummary = (row: HTMLAnchorElement): { name: string; preview: string } => extractChatSummary(doc, row);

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
    isOldNews,
    unreadChats,
    notifyNewestChat,
  };
}
