import { chatLinks } from '../dom/queries.ts';
import type { FMessSettings } from '../globals.ts';
import { int64, int64Key, moduleFunction, type Runtime } from '../runtime.ts';
import { ATTR_SIDEBAR_COLLAPSED } from '../theme/contract.ts';

export interface FMessNotificationLike {
  readonly fmessId: number;
  readonly fmessSent: Promise<unknown>;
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

export interface NotificationSenderDetails {
  thread: string;
  sender: string;
  senderPicture?: string | null;
  group: { name: string | null; picture: string | null } | null;
}

export interface NotificationAbout {
  details?: NotificationSenderDetails | null;
  noticedAt?: number;
}

export interface NotificationTagCoordinator {
  beforeCreate: (tag: string) => boolean;
  onCreated: (tag: string, notification: FMessNotificationLike) => void;
}

export interface NotificationsDeps {
  settings?: Pick<FMessSettings, 'notifications'>;
  isMuted: () => boolean;
  shouldRing: (notification: { silent?: boolean }) => Promise<boolean>;
  getLastSound: () => { at: number; played: Promise<boolean> };
}

export interface NotificationsHandle {
  shown: Map<number, FMessNotificationLike>;
  createNotification: (title: string, options?: NotificationOptions & { image?: string }) => FMessNotificationLike;
  unreadChats: (rows: HTMLAnchorElement[]) => Promise<UnreadChatList>;
  noteAbout: (tag: string, facts: NotificationAbout) => void;
  setTagCoordinator: (coordinator: NotificationTagCoordinator | null) => void;
  setNotificationsEnabled: (enabled: boolean) => void;
  openThread: (thread: string, encrypted?: boolean) => void;
}

const MAX_SHOWN_NOTIFICATIONS = 50;
const SHOWN_TTL_MS = 60 * 60 * 1000;
const MAX_ABOUT_ENTRIES = 100;
const MAX_FALLBACK_TAGS = 500;

export const isMutedChat = (chat: { muteExpireTimeMs?: unknown }, serverNowMs: number): boolean => {
  const until = int64(chat.muteExpireTimeMs);
  return until === -1n || until > BigInt(Math.floor(serverNowMs));
};

export function describeSender(
  win: Pick<Window, 'require'>,
  chat: Record<string, unknown>,
  contact?: Record<string, unknown> | null,
  participant?: Record<string, unknown> | null,
): NotificationSenderDetails {
  const picture = (name: string, row: Record<string, unknown> | null | undefined): string | null => {
    if (!row) return null;
    try {
      const fn = moduleFunction<(r: unknown) => string | null | undefined>(win.require?.(name));
      return typeof fn === 'function' ? (fn(row) ?? null) : null;
    } catch {
      return null;
    }
  };
  let isGroup = false;
  try {
    isGroup = Boolean(win.require?.('LSMessagingThreadTypeUtil')?.isGroup?.(chat.threadType));
  } catch {}
  const sender =
    (typeof participant?.nickname === 'string' && participant.nickname) ||
    (typeof contact?.name === 'string' && contact.name) ||
    (typeof chat.threadName === 'string' && chat.threadName) ||
    'Messenger';
  return {
    thread: String(int64(chat.threadKey)),
    sender,
    senderPicture: contact
      ? (picture('getLSMediaContactProfilePictureLargeUrl', contact) ??
        picture('getLSMediaContactProfilePictureUrl', contact))
      : null,
    group: isGroup
      ? {
          name: typeof chat.threadName === 'string' && chat.threadName ? chat.threadName : null,
          picture: picture('getLSMediaThreadPictureUrl', chat),
        }
      : null,
  };
}

export function listedChat(doc: Document, thread: string): HTMLAnchorElement | undefined {
  const pattern = new RegExp(`/t/${thread}/?$`);
  return chatLinks(doc).find((link) => pattern.test(link.getAttribute('href') ?? ''));
}

export function openThread(rt: Pick<Runtime, 'win' | 'doc'>, thread: string, encrypted = false): void {
  const row = listedChat(rt.doc, thread);
  if (row) {
    row.click();
    return;
  }
  rt.win.history.pushState(null, '', `/messages/${encrypted ? 'e2ee/' : ''}t/${thread}/`);
  const PopEvent =
    (rt.win as unknown as { PopStateEvent?: typeof PopStateEvent }).PopStateEvent ??
    (typeof PopStateEvent === 'function' ? PopStateEvent : Event);
  rt.win.dispatchEvent(new PopEvent('popstate'));
}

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
  const about = new Map<string, NotificationAbout>();
  const fallbackTags = new Set<string>();
  let tagCoordinator: NotificationTagCoordinator | null = null;
  let notificationsOn = deps.settings?.notifications !== false;
  let nextId = Math.floor(Math.random() * 1e9);

  const noteAbout = (tag: string, facts: NotificationAbout): void => {
    about.delete(tag);
    about.set(tag, facts);
    if (about.size > MAX_ABOUT_ENTRIES) {
      const oldest = about.keys().next().value;
      if (oldest !== undefined) about.delete(oldest);
    }
  };

  const resolveSound = async (notification: FMessNotificationLike): Promise<boolean> => {
    if (!notificationsOn) return false;
    const noticedAt = about.get(notification.tag)?.noticedAt;
    if (noticedAt !== undefined) {
      const sound = deps.getLastSound();
      if (noticedAt - sound.at <= 3000 && (await rt.within(sound.played, 1500))) {
        return false;
      }
    }
    return deps.shouldRing(notification);
  };

  const sendNotification = async (notification: FMessNotificationLike): Promise<unknown> => {
    const details = about.get(notification.tag)?.details ?? null;
    const message = details
      ? {
          thread: details.thread,
          sender: details.sender,
          group: details.group ? { name: details.group.name } : null,
        }
      : null;
    return rt.invoke('notify', {
      id: notification.fmessId,
      title: notification.title,
      body: notification.body || (notification.tag ? rt.say('New message', 'Tin nhắn mới') : ''),
      message,
      sound: await resolveSound(notification),
      tag: notification.tag || null,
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
    readonly fmessSent: Promise<unknown>;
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
      this.tag = String(options.tag ?? '');
      this.icon = options.icon ?? '';
      this.image = options.image ?? '';
      this.data = options.data ?? null;
      this.silent = Boolean(options.silent);
      this.fmessId = 0;
      if (this.tag) {
        if (tagCoordinator) {
          if (tagCoordinator.beforeCreate(this.tag)) {
            this.fmessSent = Promise.resolve();
            return;
          }
          tagCoordinator.onCreated(this.tag, this);
        } else {
          if (fallbackTags.has(this.tag)) {
            this.fmessSent = Promise.resolve();
            return;
          }
          fallbackTags.add(this.tag);
          if (fallbackTags.size > MAX_FALLBACK_TAGS) {
            const oldest = fallbackTags.values().next().value;
            if (oldest !== undefined) fallbackTags.delete(oldest);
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
      this.fmessSent = sendNotification(this);
      this.fmessSent.then(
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

  return {
    shown,
    createNotification: (title, options) => new FMessNotification(title, options),
    unreadChats,
    noteAbout,
    setTagCoordinator: (coordinator) => {
      tagCoordinator = coordinator;
    },
    setNotificationsEnabled: (enabled) => {
      notificationsOn = enabled;
    },
    openThread: (thread, encrypted = false) => openThread(rt, thread, encrypted),
  };
}
