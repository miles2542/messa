import { chatLinks } from '../dom/queries.ts';
import type { Runtime } from '../runtime.ts';
import { ATTR_UNREAD } from '../theme/contract.ts';
import type { UnreadChatList } from './notifications.ts';

export interface UnreadBadgeDeps {
  onChatsPage: () => boolean;
  getLastScrollAt: () => number;
  unreadChats: (rows: HTMLAnchorElement[]) => Promise<UnreadChatList>;
  notifyNewestChat: () => Promise<void>;
}

export function installUnreadBadge(rt: Runtime, deps: UnreadBadgeDeps): void {
  const { doc, perf } = rt;
  let lastUnread = -1;
  let watchedList: Element | null = null;
  let listChanged = true;
  let counting = false;
  let fallbackTimer: ReturnType<typeof rt.setTimeout> | 0 = 0;

  const listWatcher = new MutationObserver(() => {
    listChanged = true;
  });

  rt.setInterval(async () => {
    if (counting || !deps.onChatsPage() || perf.now() - deps.getLastScrollAt() < 1000) return;
    const list =
      doc.querySelector('[role="grid"] [role="row"] a[href*="/messages/"]')?.closest('[role="grid"]') ?? null;
    if (list !== watchedList) {
      listWatcher.disconnect();
      if (list) listWatcher.observe(list, { subtree: true, childList: true, characterData: true, attributes: true });
      watchedList = list;
      listChanged = true;
    }
    if (!listChanged) return;
    listChanged = false;
    counting = true;
    let count: number;
    try {
      count = (await deps.unreadChats(chatLinks(doc))).length;
    } finally {
      counting = false;
    }
    if (count === lastUnread) return;
    const rose = lastUnread >= 0 && count > lastUnread && perf.now() > 10000;
    lastUnread = count;
    if (count) doc.documentElement.setAttribute(ATTR_UNREAD, String(count));
    else doc.documentElement.removeAttribute(ATTR_UNREAD);
    rt.invoke('set_unread_count', { count }).catch(() => {});
    if (rose && !doc.hasFocus()) {
      rt.clearTimeout(fallbackTimer);
      fallbackTimer = rt.setTimeout(() => {
        deps.notifyNewestChat();
      }, 1500);
    }
  }, 2000);
}
