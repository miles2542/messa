import { chatLinks, findComposerTextbox } from '../dom/queries.ts';
import type { Runtime } from '../runtime.ts';
import type { FMessNotificationLike } from './notifications.ts';

export interface ReplyBoxLike {
  isConnected: boolean;
  textContent: string | null;
  focus(): void;
  dispatchEvent(event: Event): boolean;
}

export interface ReplyControllerEnv {
  getPathname: () => string;
  historyBack: () => void;
  getComposer: () => ReplyBoxLike | null;
  openChat: (id: number, thread: string) => void;
  execCommand: (command: string, showUI?: boolean, value?: string) => boolean;
  createNotification: (title: string, options: { body: string }) => { onclick: ((event: Event) => void) | null };
  say: (en: string, vi: string) => string;
  waitFor: <T>(check: () => T | null | undefined | false, ms: number) => Promise<T | null>;
  KeyboardEventCtor?: typeof KeyboardEvent;
  now?: () => number;
}

export interface ReplyController {
  reply: (id: number, thread: string, text: string) => Promise<boolean>;
  returnDraft: (previousBox?: unknown, stillHere?: () => boolean) => Promise<void>;
}

const MAX_STRAY_DRAFTS = 30;
const STRAY_DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

/** Coordinates sequential notification replies while preserving in-progress chat drafts. */
export function createReplyController(env: ReplyControllerEnv): ReplyController {
  const KeyEvent = env.KeyboardEventCtor ?? KeyboardEvent;
  const now = env.now ?? Date.now;
  let replying: Promise<unknown> = Promise.resolve();
  const strayDrafts = new Map<string, { text: string; at: number }>();

  const pruneStrayDrafts = (ts: number): void => {
    const cutoff = ts - STRAY_DRAFT_TTL_MS;
    for (const [key, entry] of strayDrafts) {
      if (entry.at < cutoff) strayDrafts.delete(key);
    }
  };

  const saveStrayDraft = (thread: string, text: string): void => {
    const ts = now();
    pruneStrayDrafts(ts);
    strayDrafts.delete(thread);
    strayDrafts.set(thread, { text, at: ts });
    while (strayDrafts.size > MAX_STRAY_DRAFTS) {
      const oldest = strayDrafts.keys().next().value;
      if (oldest === undefined) break;
      strayDrafts.delete(oldest);
    }
  };

  const returnDraft = async (previousBox?: unknown, stillHere: () => boolean = () => true): Promise<void> => {
    const openThread = () => env.getPathname().match(/^\/messages\/(?:e2ee\/)?t\/([^/]+)/)?.[1];
    const thread = openThread();
    pruneStrayDrafts(now());
    const draft = thread ? strayDrafts.get(thread)?.text : undefined;
    if (!draft || !thread) return;
    const box = await env.waitFor(
      () => (stillHere() && openThread() === thread && env.getComposer() !== previousBox ? env.getComposer() : null),
      5000,
    );
    if (!box || !stillHere() || openThread() !== thread || env.getComposer() !== box || box.textContent?.trim()) return;
    box.focus();
    env.execCommand('insertText', false, draft);
    if (await env.waitFor(() => (box.isConnected && box.textContent?.includes(draft.trim()) ? true : null), 2000)) {
      strayDrafts.delete(thread);
    }
  };

  const replyNow = async (id: number, thread: string, text: string): Promise<boolean> => {
    const inChat = () => new RegExp(`^/messages/(?:e2ee/)?t/${thread}/?$`).test(env.getPathname());
    const before = env.getPathname();
    const opening = !inChat();
    const oldBox = env.getComposer();
    if (opening) env.openChat(id, thread);
    const box =
      (await env.waitFor(
        () => (inChat() && (!opening || env.getComposer() !== oldBox) ? env.getComposer() : null),
        10000,
      )) ?? (inChat() ? env.getComposer() : null);
    const here = () => Boolean(box?.isConnected) && inChat() && env.getComposer() === box;
    let sent = false;
    let draft = '';
    let draftOut = false;
    if (here() && box) {
      box.focus();
      draft = box.textContent?.trim() ? (box.textContent ?? '') : '';
      if (draft) {
        env.execCommand('selectAll');
        env.execCommand('delete');
        draftOut = true;
        await env.waitFor(() => (!box.textContent?.trim() ? true : null), 1000);
      }
      if (here()) {
        box.focus();
        env.execCommand('insertText', false, text);
        if ((await env.waitFor(() => (box.textContent?.trim() ? true : null), 1000)) && here()) {
          box.dispatchEvent(
            new KeyEvent('keydown', {
              key: 'Enter',
              code: 'Enter',
              keyCode: 13,
              which: 13,
              bubbles: true,
              cancelable: true,
            }),
          );
          sent = Boolean(await env.waitFor(() => (!box.textContent?.trim() ? true : null), 3000));
        }
      }
      if (draftOut && here()) {
        if (!sent) {
          env.execCommand('selectAll');
          env.execCommand('delete');
        }
        box.focus();
        env.execCommand('insertText', false, draft);
        draftOut = false;
      }
    }
    if (draftOut) saveStrayDraft(thread, draft);
    if (!sent) {
      const notice = env.createNotification(env.say('Reply not sent', 'Chưa gửi được tin trả lời'), {
        body: draftOut ? `${text}\n\n${env.say('Your draft', 'Bản nháp của bạn')}: ${draft}` : text,
      });
      notice.onclick = () => env.openChat(id, thread);
      return false;
    }
    if (draftOut) {
      const notice = env.createNotification(env.say('Your draft is kept', 'Bản nháp của bạn vẫn còn'), { body: draft });
      notice.onclick = () => env.openChat(id, thread);
    }
    if (env.getPathname() !== before && inChat() && /^\/messages\/(e2ee\/)?t\//.test(before)) env.historyBack();
    return true;
  };

  return {
    reply(id: number, thread: string, text: string): Promise<boolean> {
      const task = replying.then(() => replyNow(id, thread, text));
      replying = task.catch(() => {});
      return task;
    },
    returnDraft,
  };
}

export interface NotificationReplyDeps {
  shown: Map<number, FMessNotificationLike>;
  createNotification: (title: string, options?: NotificationOptions) => FMessNotificationLike;
}

export interface NotificationReplyHandle {
  clearOpenChatNotifications: () => void;
}

export function installNotificationReply(rt: Runtime, deps: NotificationReplyDeps): NotificationReplyHandle {
  const { win, doc, loc } = rt;

  win.__fmessNotificationClicked = (id: number, thread?: string) => {
    const notification = deps.shown.get(id);
    win.focus();
    if (notification) notification.fmessFire('click');
    else if (thread) {
      chatLinks(doc)
        .find((row) => new RegExp(`/t/${thread}/?$`).test(row.getAttribute('href') ?? ''))
        ?.click();
    }
  };

  const openChat = (id: number, thread: string): void => {
    const notification = deps.shown.get(id);
    if (notification) {
      notification.fmessFire('click');
      return;
    }
    const row = chatLinks(doc).find((link) => new RegExp(`/t/${thread}/?$`).test(link.getAttribute('href') ?? ''));
    if (row) {
      row.click();
      return;
    }
    history.pushState(null, '', `/messages/t/${thread}/`);
    win.dispatchEvent(new PopStateEvent('popstate'));
  };

  const controller = createReplyController({
    getPathname: () => loc.pathname,
    historyBack: () => history.back(),
    getComposer: () => findComposerTextbox(doc),
    openChat,
    execCommand: (command, showUI, value) => doc.execCommand(command, showUI, value),
    createNotification: (title, options) => deps.createNotification(title, options),
    say: (en, vi) => rt.say(en, vi),
    waitFor: (check, ms) => rt.waitFor(check, ms),
  });

  win.__fmessReply = controller.reply;
  win.__fmessReturnDraft = controller.returnDraft;

  const clearOpenChatNotifications = (): void => {
    const thread = loc.pathname.match(/^\/messages\/(?:e2ee\/)?t\/(\d+)/)?.[1];
    if (thread && doc.hasFocus()) rt.invoke('clear_notifications', { thread }).catch(() => {});
  };
  win.addEventListener('focus', clearOpenChatNotifications);

  return { clearOpenChatNotifications };
}
