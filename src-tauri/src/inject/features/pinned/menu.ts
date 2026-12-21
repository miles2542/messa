import type { Runtime } from '../../runtime.ts';
import {
  ATTR_LIST_PANE,
  ATTR_PIN_ITEM,
  ATTR_PIN_SOURCE,
  ATTR_THREAD_ID,
  ID_PINNED_FALLBACK_MENU,
  ID_PINNED_STYLE,
} from '../../theme/contract.ts';
import {
  MAX_PINNED_CHATS,
  PIN_SVG_PATH,
  THREAD_ID_RE,
  type PinnedChatsDeps,
  type PinnedMenuSpec,
  type PinSessionApi,
} from './session.ts';

export interface PinnedMenuCtors {
  ElementCtor: typeof Element;
  NodeCtor: typeof Node;
  KeyboardEventCtor: typeof KeyboardEvent;
  ObserverCtor: typeof MutationObserver;
}

export interface PinnedMenu {
  pinMenuSpecFor: (threadId: string) => PinnedMenuSpec[];
  noteThreadMenuOpen: (row: Element) => void;
  injectIntoNativeMenu: () => boolean;
  clearInjectedMenuItems: (root?: ParentNode) => void;
  refreshOpenMenuIfNeeded: () => void;
  resetMenuUi: () => void;
  installListenersAndStyles: () => void;
}

export function createPinnedMenu(
  rt: Runtime,
  deps: PinnedChatsDeps,
  session: PinSessionApi,
  ctors: PinnedMenuCtors,
): PinnedMenu {
  const { win, doc } = rt;
  const { ElementCtor, NodeCtor, KeyboardEventCtor, ObserverCtor } = ctors;

  let pendingMenu: { threadId: string; previousMenu: Element | null; expiresAt: number } | null = null;
  let lastNoted: { id: string | null; at: number } = { id: null, at: 0 };
  let menuObserver: MutationObserver | null = null;
  let menuTimeout: ReturnType<typeof rt.setTimeout> | 0 = 0;
  let menuDefer: ReturnType<typeof rt.setTimeout> | 0 = 0;

  let activeNativeMenu: Element | null = null;
  let openMenuContext: { menu: Element; threadId: string } | null = null;
  let menuCloseObserver: MutationObserver | null = null;
  let menuCloseFrame = 0;
  let fallbackMenu: HTMLDivElement | null = null;

  const threadIdFromRow = (row: Element): string | null => {
    const direct = row?.closest?.(`[${ATTR_THREAD_ID}]`)?.getAttribute(ATTR_THREAD_ID);
    if (direct && THREAD_ID_RE.test(direct)) return direct;
    const href = row?.querySelector?.('a[href*="/t/"]')?.getAttribute('href') ?? '';
    const match = href.match(/\/t\/(\d+)/);
    return match?.[1] ?? null;
  };

  const stopMenuWatch = (): void => {
    rt.clearTimeout(menuTimeout);
    menuTimeout = 0;
    rt.clearTimeout(menuDefer);
    menuDefer = 0;
    menuObserver?.disconnect();
    menuObserver = null;
    pendingMenu = null;
  };

  const pinMenuSpecFor = (threadId: string): PinnedMenuSpec[] => {
    const activeSession = session.reconcileAccount();
    if (!activeSession || !activeSession.local || !THREAD_ID_RE.test(threadId)) return [];
    const cur = activeSession.local;
    const snapshot = session.getSnapshot();
    const entry = snapshot.find((item) => item.id === threadId);
    const items: PinnedMenuSpec[] = [];
    if (entry) {
      if (entry.source === 'synced') {
        items.push({
          action: 'unpin',
          label: rt.say('Hide pin (this device)', 'Ẩn ghim (thiết bị này)'),
          icon: 'unpin',
          run: () => session.unpinThread(threadId),
        });
      } else {
        items.push({
          action: 'unpin',
          label: rt.say('Unpin chat', 'Bỏ ghim đoạn chat'),
          icon: 'unpin',
          run: () => session.unpinThread(threadId),
        });
      }
      const index = snapshot.findIndex((item) => item.id === threadId);
      if (index > 0) {
        items.push({
          action: 'move-up',
          label: rt.say('Move pin up', 'Đưa ghim lên'),
          icon: 'up',
          run: () => session.movePinnedThread(threadId, -1),
        });
      }
      if (index >= 0 && index < snapshot.length - 1) {
        items.push({
          action: 'move-down',
          label: rt.say('Move pin down', 'Đưa ghim xuống'),
          icon: 'down',
          run: () => session.movePinnedThread(threadId, 1),
        });
      }
    } else if (cur.hidden.includes(threadId) && activeSession.serverIds.has(threadId)) {
      items.push({
        action: 'restore',
        label: rt.say('Restore synced pin', 'Khôi phục ghim đồng bộ'),
        icon: 'pin-synced',
        run: () => session.pinThread(threadId),
      });
    } else if (cur.pinned.length < MAX_PINNED_CHATS) {
      items.push({
        action: 'pin',
        label: rt.say('Pin chat (this device)', 'Ghim đoạn chat (thiết bị này)'),
        icon: 'pin-local',
        run: () => session.pinThread(threadId),
      });
    }
    return items;
  };

  const menuIconSvg = (kind: string): SVGElement => {
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '18');
    svg.setAttribute('height', '18');
    svg.setAttribute('aria-hidden', 'true');
    const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
    if (kind === 'up') {
      path.setAttribute('d', 'M12 6l-6 6h4v6h4v-6h4l-6-6Z');
      path.setAttribute('fill', 'currentColor');
    } else if (kind === 'down') {
      path.setAttribute('d', 'M12 18l6-6h-4V6h-4v6H6l6 6Z');
      path.setAttribute('fill', 'currentColor');
    } else if (kind === 'unpin') {
      path.setAttribute(
        'd',
        'M3.3 3.3a1 1 0 0 1 1.4 0l16 16a1 1 0 1 1-1.4 1.4l-6.3-6.3v5.1a1 1 0 1 1-2 0v-5.8H7.3a1 1 0 0 1-.7-1.7L9 9.6V8.4L3.3 4.7a1 1 0 0 1 0-1.4ZM16 3a1 1 0 0 1 .7 1.7L15 6.4v3.2l1.6 1.6-6.9-6.9L8 3h8Z',
      );
      path.setAttribute('fill', 'currentColor');
    } else if (kind === 'pin-synced') {
      path.setAttribute('d', PIN_SVG_PATH);
      path.setAttribute('fill', 'currentColor');
    } else {
      path.setAttribute('d', PIN_SVG_PATH);
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', 'currentColor');
      path.setAttribute('stroke-width', '1.75');
      path.setAttribute('stroke-linejoin', 'round');
    }
    svg.append(path);
    return svg;
  };

  const dismissOpenMenu = (): void => {
    doc.dispatchEvent(
      new KeyboardEventCtor('keydown', {
        key: 'Escape',
        code: 'Escape',
        keyCode: 27,
        which: 27,
        bubbles: true,
        cancelable: true,
      }),
    );
  };

  const stopMenuCloseWatch = (): void => {
    if (menuCloseFrame) rt.cancelAnimationFrame(menuCloseFrame);
    menuCloseFrame = 0;
    menuCloseObserver?.disconnect();
    menuCloseObserver = null;
    activeNativeMenu = null;
    openMenuContext = null;
  };

  const clearInjectedMenuItems = (root: ParentNode = doc): void => {
    for (const el of root.querySelectorAll(`[${ATTR_PIN_ITEM}]`)) el.remove();
    if (root === doc || root === activeNativeMenu) stopMenuCloseWatch();
  };

  const buildMenuItem = (spec: PinnedMenuSpec, threadId: string, signature: string): HTMLDivElement => {
    const el = doc.createElement('div');
    el.className = 'fmess-pin-menuitem';
    el.setAttribute('role', 'menuitem');
    el.setAttribute('tabindex', '0');
    el.setAttribute(ATTR_PIN_ITEM, spec.action);
    el.dataset.threadId = threadId;
    el.dataset.signature = signature;
    const icon = doc.createElement('span');
    icon.className = 'fmess-pin-menuitem-icon';
    icon.append(menuIconSvg(spec.icon));
    const text = doc.createElement('span');
    text.className = 'fmess-pin-menuitem-label';
    text.textContent = spec.label;
    el.append(icon, text);
    const activate = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      spec.run();
      clearInjectedMenuItems();
      dismissOpenMenu();
    };
    el.addEventListener('click', activate);
    el.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') activate(event);
    });
    return el;
  };

  const visibleThreadMenu = (): Element | null =>
    [...doc.querySelectorAll(`[role="menu"]:not([data-fmess-ui="reactions"]):not(#${ID_PINNED_FALLBACK_MENU})`)]
      .filter((menu) => {
        if (menu.closest('[role="main"]')) return false;
        const box = menu.getBoundingClientRect();
        if (box.width <= 0 || box.height <= 0) return false;
        const nativeItems = [...menu.querySelectorAll('[role="menuitem"]')].filter(
          (item) => !item.hasAttribute(ATTR_PIN_ITEM),
        );
        return nativeItems.length >= 2;
      })
      .at(-1) ?? null;

  const watchMenuClose = (menu: Element): void => {
    if (activeNativeMenu === menu) return;
    stopMenuCloseWatch();
    activeNativeMenu = menu;
    const checkClosed = () => {
      menuCloseFrame = 0;
      if (!activeNativeMenu) return;
      const box = activeNativeMenu.isConnected ? activeNativeMenu.getBoundingClientRect() : null;
      if (!box || box.width <= 0 || box.height <= 0) clearInjectedMenuItems(activeNativeMenu);
    };
    const scheduleCheck = () => {
      if (menuCloseFrame) return;
      menuCloseFrame = rt.requestAnimationFrame(checkClosed);
    };
    menuCloseObserver = new ObserverCtor(scheduleCheck);
    if (doc.body) {
      menuCloseObserver.observe(doc.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['style', 'hidden', 'aria-hidden', 'class'],
      });
    }
  };

  const renderMenuItems = (menu: Element, threadId: string): boolean => {
    const specs = pinMenuSpecFor(threadId);
    const signature = `${threadId}|${rt.getLocale()}|${specs.map((s) => `${s.action}:${s.label}`).join(',')}`;
    const existing = [...menu.querySelectorAll<HTMLElement>(`[${ATTR_PIN_ITEM}]`)];
    const unchanged = existing.length === specs.length && existing.every((el) => el.dataset.signature === signature);
    if (!unchanged) {
      for (const old of existing) old.remove();
      if (specs.length) {
        const firstNative = [...menu.querySelectorAll('[role="menuitem"]')].find(
          (item) => !item.hasAttribute(ATTR_PIN_ITEM),
        );
        const container = firstNative?.parentElement ?? menu;
        const fragment = doc.createDocumentFragment();
        for (const spec of specs) fragment.append(buildMenuItem(spec, threadId, signature));
        container.insertBefore(fragment, firstNative ?? container.firstChild);
      }
    }
    return specs.length > 0;
  };

  const injectIntoNativeMenu = (): boolean => {
    if (!pendingMenu) return false;
    if (Date.now() > pendingMenu.expiresAt) {
      stopMenuWatch();
      return false;
    }
    const menu = visibleThreadMenu();
    if (!menu) return false;
    const { threadId, previousMenu } = pendingMenu;
    const hasItems = renderMenuItems(menu, threadId);
    const current = session.getCurrentSession();
    if (hasItems || (current && current.local === null)) {
      watchMenuClose(menu);
      openMenuContext = { menu, threadId };
    } else {
      stopMenuCloseWatch();
    }
    if (menu !== previousMenu) stopMenuWatch();
    return true;
  };

  const refreshOpenMenuIfNeeded = (): void => {
    if (!openMenuContext) return;
    const { menu, threadId } = openMenuContext;
    if (!menu.isConnected || session.isNonInboxRoute() || !deps.onChatsPage()) {
      clearInjectedMenuItems(menu);
      return;
    }
    const box = menu.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) {
      clearInjectedMenuItems(menu);
      return;
    }
    renderMenuItems(menu, threadId);
  };

  const noteThreadMenuOpen = (row: Element): void => {
    if (!deps.onChatsPage() || session.isNonInboxRoute() || !session.currentPinnedAccount()) {
      stopMenuWatch();
      clearInjectedMenuItems();
      return;
    }
    const threadId = threadIdFromRow(row);
    if (!threadId) {
      stopMenuWatch();
      clearInjectedMenuItems();
      return;
    }
    const now = Date.now();
    if (lastNoted.id === threadId && now - lastNoted.at < 120) return;
    lastNoted = { id: threadId, at: now };
    const previousMenu = visibleThreadMenu();
    stopMenuWatch();
    pendingMenu = { threadId, previousMenu, expiresAt: now + 2000 };
    menuDefer = rt.setTimeout(() => {
      menuDefer = 0;
      injectIntoNativeMenu();
    }, 0);
    menuObserver = new ObserverCtor(() => {
      injectIntoNativeMenu();
    });
    if (doc.body) menuObserver.observe(doc.body, { childList: true, subtree: true });
    menuTimeout = rt.setTimeout(stopMenuWatch, 2000);
  };

  const closeFallbackMenu = (): void => {
    fallbackMenu?.remove();
    fallbackMenu = null;
  };

  const openFallbackMenu = (threadId: string, x: number, y: number): void => {
    closeFallbackMenu();
    const specs = pinMenuSpecFor(threadId);
    if (!specs.length) return;
    const menu = doc.createElement('div');
    menu.id = ID_PINNED_FALLBACK_MENU;
    menu.setAttribute('role', 'menu');
    const signature = `${threadId}|${rt.getLocale()}`;
    for (const spec of specs) {
      const item = buildMenuItem(
        {
          ...spec,
          run: () => {
            const result = spec.run();
            closeFallbackMenu();
            return result;
          },
        },
        threadId,
        signature,
      );
      menu.append(item);
    }
    menu.style.left = `${Math.min(x, Math.max(8, win.innerWidth - 220))}px`;
    menu.style.top = `${Math.min(y, Math.max(8, win.innerHeight - 120))}px`;
    doc.body.append(menu);
    fallbackMenu = menu;
  };

  const THREAD_ROW_SELECTOR = `[${ATTR_LIST_PANE}] [role="row"], [role="navigation"] [role="grid"] [role="row"]`;
  const handleMenuTrigger = (target: EventTarget | null): void => {
    if (!(target instanceof ElementCtor)) return;
    const btn = target.closest('[role="button"][aria-haspopup="menu"]');
    if (!btn) return;
    const row = btn.closest(THREAD_ROW_SELECTOR);
    if (row) noteThreadMenuOpen(row);
    else {
      stopMenuWatch();
      clearInjectedMenuItems();
    }
  };

  const installListenersAndStyles = (): void => {
    doc.addEventListener(
      'mousedown',
      (event) => {
        if (fallbackMenu && event.target instanceof NodeCtor && !fallbackMenu.contains(event.target)) closeFallbackMenu();
        if (event.button !== 0 || !(event.target instanceof ElementCtor)) return;
        handleMenuTrigger(event.target);
      },
      { capture: true, passive: true },
    );
    doc.addEventListener('click', (event) => handleMenuTrigger(event.target), { capture: true, passive: true });
    doc.addEventListener(
      'contextmenu',
      (event) => {
        if (!(event.target instanceof ElementCtor) || !deps.onChatsPage()) return;
        const fallback = event.target.closest('.fmess-pinned-fallback');
        if (fallback) {
          const id = fallback.getAttribute(ATTR_THREAD_ID);
          if (id && !fallbackMenu) {
            event.preventDefault();
            openFallbackMenu(id, event.clientX, event.clientY);
          } else {
            closeFallbackMenu();
          }
          return;
        }
        const row = event.target.closest(THREAD_ROW_SELECTOR);
        if (row) noteThreadMenuOpen(row);
        else {
          stopMenuWatch();
          clearInjectedMenuItems();
        }
      },
      true,
    );
    doc.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Escape') {
          closeFallbackMenu();
          clearInjectedMenuItems();
          return;
        }
        if (event.key === 'Enter' || event.key === ' ') handleMenuTrigger(event.target);
      },
      { capture: true, passive: true },
    );
    win.addEventListener(
      'blur',
      () => {
        closeFallbackMenu();
        clearInjectedMenuItems();
      },
      { passive: true },
    );

    const pinnedStyle = doc.createElement('style');
    pinnedStyle.id = ID_PINNED_STYLE;
    pinnedStyle.textContent = `
    .fmess-pinned-chats { container-type: inline-size; }
    .fmess-pinned-row, .fmess-pinned-fallback { position: relative; }
    .fmess-pin-badge {
      position: absolute;
      top: 7px;
      inset-inline-end: 14px;
      z-index: 2;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 18px;
      height: 18px;
      border-radius: 999px;
      pointer-events: auto;
      opacity: 0.85;
      transition: opacity 0.12s ease;
    }
    .fmess-pin-badge[${ATTR_PIN_SOURCE}="synced"] {
      color: var(--accent, #0866ff);
    }
    .fmess-pin-badge[${ATTR_PIN_SOURCE}="local"] {
      color: var(--secondary-icon, #65676b);
    }
    .fmess-pinned-row:hover .fmess-pin-badge,
    .fmess-pinned-fallback:hover .fmess-pin-badge { opacity: 1; }
    @container (max-width: 120px) {
      .fmess-pin-badge { top: 4px; inset-inline-end: 8px; }
      .fmess-pinned-fallback span { display: none; }
    }
    .fmess-pinned-fallback a {
      display: flex;
      align-items: center;
      gap: 12px;
      margin: 0 8px;
      padding: 8px;
      border-radius: 8px;
      color: var(--primary-text, #050505);
      text-decoration: none;
      font-size: 15px;
      line-height: 20px;
      font-weight: 500;
    }
    .fmess-pinned-fallback a:hover { background: var(--hover-overlay, rgba(0, 0, 0, 0.05)); }
    .fmess-pinned-fallback-avatar { flex: none; width: 56px; height: 56px; color: var(--secondary-icon, #65676b); }
    .fmess-pinned-fallback-avatar circle { fill: var(--secondary-button-background, rgba(127, 127, 127, 0.2)); }
    .fmess-pinned-fallback span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .fmess-pin-menuitem {
      display: flex;
      align-items: center;
      gap: 12px;
      margin: 0 8px;
      padding: 8px;
      border-radius: 6px;
      cursor: pointer;
      color: var(--primary-text, #050505);
      font-size: 15px;
      line-height: 20px;
      font-weight: 500;
      user-select: none;
    }
    .fmess-pin-menuitem:hover,
    .fmess-pin-menuitem:focus-visible {
      background: var(--hover-overlay, rgba(0, 0, 0, 0.05));
      outline: none;
    }
    .fmess-pin-menuitem-icon {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 20px;
      height: 20px;
      flex: none;
      color: var(--primary-icon, var(--primary-text, #050505));
    }
    #${ID_PINNED_FALLBACK_MENU} {
      position: fixed;
      z-index: 2147483000;
      min-width: 200px;
      padding: 6px 0;
      border-radius: 8px;
      background: var(--card-background, var(--surface-background, #fff));
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.2);
    }
  `;
    rt.withRoot((root) => root.append(pinnedStyle));
  };

  const resetMenuUi = (): void => {
    stopMenuWatch();
    clearInjectedMenuItems();
    closeFallbackMenu();
  };

  return {
    pinMenuSpecFor,
    noteThreadMenuOpen,
    injectIntoNativeMenu,
    clearInjectedMenuItems,
    refreshOpenMenuIfNeeded,
    resetMenuUi,
    installListenersAndStyles,
  };
}
