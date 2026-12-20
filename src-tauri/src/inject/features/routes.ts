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
  let focusTimer: ReturnType<typeof rt.setInterval> | undefined;

  const focusComposer = (): void => {
    rt.clearInterval(focusTimer);
    const previous = findComposerTextbox(doc);
    const startedIn = fieldWithCursor(doc);
    let tries = 0;
    const timer = (focusTimer = rt.setInterval(() => {
      tries += 1;
      const box = findComposerTextbox(doc);
      const field = fieldWithCursor(doc);
      if (field && field !== box && field !== previous && field !== startedIn) {
        rt.clearInterval(timer);
        return;
      }
      if ((box && (box !== previous || tries > 10)) || tries > 60) {
        rt.clearInterval(timer);
        if (box && doc.activeElement !== box) box.focus();
      }
    }, 50));
  };

  const syncRoute = (): void => {
    doc.documentElement.toggleAttribute(ATTR_CHATS, onChatsPage(loc));
    const inViewer = deps.isViewerOpen();
    doc.documentElement.toggleAttribute(ATTR_MEDIA, inViewer);
    if (inViewer !== viewerOpen) {
      viewerOpen = inViewer;
      rt.clearInterval(viewerCloseTimer);
      if (inViewer) viewerCloseTimer = rt.setInterval(deps.onViewerTick, 100);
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
  rt.setInterval(() => {
    if (doc.documentElement && viewerOpen !== deps.isViewerOpen()) syncRoute();
  }, 200);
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
  };
}
