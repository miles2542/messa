import { findComposerTextbox, isVisible } from '../dom/queries.ts';
import type { FMessSettings } from '../globals.ts';
import type { Runtime } from '../runtime.ts';
import {
  ATTR_CHATS,
  ATTR_COMPACT,
  ATTR_HAS_ACCOUNT,
  ATTR_HIDE_SIDEBAR_TOGGLE,
  ATTR_LIST_HEADER_OUTER,
  ATTR_LIST_HEADER_PARENT,
  ATTR_LIST_PANE,
  ATTR_LIST_SEARCH,
  ATTR_RESIZING,
  ATTR_SIDEBAR_COLLAPSED,
  ATTR_SIDEBAR_MODE,
  ATTR_SIDEBAR_PEEK,
  ATTR_UI,
  ATTR_UNREAD,
  ID_ACCOUNT,
  ID_PINNED_FALLBACK_MENU,
  ID_SEARCH_BOX,
  ID_SIDEBAR_HOTZONE,
  ID_SIDEBAR_TOGGLE,
  ID_SIDEBAR_TOGGLE_FLOAT,
} from '../theme/contract.ts';

export type SidebarCollapseMode = 'hidden' | 'rail' | 'peek';

export interface SidebarDeps {
  onChatsPage: () => boolean;
  onScheduleSearchSync?: () => void;
  onBeforeCollapse?: () => void;
  getToggleShortcutLabel?: () => string;
}

export interface SidebarHandle {
  isCollapsed: () => boolean;
  isPersistedCollapsed: () => boolean;
  getMode: () => SidebarCollapseMode;
  setCollapsed: (collapsed: boolean) => void;
  syncCollapsedFromSettings: (collapsed: boolean) => void;
  toggle: () => boolean;
  setMode: (mode: FMessSettings['sidebarCollapseMode']) => void;
  setHideToggle: (hidden: boolean) => void;
  expandForSearch: () => boolean;
  collapseSearchIfExpanded: () => void;
  onRouteChange: () => void;
  syncUi: () => void;
}

const SIDEBAR_COLLAPSED_KEY = 'fmess.sidebarCollapsed';
const ATTR_SIDEBAR_ANIMATED = 'data-fmess-sidebar-animated';
const ID_ACCOUNT_MENU = 'fmess-account-menu';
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
    if (typeof settings.sidebarCollapsed === 'boolean') {
      try {
        getSessionStorage()?.setItem(SIDEBAR_COLLAPSED_KEY, settings.sidebarCollapsed ? '1' : '0');
      } catch {}
      return settings.sidebarCollapsed;
    }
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
    if (win.__fmessSettings) {
      win.__fmessSettings.sidebarCollapsed = collapsed;
    }
    rt.invoke('set_sidebar_collapsed', { collapsed }).catch(() => {});
  };

  const MutationObserverImpl: typeof MutationObserver | undefined =
    (win as unknown as { MutationObserver?: typeof MutationObserver }).MutationObserver ??
    (typeof MutationObserver === 'function' ? MutationObserver : undefined);

  let persistedCollapsed = readPersisted();
  let searchExpanded = false;
  let mode: SidebarCollapseMode = normalizeSidebarMode(settings.sidebarCollapseMode);
  let hideToggle = Boolean(settings.hideSidebarToggle);
  let peeking = false;
  let peekLeaveTimer: ReturnType<typeof rt.setTimeout> | 0 = 0;
  let searchExitAbort: AbortController | null = null;
  let headerObserver: MutationObserver | null = null;
  let observedHeader: Element | null = null;
  let headerSyncFrame = 0;

  let headerToggle: HTMLButtonElement | null = null;
  let floatToggle: HTMLButtonElement | null = null;
  let hotzone: HTMLDivElement | null = null;

  const isCollapsed = (): boolean => persistedCollapsed && !searchExpanded;

  const enableAnimation = (): void => {
    doc.documentElement?.setAttribute(ATTR_SIDEBAR_ANIMATED, '');
  };

  const clearPeekTimer = (): void => {
    if (peekLeaveTimer) {
      rt.clearTimeout(peekLeaveTimer);
      peekLeaveTimer = 0;
    }
  };

  const hasOpenMenu = (): boolean => {
    const accountMenu = doc.getElementById?.(ID_ACCOUNT_MENU);
    if (accountMenu?.getAttribute('data-open') === '1') return true;
    const pinnedMenu = doc.getElementById?.(ID_PINNED_FALLBACK_MENU);
    if (pinnedMenu && isVisible(pinnedMenu)) return true;
    for (const menu of doc.querySelectorAll('[role="menu"]')) {
      if (menu.id === ID_ACCOUNT_MENU) continue;
      if (isVisible(menu)) return true;
    }
    return false;
  };

  const syncListInert = (): void => {
    const list = doc.querySelector<HTMLElement>(`[${ATTR_LIST_PANE}]`);
    if (!list) return;
    if (doc.documentElement?.hasAttribute(ATTR_COMPACT)) {
      if (list.inert) list.inert = false;
      return;
    }
    const shouldBeInert = isCollapsed() && (mode === 'hidden' || (mode === 'peek' && !peeking));
    if (list.inert !== shouldBeInert) list.inert = shouldBeInert;
    if (shouldBeInert && doc.activeElement && list.contains?.(doc.activeElement)) {
      const target =
        findComposerTextbox(doc) ??
        (headerToggle?.isConnected && !headerToggle.hidden ? headerToggle : null) ??
        (floatToggle?.isConnected && !floatToggle.hidden ? floatToggle : null);
      target?.focus();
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
    syncListInert();
  };

  const disarmSearchExit = (): void => {
    searchExitAbort?.abort();
    searchExitAbort = null;
  };

  const updateButtonLabels = (): void => {
    const collapsed = isCollapsed();
    const chord = deps.getToggleShortcutLabel ? deps.getToggleShortcutLabel() : 'Ctrl+Shift+E';
    const suffix = chord ? ` (${chord})` : '';
    const label = collapsed
      ? rt.say(`Expand sidebar${suffix}`, `Mở danh sách chat${suffix}`)
      : rt.say(`Collapse sidebar${suffix}`, `Thu gọn danh sách chat${suffix}`);
    const expanded = collapsed ? 'false' : 'true';
    for (const btn of [headerToggle, floatToggle]) {
      if (!btn) continue;
      if (btn.getAttribute('aria-label') !== label) btn.setAttribute('aria-label', label);
      if (btn.title !== label) btn.title = label;
      if (btn.getAttribute('aria-expanded') !== expanded) btn.setAttribute('aria-expanded', expanded);
    }
  };

  const syncRootAttributes = (): void => {
    rt.withRoot((root) => {
      if (root.getAttribute(ATTR_SIDEBAR_MODE) !== mode) {
        root.setAttribute(ATTR_SIDEBAR_MODE, mode);
      }
      const collapsed = isCollapsed();
      if (collapsed) {
        if (!root.hasAttribute(ATTR_SIDEBAR_COLLAPSED)) root.setAttribute(ATTR_SIDEBAR_COLLAPSED, '');
      } else if (root.hasAttribute(ATTR_SIDEBAR_COLLAPSED)) {
        root.removeAttribute(ATTR_SIDEBAR_COLLAPSED);
      }
      if (peeking && collapsed && mode === 'peek') {
        if (!root.hasAttribute(ATTR_SIDEBAR_PEEK)) root.setAttribute(ATTR_SIDEBAR_PEEK, '');
      } else {
        peeking = false;
        if (root.hasAttribute(ATTR_SIDEBAR_PEEK)) root.removeAttribute(ATTR_SIDEBAR_PEEK);
      }
      if (hideToggle) {
        if (!root.hasAttribute(ATTR_HIDE_SIDEBAR_TOGGLE)) root.setAttribute(ATTR_HIDE_SIDEBAR_TOGGLE, '');
      } else if (root.hasAttribute(ATTR_HIDE_SIDEBAR_TOGGLE)) {
        root.removeAttribute(ATTR_HIDE_SIDEBAR_TOGGLE);
      }
    });
    syncListInert();
    updateButtonLabels();
  };

  const style = doc.createElement('style');
  style.textContent = `
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_ANIMATED}]:not([${ATTR_RESIZING}]) [${ATTR_LIST_PANE}] {
      transition: width 180ms cubic-bezier(0.23, 1, 0.32, 1),
                  flex-basis 180ms cubic-bezier(0.23, 1, 0.32, 1),
                  opacity 160ms cubic-bezier(0.23, 1, 0.32, 1);
    }

    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}]) .fmess-pane-edge[data-pane="list"] {
      display: none !important;
      pointer-events: none !important;
    }

    /* Suppress theme left-rail chrome and floating unread badges when collapsed. */
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}]) [${ATTR_LIST_PANE}],
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}]) [${ATTR_LIST_PANE}][role="navigation"] {
      padding-left: 0 !important;
      --fmess-buttons: none;
    }
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}]) [${ATTR_LIST_PANE}]::before,
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}]) [${ATTR_LIST_PANE}]::after,
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}]) [role="navigation"]::before,
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}]) [role="navigation"]::after {
      display: none !important;
    }
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}])[${ATTR_UNREAD}]::after {
      display: none !important;
    }

    /* Mode 1: Hidden (0px, stays mounted so virtualized rows/shortcuts keep working) */
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}])[${ATTR_SIDEBAR_MODE}="hidden"] [${ATTR_LIST_PANE}] {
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
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}])[${ATTR_SIDEBAR_MODE}="rail"] [${ATTR_LIST_PANE}] {
      flex: 0 0 80px !important;
      width: 80px !important;
      min-width: 80px !important;
      max-width: 80px !important;
      overflow: hidden !important;
    }

    /* Mode 3: Peek (0px in flow; fixed avatar rail slides in from left edge on hover) */
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}])[${ATTR_SIDEBAR_MODE}="peek"] [${ATTR_LIST_PANE}] {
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
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}])[${ATTR_SIDEBAR_MODE}="peek"][${ATTR_SIDEBAR_PEEK}] [${ATTR_LIST_PANE}] {
      transform: translateX(0) !important;
      opacity: 1 !important;
      pointer-events: auto !important;
    }

    /* Compact avatar-only formatting shared by rail and peek modes */
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}]):is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] h1,
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}]):is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] label[${ATTR_LIST_SEARCH}],
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}]):is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] input[type="search"],
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}]):is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] [role="search"],
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}]):is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] [role="tablist"],
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}]):is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] [${ATTR_UI}="list-tabs-wrap"],
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}]):is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] [${ATTR_UI}="list-menu"],
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}]):is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] [${ATTR_UI}="list-header"] [role="button"]:not(#${ID_ACCOUNT}),
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}]):is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] [${ATTR_UI}="list-header-wrap"] [role="button"]:not(#${ID_ACCOUNT}),
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}]):is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] a[href="/messages/new/"] {
      display: none !important;
    }
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}]):is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] #${ID_ACCOUNT} {
      display: flex !important;
      margin: 0 auto !important;
    }
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}]):is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] div[${ATTR_LIST_HEADER_OUTER}],
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}]):is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] div[${ATTR_LIST_HEADER_PARENT}] {
      position: static !important;
      top: auto !important;
      right: auto !important;
      height: auto !important;
      min-height: 0 !important;
    }
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}]):is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] [${ATTR_UI}="list-header-wrap"][${ATTR_HAS_ACCOUNT}] {
      position: static !important;
      top: auto !important;
      right: auto !important;
      width: 100% !important;
      box-sizing: border-box !important;
      display: flex !important;
      justify-content: center !important;
      padding: 0 !important;
      padding-inline: 0 !important;
      border-bottom: 0 !important;
      height: auto !important;
      min-height: 48px !important;
    }
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}]):is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] [${ATTR_UI}="list-header-wrap"][${ATTR_HAS_ACCOUNT}] > div {
      width: 100% !important;
      height: auto !important;
      min-height: 0 !important;
    }
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}]):is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] [${ATTR_UI}="list-header"] {
      position: static !important;
      top: auto !important;
      right: auto !important;
      display: flex !important;
      justify-content: center !important;
      align-items: center !important;
      width: 100% !important;
      box-sizing: border-box !important;
      height: auto !important;
      min-height: 48px !important;
      padding: 10px 0 !important;
      padding-inline: 0 !important;
      border-bottom: 0 !important;
    }
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}]):is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] [role="row"],
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}]):is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] [role="gridcell"] {
      padding-left: 0 !important;
      padding-right: 0 !important;
      padding-inline: 0 !important;
      margin-left: 0 !important;
      margin-right: 0 !important;
      margin-inline: 0 !important;
    }
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}]):is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] [role="row"] a[href*="/messages/"] {
      padding-left: 8px !important;
      padding-right: 8px !important;
      padding-inline: 8px !important;
      margin-left: 0 !important;
      margin-right: 0 !important;
      margin-inline: 0 !important;
      overflow: hidden !important;
    }
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}]):is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] [role="row"] a[href*="/messages/"] > div {
      overflow: hidden !important;
      padding-left: 0 !important;
      padding-right: 0 !important;
      padding-inline: 0 !important;
      margin-left: 0 !important;
      margin-right: 0 !important;
      margin-inline: 0 !important;
    }
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}]):is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] [role="row"] a[href*="/messages/"] > div > div {
      justify-content: center !important;
    }
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}]):is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] [role="row"] a[href*="/messages/"] > div > div > div:first-child {
      margin-left: 0 !important;
      margin-right: 0 !important;
      margin-inline: 0 !important;
    }
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}]):is([${ATTR_SIDEBAR_MODE}="rail"], [${ATTR_SIDEBAR_MODE}="peek"]) [${ATTR_LIST_PANE}] [role="row"] a[href*="/messages/"] > div > div > div:not(:first-child) {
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
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}])[${ATTR_SIDEBAR_MODE}="peek"]:not([${ATTR_SIDEBAR_PEEK}]) #${ID_SIDEBAR_HOTZONE} {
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
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}])[${ATTR_SIDEBAR_MODE}="rail"] #${ID_SIDEBAR_TOGGLE_FLOAT},
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}])[${ATTR_SIDEBAR_MODE}="peek"][${ATTR_SIDEBAR_PEEK}] #${ID_SIDEBAR_TOGGLE_FLOAT} {
      left: 92px;
    }
    #${ID_SIDEBAR_TOGGLE}[hidden],
    #${ID_SIDEBAR_TOGGLE_FLOAT}[hidden] {
      display: none !important;
    }

    /* Unread indicator dot on toggle button while collapsed */
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}])[${ATTR_UNREAD}] #${ID_SIDEBAR_TOGGLE}::after,
    html[${ATTR_CHATS}][${ATTR_SIDEBAR_COLLAPSED}]:not([${ATTR_COMPACT}])[${ATTR_UNREAD}] #${ID_SIDEBAR_TOGGLE_FLOAT}::after {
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
    if (floatToggle.hidden !== !show) floatToggle.hidden = !show;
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

  const watchHeader = (header: Element | null): void => {
    if (header === observedHeader) return;
    headerObserver?.disconnect();
    observedHeader = header;
    if (!header || !MutationObserverImpl) return;
    if (!headerObserver) {
      headerObserver = new MutationObserverImpl(() => {
        if (headerToggle?.isConnected) return;
        if (headerSyncFrame) return;
        headerSyncFrame = rt.requestAnimationFrame(() => {
          headerSyncFrame = 0;
          syncUi();
        });
      });
    }
    headerObserver.observe(header, { childList: true, subtree: true });
  };

  const syncUi = (): void => {
    if (win.opener || !deps.onChatsPage()) {
      watchHeader(null);
      if (floatToggle) floatToggle.hidden = true;
      return;
    }
    if (doc.documentElement?.hasAttribute(ATTR_COMPACT)) {
      if (headerToggle) headerToggle.hidden = true;
      ensureFloatToggle(false);
      syncListInert();
      return;
    }
    ensureHotzone();
    const header = doc.querySelector(`[${ATTR_UI}="chat-header"]`);
    watchHeader(header);
    const mount = findHeaderMount();
    let headerMounted = false;
    if (mount) {
      if (!headerToggle) {
        headerToggle = (doc.getElementById(ID_SIDEBAR_TOGGLE) as HTMLButtonElement | null) ?? createToggleButton(ID_SIDEBAR_TOGGLE);
      }
      if (headerToggle.parentElement !== mount) {
        mount.prepend(headerToggle);
      }
      if (headerToggle.hidden !== hideToggle) headerToggle.hidden = hideToggle;
      headerMounted = headerToggle.isConnected;
    } else if (headerToggle && headerToggle.hidden !== hideToggle) {
      headerToggle.hidden = hideToggle;
    }
    const headerWrap = doc.querySelector(`[${ATTR_LIST_PANE}] [${ATTR_UI}="list-header-wrap"]`);
    if (headerWrap) {
      const hasAccount = Boolean(headerWrap.querySelector(`#${ID_ACCOUNT}`));
      if (headerWrap.hasAttribute(ATTR_HAS_ACCOUNT) !== hasAccount) {
        if (hasAccount) headerWrap.setAttribute(ATTR_HAS_ACCOUNT, '');
        else headerWrap.removeAttribute(ATTR_HAS_ACCOUNT);
      }
    }
    ensureFloatToggle(!hideToggle && isCollapsed() && !headerMounted);
    syncListInert();
    updateButtonLabels();
  };

  const collapseFromSearch = (): void => {
    if (!searchExpanded) return;
    enableAnimation();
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
    enableAnimation();
    if (next) deps.onBeforeCollapse?.();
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

  const syncCollapsedFromSettings = (next: boolean): void => {
    if (next === persistedCollapsed) return;
    if (next) deps.onBeforeCollapse?.();
    searchExpanded = false;
    disarmSearchExit();
    clearPeekTimer();
    peeking = false;
    persistedCollapsed = next;
    try {
      getSessionStorage()?.setItem(SIDEBAR_COLLAPSED_KEY, next ? '1' : '0');
    } catch {}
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

  const setHideToggle = (hidden: boolean): void => {
    const next = Boolean(hidden);
    if (next === hideToggle) return;
    hideToggle = next;
    syncRootAttributes();
    syncUi();
  };

  const collapseSearchIfExpanded = (): void => {
    collapseFromSearch();
  };

  const expandForSearch = (): boolean => {
    if (!isCollapsed()) return false;
    enableAnimation();
    clearPeekTimer();
    peeking = false;
    searchExpanded = true;
    const list = doc.querySelector<HTMLElement>(`[${ATTR_LIST_PANE}]`);
    if (list) list.inert = false;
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
      if (!inList && !peeking && !peekLeaveTimer) return;
      const inMenu = Boolean(
        target?.closest(`[role="menu"]:not(#${ID_ACCOUNT_MENU}), #${ID_ACCOUNT_MENU}[data-open="1"], #${ID_PINNED_FALLBACK_MENU}`),
      );
      if (inList || inMenu || hasOpenMenu()) {
        clearPeekTimer();
        if (inList && !peeking && event.clientX <= 10) setPeeking(true);
      } else if (peeking && !peekLeaveTimer) {
        peekLeaveTimer = rt.setTimeout(() => {
          peekLeaveTimer = 0;
          if (!hasOpenMenu()) setPeeking(false);
        }, PEEK_LEAVE_DELAY_MS);
      }
    },
    { passive: true },
  );

  doc.documentElement?.addEventListener(
    'mouseleave',
    () => {
      if (!peeking || hasOpenMenu()) return;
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
        event.preventDefault?.();
        event.stopPropagation?.();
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
    syncCollapsedFromSettings,
    toggle,
    setMode,
    setHideToggle,
    expandForSearch,
    collapseSearchIfExpanded,
    onRouteChange,
    syncUi,
  };
}
