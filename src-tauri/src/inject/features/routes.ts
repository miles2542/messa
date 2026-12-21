import { fieldWithCursor, findComposerTextbox, onChatsPage } from '../dom/queries.ts';
import type { Runtime } from '../runtime.ts';
import { ATTR_CHATS, ATTR_MEDIA } from '../theme/contract.ts';

export interface RoutesDeps {
  isViewerOpen: () => boolean;
  onViewerTick: () => void;
  onViewerToggle: (open: boolean) => void;
  onClearOpenChatNotifications: () => void;
  onRouteChange?: () => void;
}

export interface RoutesHandle {
  onChatsPage: () => boolean;
  isViewerOpen: () => boolean;
  syncRoute: () => void;
  checkViewer: () => void;
}

const IN_APP_PATHS = ['/messages', '/messenger_media', '/groupcall', '/videocall'];
const isFacebookHost = (host: string): boolean =>
  ['facebook.com', 'messenger.com'].some((domain) => host === domain || host.endsWith(`.${domain}`));

export function installRoutes(rt: Runtime, deps: RoutesDeps): RoutesHandle {
  const { win, doc, loc } = rt;
  let lastPath: string | null = null;
  let chatVisit = 0;
  let viewerOpen = false;
  let viewerCloseTimer: ReturnType<typeof rt.setInterval> | undefined;
  let focusCleanup: (() => void) | null = null;

  const focusComposer = (): void => {
    focusCleanup?.();
    focusCleanup = null;
    const previous = findComposerTextbox(doc);
    const startedIn = fieldWithCursor(doc);
    const startedAt = Date.now();
    let frame = 0;
    let done = false;
    let timeout: ReturnType<typeof rt.setTimeout> | 0 = 0;
    const ObserverCtor =
      (win as unknown as { MutationObserver?: typeof MutationObserver }).MutationObserver ??
      (typeof MutationObserver === 'function' ? MutationObserver : undefined);
    let observer: MutationObserver | null = null;

    const stop = (): void => {
      if (done) return;
      done = true;
      if (frame) {
        rt.cancelAnimationFrame(frame);
        frame = 0;
      }
      if (timeout) {
        rt.clearTimeout(timeout);
        timeout = 0;
      }
      observer?.disconnect();
      observer = null;
      if (focusCleanup === stop) focusCleanup = null;
    };

    const check = (timedOut = false): void => {
      if (done) return;
      const box = findComposerTextbox(doc);
      const field = fieldWithCursor(doc);
      if (field && field !== box && field !== previous && field !== startedIn) {
        stop();
        return;
      }
      if (box && (box !== previous || Date.now() - startedAt > 500 || timedOut)) {
        if (doc.activeElement !== box) box.focus();
        stop();
        return;
      }
      if (timedOut) stop();
    };

    const schedule = (): void => {
      if (done || frame) return;
      frame = rt.requestAnimationFrame(() => {
        frame = 0;
        check(false);
      });
    };

    focusCleanup = stop;
    const target = doc.querySelector('[role="main"]') ?? doc.body ?? doc.documentElement;
    if (ObserverCtor && target) {
      observer = new ObserverCtor(schedule);
      observer.observe(target, { childList: true, subtree: true });
    }
    timeout = rt.setTimeout(() => check(true), 1500);
    schedule();
  };

  const syncRoute = (): void => {
    doc.documentElement.toggleAttribute(ATTR_CHATS, onChatsPage(loc));
    const inViewer = deps.isViewerOpen();
    doc.documentElement.toggleAttribute(ATTR_MEDIA, inViewer);
    if (inViewer !== viewerOpen) {
      viewerOpen = inViewer;
      rt.clearInterval(viewerCloseTimer);
      if (inViewer) {
        viewerCloseTimer = rt.setInterval(() => {
          deps.onViewerTick();
          checkViewer();
        }, 100);
      }
      deps.onViewerToggle(inViewer);
    }
    if (loc.pathname !== lastPath) {
      const chatOf = (path: string | null): string | null =>
        path?.match(/^\/messages\/(?:e2ee\/)?t\/([^/]+)/)?.[1] ?? path;
      const anotherChat = chatOf(loc.pathname) !== chatOf(lastPath);
      lastPath = loc.pathname;
      if (anotherChat) chatVisit += 1;
      if (/^\/messages\/(e2ee\/)?t\//.test(lastPath)) {
        focusComposer();
        rt.setTimeout(() => deps.onClearOpenChatNotifications());
        if (anotherChat) {
          const previousBox = findComposerTextbox(doc);
          const visit = chatVisit;
          rt.setTimeout(() => win.__fmessReturnDraft?.(previousBox, () => visit === chatVisit));
        }
      }
      deps.onRouteChange?.();
    }
  };

  const checkViewer = (): void => {
    if (!doc.documentElement) return;
    if (viewerOpen !== deps.isViewerOpen()) syncRoute();
  };

  for (const method of ['pushState', 'replaceState'] as const) {
    const original = history[method];
    history[method] = function (this: History, ...args: Parameters<History['pushState']>) {
      const result = original.apply(this, args);
      syncRoute();
      return result;
    };
  }
  win.addEventListener('popstate', syncRoute);
  win.navigation?.addEventListener('currententrychange', syncRoute);
  rt.withRoot(syncRoute);

  doc.addEventListener(
    'click',
    (event) => {
      if (!onChatsPage(loc) || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
      if (!link) return;
      const url = new URL(link.href, loc.href);
      if (!isFacebookHost(url.hostname) || IN_APP_PATHS.some((p) => url.pathname.startsWith(p))) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      win.open(url.href, '_blank', 'noopener');
    },
    true,
  );

  return {
    onChatsPage: () => onChatsPage(loc),
    isViewerOpen: deps.isViewerOpen,
    syncRoute,
    checkViewer,
  };
}
