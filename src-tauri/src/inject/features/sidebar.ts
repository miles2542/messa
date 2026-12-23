import type { FMessSettings } from '../globals.ts';
import type { Runtime } from '../runtime.ts';
import {
  ATTR_CHATS,
  ATTR_LIST_PANE,
  ATTR_RESIZING,
  ATTR_SIDEBAR_COLLAPSED,
  ATTR_SIDEBAR_MODE,
  ATTR_SIDEBAR_PEEK,
  ATTR_UI,
  ATTR_UNREAD,
  ID_SEARCH_BOX,
  ID_SIDEBAR_HOTZONE,
  ID_SIDEBAR_TOGGLE,
  ID_SIDEBAR_TOGGLE_FLOAT,
} from '../theme/contract.ts';

export type SidebarCollapseMode = 'hidden' | 'rail' | 'peek';

export interface SidebarDeps {
  onChatsPage: () => boolean;
  onScheduleSearchSync?: () => void;
}

export interface SidebarHandle {
  isCollapsed: () => boolean;
  isPersistedCollapsed: () => boolean;
  getMode: () => SidebarCollapseMode;
  setCollapsed: (collapsed: boolean) => void;
  toggle: () => boolean;
  setMode: (mode: FMessSettings['sidebarCollapseMode']) => void;
  expandForSearch: () => boolean;
  onRouteChange: () => void;
  syncUi: () => void;
}

const SIDEBAR_COLLAPSED_KEY = 'fmess.sidebarCollapsed';
const PEEK_LEAVE_DELAY_MS = 180;

const SIDEBAR_ICON_SVG =
  '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="3" y="4" width="18" height="16" rx="3"/>' +
  '<line x1="9" y1="4" x2="9" y2="20"/>' +
  '</svg>';

export function normalizeSidebarMode(value: unknown): SidebarCollapseMode {
  if (value === 'rail' || value === 'peek') return value;
  return 'hidden';
}

export function installSidebar(rt: Runtime, settings: FMessSettings, deps: SidebarDeps): SidebarHandle {
  const { win, doc } = rt;

  const getSessionStorage = (): Storage | undefined => {
    try {
      return (
        (win as unknown as { sessionStorage?: Storage }).sessionStorage ??
        (typeof sessionStorage !== 'undefined' ? sessionStorage : undefined)
      );
    } catch {
      return undefined;
    }
  };

  const getLocalStorage = (): Storage | undefined => {
    try {
      return (
        (win as unknown as { localStorage?: Storage }).localStorage ??
        (typeof localStorage !== 'undefined' ? localStorage : undefined)
      );
    } catch {
      return undefined;
    }
  };

  const readPersisted = (): boolean => {
    try {
      const sessionVal = getSessionStorage()?.getItem(SIDEBAR_COLLAPSED_KEY);
      if (sessionVal === '1') return true;
      if (sessionVal === '0') return false;
    } catch {}
    try {
      if (getLocalStorage()?.getItem(SIDEBAR_COLLAPSED_KEY) === '1') {
        try {
          getSessionStorage()?.setItem(SIDEBAR_COLLAPSED_KEY, '1');
        } catch {}
        return true;
      }
    } catch {}
    return false;
  };

  const writePersisted = (collapsed: boolean): void => {
    const value = collapsed ? '1' : '0';
    try {
      getSessionStorage()?.setItem(SIDEBAR_COLLAPSED_KEY, value);
    } catch {}
    try {
      getLocalStorage()?.setItem(SIDEBAR_COLLAPSED_KEY, value);
    } catch {}
  };

  let persistedCollapsed = readPersisted();
  let searchExpanded = false;
  let mode: SidebarCollapseMode = normalizeSidebarMode(settings.sidebarCollapseMode);
  let peeking = false;
  let peekLeaveTimer: ReturnType<typeof rt.setTimeout> | 0 = 0;
  let searchExitAbort: AbortController | null = null;

  let headerToggle: HTMLButtonElement | null = null;
  let floatToggle: HTMLButtonElement | null = null;
  let hotzone: HTMLDivElement | null = null;

  const isCollapsed = (): boolean => persistedCollapsed && !searchExpanded;

  const clearPeekTimer = (): void => {
    if (peekLeaveTimer) {
      rt.clearTimeout(peekLeaveTimer);
      peekLeaveTimer = 0;
    }
  };

  const setPeeking = (next: boolean): void => {
    const effective = next && isCollapsed() && mode === 'peek';
    if (peeking === effective) return;
    peeking = effective;
    const root = doc.documentElement;
    if (!root) return;
    if (peeking) root.setAttribute(ATTR_SIDEBAR_PEEK, '');
    else root.removeAttribute(ATTR_SIDEBAR_PEEK);
  };

  const disarmSearchExit = (): void => {
    searchExitAbort?.abort();
    searchExitAbort = null;
  };

  const updateButtonLabels = (): void => {
    const collapsed = isCollapsed();
    const label = collapsed
      ? rt.say('Expand sidebar (Ctrl+B)', 'Mở danh sách chat (Ctrl+B)')
      : rt.say('Collapse sidebar (Ctrl+B)', 'Thu gọn danh sách chat (Ctrl+B)');
    for (const btn of [headerToggle, floatToggle]) {
      if (!btn) continue;
      btn.setAttribute('aria-label', label);
      btn.title = label;
      btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    }
  };

  const syncRootAttributes = (): void => {
    rt.withRoot((root) => {
      root.setAttribute(ATTR_SIDEBAR_MODE, mode);
      if (isCollapsed()) {
        root.setAttribute(ATTR_SIDEBAR_COLLAPSED, '');
      } else {
        root.removeAttribute(ATTR_SIDEBAR_COLLAPSED);
      }
      if (peeking && isCollapsed() && mode === 'peek') {
        root.setAttribute(ATTR_SIDEBAR_PEEK, '');
      } else {
        peeking = false;
        root.removeAttribute(ATTR_SIDEBAR_PEEK);
      }
    });
    updateButtonLabels();
  };

  const style = doc.createElement('style');
  style.textContent = `
    html[${ATTR_CHATS}]:not([${ATTR_RESIZING}]) [${ATTR_LIST_PANE}] {
      transition: width 180ms cubic-bezier(0.23, 1, 0.32, 1),
                  flex-basis 180ms cubic-bezier(0.23, 1, 0.32, 1),
                  opacity 160ms cubic-bezier(0.23, 1, 0.32, 1);
    }

    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}] .fmess-pane-edge[data-pane="list"] {
      display: none !important;
      pointer-events: none !important;
    }

    /* Suppress theme left-rail chrome and floating unread badges when collapsed. */
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}] [${ATTR_LIST_PANE}],
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}] [${ATTR_LIST_PANE}][role="navigation"] {
      padding-left: 0 !important;
      --fmess-buttons: none;
    }
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}] [${ATTR_LIST_PANE}]::before,
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}] [${ATTR_LIST_PANE}]::after,
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}] [role="navigation"]::before,
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}] [role="navigation"]::after {
      display: none !important;
    }
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}][${ATTR_UNREAD}]::after {
      display: none !important;
    }

    /* Mode 1: Hidden (0px, stays mounted so virtualized rows/shortcuts keep working) */
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}][${ATTR_SIDEBAR_MODE}="hidden"] [${ATTR_LIST_PANE}] {
      flex: 0 0 0px !important;
      width: 0px !important;
      min-width: 0px !important;
      max-width: 0px !important;
      overflow: hidden !important;
      border-left: 0 !important;
      border-right: 0 !important;
      margin: 0 !important;
      padding: 0 !important;
      opacity: 0 !important;
      pointer-events: none !important;
    }

    /* Mode 2: Slim avatar rail (80px) */
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}][${ATTR_SIDEBAR_MODE}="rail"] [${ATTR_LIST_PANE}] {
      flex: 0 0 80px !important;
      width: 80px !important;
      min-width: 80px !important;
      max-width: 80px !important;
      overflow: hidden !important;
    }

    /* Mode 3: Peek (0px in flow; fixed avatar rail slides in from left edge on hover) */
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}][${ATTR_SIDEBAR_MODE}="peek"] [${ATTR_LIST_PANE}] {
      position: fixed !important;
      top: var(--tm-band, 0px) !important;
      bottom: 0 !important;
      left: 0 !important;
      flex: 0 0 80px !important;
      width: 80px !important;
      min-width: 80px !important;
      max-width: 80px !important;
      overflow: hidden !important;
      z-index: 2147482000 !important;
      transform: translateX(-100%) !important;
      opacity: 0 !important;
      pointer-events: none !important;
      box-shadow: 4px 0 20px rgba(0, 0, 0, 0.16) !important;
      transition: transform 180ms cubic-bezier(0.23, 1, 0.32, 1),
                  opacity 160ms cubic-bezier(0.23, 1, 0.32, 1) !important;
    }
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}][${ATTR_SIDEBAR_MODE}="peek"][${ATTR_SIDEBAR_PEEK}] [${ATTR_LIST_PANE}] {
      transform: translateX(0) !important;
      opacity: 1 !important;
      pointer-events: auto !important;
    }

    /* Compact avatar-only formatting shared by rail and peek modes */
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] h1,
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] label:has(input[type="search"]),
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] input[type="search"],
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] [role="search"],
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] [role="tablist"],
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] div:has(> div > div > [role="tablist"]),
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] [${ATTR_UI}="list-menu"],
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] div:has(> div > div > #fmess-account) [role="button"]:not(#fmess-account),
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] a[href="/messages/new/"] {
      display: none !important;
    }
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] div:has(> div > div > #fmess-account) {
      justify-content: center !important;
      padding-left: 0 !important;
      padding-right: 0 !important;
      padding-inline: 0 !important;
      border-bottom: 0 !important;
      height: auto !important;
    }
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] div:has(> #fmess-account) {
      justify-content: center !important;
      padding-left: 0 !important;
      padding-right: 0 !important;
      padding-inline: 0 !important;
    }
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] [role="row"],
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] [role="gridcell"] {
      padding-left: 0 !important;
      padding-right: 0 !important;
      padding-inline: 0 !important;
      margin-left: 0 !important;
      margin-right: 0 !important;
      margin-inline: 0 !important;
    }
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] [role="row"] a[href*="/messages/"] {
      padding-left: 8px !important;
      padding-right: 8px !important;
      padding-inline: 8px !important;
      margin-left: 0 !important;
      margin-right: 0 !important;
      margin-inline: 0 !important;
      overflow: hidden !important;
    }
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] [role="row"] a[href*="/messages/"] > div {
      overflow: hidden !important;
      padding-left: 0 !important;
      padding-right: 0 !important;
      padding-inline: 0 !important;
      margin-left: 0 !important;
      margin-right: 0 !important;
      margin-inline: 0 !important;
    }
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] [role="row"] a[href*="/messages/"] > div > div {
      justify-content: center !important;
    }
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] [role="row"] a[href*="/messages/"] > div > div > div:first-child {
      margin-left: 0 !important;
      margin-right: 0 !important;
      margin-inline: 0 !important;
    }
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] [role="row"] a[href*="/messages/"] > div > div > div:not(:first-child) {
      display: none !important;
    }

    /* Left-edge hotzone for hover-to-peek mode */
    #${ID_SIDEBAR_HOTZONE} {
      position: fixed;
      top: var(--tm-band, 0px);
      bottom: 0;
      left: 0;
      width: 10px;
      z-index: 2147481999;
      display: none;
      background: transparent;
    }
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}][${ATTR_SIDEBAR_MODE}="peek"]:not([${ATTR_SIDEBAR_PEEK}]) #${ID_SIDEBAR_HOTZONE} {
      display: block;
    }

    /* Subtle sidebar toggle button inside chat header + floating fallback */
    #${ID_SIDEBAR_TOGGLE},
    #${ID_SIDEBAR_TOGGLE_FLOAT} {
      position: relative;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 32px;
      height: 32px;
      padding: 0;
      border: none;
      border-radius: 8px;
      background: transparent;
      color: var(--primary-icon, var(--primary-text, currentColor));
      cursor: pointer;
      flex: none;
      opacity: 0.78;
      transition: background-color 120ms ease, opacity 120ms ease, transform 100ms ease;
    }
    #${ID_SIDEBAR_TOGGLE} {
      margin-right: 6px;
    }
    #${ID_SIDEBAR_TOGGLE}:hover,
    #${ID_SIDEBAR_TOGGLE_FLOAT}:hover {
      opacity: 1;
      background: var(--hover-overlay, rgba(128, 128, 128, 0.14));
    }
    #${ID_SIDEBAR_TOGGLE}:active,
    #${ID_SIDEBAR_TOGGLE_FLOAT}:active {
      transform: scale(0.94);
    }
    #${ID_SIDEBAR_TOGGLE}:focus-visible,
    #${ID_SIDEBAR_TOGGLE_FLOAT}:focus-visible {
      outline: 2px solid var(--accent, #4f46e5);
      outline-offset: 1px;
      opacity: 1;
    }
    #${ID_SIDEBAR_TOGGLE_FLOAT} {
      position: fixed;
      top: calc(var(--tm-band, 0px) + 12px);
      left: 12px;
      z-index: 2147481998;
      background: var(--surface-background, var(--web-wash, rgba(255, 255, 255, 0.9)));
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.14);
    }
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}][${ATTR_SIDEBAR_MODE}="rail"] #${ID_SIDEBAR_TOGGLE_FLOAT} {
      left: 92px;
    }
    #${ID_SIDEBAR_TOGGLE_FLOAT}[hidden] {
      display: none !important;
    }

    /* Unread indicator dot on toggle button while collapsed */
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}][${ATTR_UNREAD}] #${ID_SIDEBAR_TOGGLE}::after,
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}][${ATTR_UNREAD}] #${ID_SIDEBAR_TOGGLE_FLOAT}::after {
      content: '';
      position: absolute;
      top: 5px;
      right: 5px;
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--primary-button-background, #0866ff);
      box-shadow: 0 0 0 1.5px var(--surface-background, var(--web-wash, #ffffff));
      pointer-events: none;
    }

    /* Respect reduced-motion preference */
    html[data-fmess-motion="off"] [${ATTR_LIST_PANE}],
    html[data-fmess-motion="off"] #${ID_SIDEBAR_TOGGLE},
    html[data-fmess-motion="off"] #${ID_SIDEBAR_TOGGLE_FLOAT} {
      transition: none !important;
    }
    @media (prefers-reduced-motion: reduce) {
      html:not([data-fmess-motion="on"]) [${ATTR_LIST_PANE}],
      html:not([data-fmess-motion="on"]) #${ID_SIDEBAR_TOGGLE},
      html:not([data-fmess-motion="on"]) #${ID_SIDEBAR_TOGGLE_FLOAT} {
        transition: none !important;
      }
    }
  `;
  rt.withRoot((root) => root.append(style));

  const createToggleButton = (id: string): HTMLButtonElement => {
    const btn = doc.createElement('button');
    btn.id = id;
    btn.type = 'button';
    btn.innerHTML = SIDEBAR_ICON_SVG;
    btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      toggle();
    });
    return btn;
  };

  const ensureHotzone = (): void => {
    if (!doc.body) return;
    if (!hotzone || !hotzone.isConnected) {
      hotzone = doc.getElementById(ID_SIDEBAR_HOTZONE) as HTMLDivElement | null;
      if (!hotzone) {
        hotzone = doc.createElement('div');
        hotzone.id = ID_SIDEBAR_HOTZONE;
        hotzone.setAttribute('aria-hidden', 'true');
        hotzone.addEventListener('pointerenter', () => {
          clearPeekTimer();
          setPeeking(true);
        });
        doc.body.append(hotzone);
      }
    }
  };

  const ensureFloatToggle = (show: boolean): void => {
    if (!doc.body) return;
    if (!floatToggle || !floatToggle.isConnected) {
      floatToggle = doc.getElementById(ID_SIDEBAR_TOGGLE_FLOAT) as HTMLButtonElement | null;
      if (!floatToggle) {
        floatToggle = createToggleButton(ID_SIDEBAR_TOGGLE_FLOAT);
        doc.body.append(floatToggle);
      }
    }
    floatToggle.hidden = !show;
  };

  const findHeaderMount = (): Element | null => {
    const header = doc.querySelector(`[${ATTR_UI}="chat-header"]`);
    if (!header) return null;
    // Prefer the inner flex row containing the chat title/avatar link so the toggle sits flush beside it.
    const link = header.querySelector('a[role="link"], h2, h3, h1');
    let row: Element | null = link?.parentElement ?? null;
    while (row && row.parentElement && row.parentElement !== header) {
      const parent: Element = row.parentElement;
      if (parent.children.length > 1) {
        row = parent;
        break;
      }
      row = parent;
    }
    return row ?? header;
  };

  const syncUi = (): void => {
    if (win.opener || !deps.onChatsPage()) {
      if (floatToggle) floatToggle.hidden = true;
      return;
    }
    ensureHotzone();
    const mount = findHeaderMount();
    let headerMounted = false;
    if (mount) {
      if (!headerToggle) {
        headerToggle = (doc.getElementById(ID_SIDEBAR_TOGGLE) as HTMLButtonElement | null) ?? createToggleButton(ID_SIDEBAR_TOGGLE);
      }
      if (headerToggle.parentElement !== mount) {
        mount.prepend(headerToggle);
      }
      headerMounted = headerToggle.isConnected;
    }
    ensureFloatToggle(isCollapsed() && !headerMounted);
    updateButtonLabels();
  };

  const collapseFromSearch = (): void => {
    if (!searchExpanded) return;
    searchExpanded = false;
    disarmSearchExit();
    syncRootAttributes();
    syncUi();
    deps.onScheduleSearchSync?.();
  };

  const isInsideSearchSurface = (target: EventTarget | null): boolean => {
    if (!(target instanceof Element)) return false;
    return Boolean(
      target.closest(`[${ATTR_LIST_PANE}]`) ||
        target.closest(`[${ATTR_UI}="search-card"]`) ||
        target.closest(`[${ATTR_UI}="search-scroller"]`) ||
        target.closest(`#${ID_SEARCH_BOX}`),
    );
  };

  const armSearchExit = (): void => {
    disarmSearchExit();
    const controller = new AbortController();
    searchExitAbort = controller;
    const { signal } = controller;

    const checkFocusLeftSearch = (): void => {
      rt.requestAnimationFrame(() => {
        if (!searchExpanded) return;
        const active = doc.activeElement;
        if (isInsideSearchSurface(active)) return;
        const searchCard = doc.querySelector(`[${ATTR_UI}="search-card"]`);
        if (searchCard) {
          const rect = searchCard.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) return;
        }
        collapseFromSearch();
      });
    };

    win.addEventListener(
      'keydown',
      (event) => {
        if (!searchExpanded || event.key !== 'Escape') return;
        rt.requestAnimationFrame(() => {
          if (!searchExpanded) return;
          collapseFromSearch();
        });
      },
      { capture: true, signal },
    );

    doc.addEventListener(
      'focusout',
      (event) => {
        if (!searchExpanded) return;
        if (isInsideSearchSurface(event.relatedTarget)) return;
        checkFocusLeftSearch();
      },
      { capture: true, signal },
    );

    doc.addEventListener(
      'click',
      (event) => {
        if (!searchExpanded) return;
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        const link = target.closest('a[href*="/messages/"]');
        if (link && (link.closest(`[${ATTR_LIST_PANE}]`) || link.closest(`[${ATTR_UI}="search-card"]`))) {
          rt.requestAnimationFrame(() => collapseFromSearch());
          return;
        }
        if (!isInsideSearchSurface(target)) {
          checkFocusLeftSearch();
        }
      },
      { capture: true, signal },
    );
  };

  const setCollapsed = (next: boolean): void => {
    searchExpanded = false;
    disarmSearchExit();
    clearPeekTimer();
    peeking = false;
    persistedCollapsed = next;
    writePersisted(next);
    syncRootAttributes();
    syncUi();
    deps.onScheduleSearchSync?.();
  };

  const toggle = (): boolean => {
    if (searchExpanded) {
      // Currently temporarily expanded for search -> collapse back to persisted state.
      collapseFromSearch();
      return isCollapsed();
    }
    setCollapsed(!persistedCollapsed);
    return isCollapsed();
  };

  const setMode = (nextMode: FMessSettings['sidebarCollapseMode']): void => {
    const normalized = normalizeSidebarMode(nextMode);
    if (normalized === mode) return;
    mode = normalized;
    clearPeekTimer();
    peeking = false;
    syncRootAttributes();
    syncUi();
    deps.onScheduleSearchSync?.();
  };

  const expandForSearch = (): boolean => {
    if (!isCollapsed()) return false;
    clearPeekTimer();
    peeking = false;
    searchExpanded = true;
    syncRootAttributes();
    syncUi();
    deps.onScheduleSearchSync?.();
    armSearchExit();
    return true;
  };

  const onRouteChange = (): void => {
    if (searchExpanded) collapseFromSearch();
    if (peeking) setPeeking(false);
  };

  // Hover-to-peek pointer tracking on the list pane & window.
  doc.addEventListener(
    'pointermove',
    (event) => {
      if (!isCollapsed() || mode !== 'peek') return;
      const target = event.target instanceof Element ? event.target : null;
      const inList = Boolean(target?.closest(`[${ATTR_LIST_PANE}]`) || target?.closest(`#${ID_SIDEBAR_HOTZONE}`));
      if (inList) {
        clearPeekTimer();
        if (!peeking && event.clientX <= 10) setPeeking(true);
      } else if (peeking && !peekLeaveTimer) {
        peekLeaveTimer = rt.setTimeout(() => {
          peekLeaveTimer = 0;
          setPeeking(false);
        }, PEEK_LEAVE_DELAY_MS);
      }
    },
    { passive: true },
  );

  doc.documentElement?.addEventListener(
    'mouseleave',
    () => {
      if (!peeking) return;
      clearPeekTimer();
      setPeeking(false);
    },
    { passive: true },
  );

  win.addEventListener('blur', () => {
    if (!peeking) return;
    clearPeekTimer();
    setPeeking(false);
  });

  win.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Escape' && peeking) {
        clearPeekTimer();
        setPeeking(false);
      }
    },
    { capture: true },
  );

  syncRootAttributes();

  return {
    isCollapsed,
    isPersistedCollapsed: () => persistedCollapsed,
    getMode: () => mode,
    setCollapsed,
    toggle,
    setMode,
    expandForSearch,
    onRouteChange,
    syncUi,
  };
}
