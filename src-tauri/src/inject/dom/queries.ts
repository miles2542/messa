import { ATTR_LIST_PANE, ATTR_SIDEBAR_COLLAPSED } from '../theme/contract.ts';

export const isVisible = (el: Element | null | undefined): el is Element => {
  if (!el) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
};

interface ChatListCache {
  grid: Element | null;
  dirty: boolean;
  collapsed: boolean;
  links: HTMLAnchorElement[];
  visibility: WeakMap<Element, boolean>;
  gridObserver: MutationObserver | null;
  rootObserver: MutationObserver | null;
  observedRoot: Element | null;
  resizeBound: boolean;
}

const chatListCaches = new WeakMap<Document, ChatListCache>();

const getObserverCtor = (doc: Document): typeof MutationObserver | undefined => {
  const view = (doc as unknown as { defaultView?: { MutationObserver?: typeof MutationObserver } }).defaultView;
  return view?.MutationObserver ?? (typeof MutationObserver === 'function' ? MutationObserver : undefined);
};

const getWindow = (doc: Document): Window | undefined => {
  const view = (doc as unknown as { defaultView?: Window }).defaultView;
  return view ?? (typeof window !== 'undefined' ? window : undefined);
};

const findChatGrid = (doc: Document): Element | null => {
  const candidate =
    doc.querySelector?.(`[${ATTR_LIST_PANE}] [role="grid"]`) ??
    doc.querySelector?.('[role="navigation"] [role="grid"]') ??
    doc.querySelector?.('[role="grid"]') ??
    null;
  return candidate && typeof candidate.querySelectorAll === 'function' ? candidate : null;
};

const queryChatLinksDirect = (doc: Document, collapsed: boolean): HTMLAnchorElement[] =>
  [...doc.querySelectorAll<HTMLAnchorElement>('[role="grid"] [role="row"] a[href*="/messages/"]')].filter(
    (el) => (collapsed && el.isConnected && Boolean(el.closest?.(`[${ATTR_LIST_PANE}]`))) || isVisible(el),
  );

export const invalidateChatLinksCache = (doc: Document = document): void => {
  const cache = chatListCaches.get(doc);
  if (!cache) return;
  cache.dirty = true;
  cache.visibility = new WeakMap();
};

export const chatLinks = (doc: Document = document): HTMLAnchorElement[] => {
  const collapsed = doc.documentElement?.hasAttribute?.(ATTR_SIDEBAR_COLLAPSED) ?? false;
  const ObserverCtor = getObserverCtor(doc);
  if (!ObserverCtor || typeof doc.querySelector !== 'function') {
    return queryChatLinksDirect(doc, collapsed);
  }

  let cache = chatListCaches.get(doc);
  const activeGrid = cache?.grid && cache.grid.isConnected !== false ? cache.grid : findChatGrid(doc);
  if (!activeGrid) {
    if (cache?.grid) {
      cache.gridObserver?.disconnect();
      cache.grid = null;
      cache.dirty = true;
      cache.visibility = new WeakMap();
    }
    return queryChatLinksDirect(doc, collapsed);
  }

  if (!cache) {
    cache = {
      grid: null,
      dirty: true,
      collapsed,
      links: [],
      visibility: new WeakMap(),
      gridObserver: null,
      rootObserver: null,
      observedRoot: null,
      resizeBound: false,
    };
    chatListCaches.set(doc, cache);
  }

  const root = doc.documentElement ?? null;
  if (root && root !== cache.observedRoot) {
    cache.rootObserver?.disconnect();
    cache.observedRoot = root;
    cache.rootObserver = new ObserverCtor(() => {
      cache!.dirty = true;
      cache!.visibility = new WeakMap();
    });
    cache.rootObserver.observe(root, { attributes: true, attributeFilter: [ATTR_SIDEBAR_COLLAPSED] });
  }

  if (!cache.resizeBound) {
    const win = getWindow(doc);
    if (win && typeof win.addEventListener === 'function') {
      cache.resizeBound = true;
      win.addEventListener(
        'resize',
        () => {
          cache!.dirty = true;
          cache!.visibility = new WeakMap();
        },
        { passive: true },
      );
    }
  }

  if (activeGrid !== cache.grid) {
    cache.gridObserver?.disconnect();
    cache.grid = activeGrid;
    cache.dirty = true;
    cache.visibility = new WeakMap();
    cache.gridObserver = new ObserverCtor((records) => {
      cache!.dirty = true;
      for (const rec of records) {
        if (rec.type === 'attributes' && rec.target?.nodeType === 1) {
          const target = rec.target as Element;
          cache!.visibility.delete(target);
          const row = target.closest?.('[role="row"]');
          if (row) {
            for (const link of row.querySelectorAll?.('a[href*="/messages/"]') ?? []) {
              cache!.visibility.delete(link);
            }
          } else {
            cache!.visibility = new WeakMap();
          }
        }
      }
    });
    cache.gridObserver.observe(activeGrid, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['href', 'style', 'hidden', 'aria-hidden'],
    });
  }

  if (
    !cache.dirty &&
    cache.grid.isConnected !== false &&
    cache.collapsed === collapsed &&
    cache.links.every((el) => el.isConnected !== false)
  ) {
    return cache.links.slice();
  }

  if (cache.collapsed !== collapsed) {
    cache.visibility = new WeakMap();
  }

  let raw = [...cache.grid.querySelectorAll<HTMLAnchorElement>('[role="row"] a[href*="/messages/"]')];
  if (raw.length === 0) {
    raw = [...doc.querySelectorAll<HTMLAnchorElement>('[role="grid"] [role="row"] a[href*="/messages/"]')];
  }

  const links = raw.filter((el) => {
    if (collapsed && el.isConnected && Boolean(el.closest?.(`[${ATTR_LIST_PANE}]`))) {
      return true;
    }
    let vis = cache!.visibility.get(el);
    if (vis === undefined) {
      vis = isVisible(el);
      cache!.visibility.set(el, vis);
    }
    return vis;
  });

  cache.links = links;
  cache.collapsed = collapsed;
  cache.dirty = false;
  return links.slice();
};

export const findComposerTextbox = (doc: Document = document): HTMLElement | null => {
  const boxes = doc.querySelectorAll<HTMLElement>('[role="main"] [contenteditable="true"][role="textbox"]');
  for (const box of boxes) {
    if (!box.closest?.('[role="log"]')) return box;
  }
  return null;
};

export const fieldWithCursor = (doc: Document = document): Element | null =>
  doc.activeElement?.closest?.('input, textarea, [contenteditable="true"]') ?? null;

export const onChatsPage = (loc: Location = location): boolean =>
  /^\/(messages|messenger_media)(\/|$)/.test(loc.pathname);
