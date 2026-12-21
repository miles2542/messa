import type { ActivityTracker } from '../dom/activity.ts';
import { chatLinks } from '../dom/queries.ts';
import type { Runtime } from '../runtime.ts';
import { ATTR_UNREAD } from '../theme/contract.ts';
import { isMutedChat, type UnreadChatList } from './notifications.ts';

const REQL_MODULES = ['ReQL', 'LSDatabaseSingleton', 'MWPIsThreadUnread', 'LSMessagingThreadTypeUtil'];
const REQL_DEBOUNCE_MS = 1_000;
const BADGE_IDLE_MS = 1_500;
const BADGE_TAKE_LIMIT = 100;

export interface UnreadBadgeDeps {
  activity: Pick<ActivityTracker, 'isIdle'>;
  onChatsPage: () => boolean;
  getLastScrollAt: () => number;
  unreadChats: (rows: HTMLAnchorElement[]) => Promise<UnreadChatList>;
  notifyNewestChat: () => Promise<void>;
}

export function installUnreadBadge(rt: Runtime, deps: UnreadBadgeDeps): void {
  const { win, doc, perf } = rt;
  let lastUnread = -1;
  let watchedList: Element | null = null;
  let listChanged = true;
  let counting = false;
  let fallbackTimer: ReturnType<typeof rt.setTimeout> | 0 = 0;

  let reqlActive = false;
  let reqlUnsupported = false;
  let reqlTrying = false;
  let reqlAttempts = 0;
  let lastReqlAttempt = -Infinity;
  let reqlDebounce: ReturnType<typeof rt.setTimeout> | 0 = 0;
  let reqlDirty = false;
  let reqlCount: (() => Promise<number>) | null = null;

  const listWatcher = new MutationObserver(() => {
    listChanged = true;
  });

  const applyCount = (count: number): void => {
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
  };

  const runReqlCount = async (): Promise<void> => {
    if (!reqlCount) return;
    if (counting) {
      reqlDirty = true;
      return;
    }
    counting = true;
    reqlDirty = false;
    let count: number | null = null;
    try {
      count = await reqlCount();
    } catch {
    } finally {
      counting = false;
    }
    if (count !== null) applyCount(count);
    if (reqlDirty) scheduleReqlCount();
  };

  const scheduleReqlCount = (delay = REQL_DEBOUNCE_MS): void => {
    if (!reqlActive) return;
    reqlDirty = true;
    rt.clearTimeout(reqlDebounce);
    reqlDebounce = rt.setTimeout(() => {
      reqlDebounce = 0;
      if (doc.hidden || !deps.activity.isIdle(BADGE_IDLE_MS)) {
        scheduleReqlCount(BADGE_IDLE_MS);
        return;
      }
      void runReqlCount();
    }, delay);
  };

  let fallbackPoll: ReturnType<typeof rt.setInterval> | 0 = 0;

  const tryInstallReql = async (): Promise<void> => {
    if (reqlActive || reqlUnsupported || reqlTrying) return;
    reqlTrying = true;
    reqlAttempts += 1;
    lastReqlAttempt = perf.now();
    try {
      await rt.loadModules(REQL_MODULES);
      const ReQL = win.require?.('ReQL');
      const db = await win.require?.('LSDatabaseSingleton')?.LSDatabaseSingleton;
      const unreadMod = win.require?.('MWPIsThreadUnread');
      const util = win.require?.('LSMessagingThreadTypeUtil');
      const isThreadUnreadForViewer = unreadMod?.isThreadUnreadForViewer;
      if (
        typeof ReQL?.fromTableDescending !== 'function' ||
        typeof ReQL?.fromTableAscending !== 'function' ||
        typeof ReQL?.toArrayAsync !== 'function' ||
        typeof db?.tables?.threads?.index !== 'function' ||
        typeof isThreadUnreadForViewer !== 'function' ||
        typeof util?.isMessengerOrE2EEInbox !== 'function' ||
        typeof util?.isOpenOrArmadilloFnFThread !== 'function' ||
        typeof util?.isArmadilloSecure !== 'function'
      ) {
        reqlUnsupported = true;
        return;
      }
      const threads = db.tables.threads;
      reqlCount = async (): Promise<number> => {
        const rows = (await ReQL.toArrayAsync(
          ReQL.fromTableDescending(threads.index('lastActivityTimestampMs')).take(BADGE_TAKE_LIMIT),
        )) as Array<Record<string, unknown>>;
        const nowMs = rt.serverNow();
        let count = 0;
        for (const chat of rows) {
          if (!util.isMessengerOrE2EEInbox(chat.folderName)) continue;
          if (!util.isOpenOrArmadilloFnFThread(chat)) continue;
          if (chat.isHidden && !util.isArmadilloSecure(chat.threadType)) continue;
          if (isThreadUnreadForViewer(chat) && !isMutedChat(chat, nowMs)) count += 1;
        }
        return count;
      };
      reqlActive = true;
      rt.clearInterval(fallbackPoll);
      fallbackPoll = 0;
      listWatcher.disconnect();
      watchedList = null;
      ReQL.fromTableAscending(threads).subscribe(() => scheduleReqlCount());
      scheduleReqlCount(0);
    } catch {
      // Bootloader/modules not ready yet; retry on user-ready or fallback tick.
    } finally {
      reqlTrying = false;
    }
  };

  rt.onCurrentUserReady(() => {
    void tryInstallReql();
  });

  if (typeof doc.addEventListener === 'function') {
    doc.addEventListener(
      'visibilitychange',
      () => {
        if (!doc.hidden && reqlActive && reqlDirty) scheduleReqlCount(0);
      },
      { passive: true },
    );
  }

  // DOM fallback used only when ReQL/LS thread APIs are unavailable (e.g. synthetic fixture).
  fallbackPoll = rt.setInterval(async () => {
    if (reqlActive) return;
    if (!reqlUnsupported && !reqlTrying && reqlAttempts < 3 && perf.now() - lastReqlAttempt >= 15_000) {
      void tryInstallReql();
    }
    if (
      counting ||
      !deps.onChatsPage() ||
      doc.hidden ||
      !deps.activity.isIdle(BADGE_IDLE_MS) ||
      perf.now() - deps.getLastScrollAt() < 1000
    ) {
      return;
    }
    const list =
      doc.querySelector('[role="grid"] [role="row"] a[href*="/messages/"]')?.closest('[role="grid"]') ?? null;
    if (list !== watchedList) {
      listWatcher.disconnect();
      if (list) listWatcher.observe(list, { subtree: true, childList: true, characterData: true });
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
    applyCount(count);
  }, 2000);
}
