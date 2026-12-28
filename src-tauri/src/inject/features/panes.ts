import type { SurfaceSnapshot } from '../dom/surfaces.ts';
import type { FMessSettings } from '../globals.ts';
import type { Runtime } from '../runtime.ts';
import {
  ATTR_CHAT_ROW,
  ATTR_CHATS,
  ATTR_COMPACT,
  ATTR_COMPACT_DETAILS,
  ATTR_DETAILS_OPEN,
  ATTR_LIST_PANE,
  ATTR_MEDIA,
  ATTR_RESIZING,
  ATTR_SIDEBAR_COLLAPSED,
  ATTR_UI,
} from '../theme/contract.ts';

export const COMPACT_BREAKPOINT = 780;
const MIN_CHAT_WIDTH = 360;
const OPENING_MS = 10_000;

const BACK_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.42-1.41L7.83 13H20v-2Z"/></svg>';

export interface PanesDeps {
  onChatsPage: () => boolean;
  onCompactChange?: () => void;
}

export interface PanesHandle {
  attachEdges: (snapshot: SurfaceSnapshot) => void;
  setWidths: (widths: FMessSettings['paneWidths']) => void;
  cancelDrag: (pane?: 'list' | 'details') => void;
  syncCompact: (snapshot?: SurfaceSnapshot) => void;
  showCompactList: () => boolean;
  openCompactChat: () => void;
  handleCompactEscape: () => boolean;
}

export function installPanes(rt: Runtime, settings: FMessSettings, deps: PanesDeps): PanesHandle {
  const { doc, win, loc } = rt;
  const paneWidths: Record<string, number | null | undefined> = { ...settings.paneWidths };
  const paneSelectors: Record<string, string> = {
    list: `html[${ATTR_CHATS}]:not([${ATTR_COMPACT}]):not([${ATTR_SIDEBAR_COLLAPSED}]) [${ATTR_LIST_PANE}]`,
    details: `html[${ATTR_CHATS}]:not([${ATTR_COMPACT}]) [${ATTR_CHAT_ROW}] > :nth-child(2)`,
  };
  const paneCap = (pane: string): string =>
    pane === 'list' && doc.documentElement?.hasAttribute(ATTR_DETAILS_OPEN)
      ? `calc(100% - ${MIN_CHAT_WIDTH + 300}px)`
      : `calc(100% - ${MIN_CHAT_WIDTH}px)`;

  const edgeStyle = doc.createElement('style');
  edgeStyle.textContent = `
    :where([${ATTR_LIST_PANE}], [${ATTR_CHAT_ROW}] > :nth-child(2)) { position: relative; }
    .fmess-pane-edge { position: absolute; top: 0; bottom: 0; width: 9px; z-index: 5; cursor: col-resize; touch-action: none; }
    /* Half over the chat: the list's own scroll bar is at its edge. */
    .fmess-pane-edge[data-pane="list"] { right: -6px; }
    /* Inside the details: the chat's scroll bar is at their edge. */
    .fmess-pane-edge[data-pane="details"] { left: 0; }
    .fmess-pane-edge::after {
      content: ''; position: absolute; top: 0; bottom: 0; width: 2px;
      background: var(--primary-button-background, #0866ff);
      opacity: 0; transition: opacity 0.15s;
    }
    .fmess-pane-edge[data-pane="list"]::after { left: 5px; }
    .fmess-pane-edge[data-pane="details"]::after { left: 0; }
    .fmess-pane-edge:hover::after { opacity: 0.6; transition-delay: 0.15s; }
    .fmess-pane-edge.dragging::after { opacity: 0.6; transition-delay: 0s; }
    html[${ATTR_RESIZING}] { cursor: col-resize !important; -webkit-user-select: none !important; user-select: none !important; }
    html[${ATTR_RESIZING}] :is([role="main"], [${ATTR_LIST_PANE}]) { pointer-events: none !important; }

    /* Compact single-pane mode for narrow windows (<= 780px). */
    html[${ATTR_CHATS}][${ATTR_COMPACT}] .fmess-pane-edge { display: none !important; }
    html[${ATTR_CHATS}][${ATTR_COMPACT}] [${ATTR_LIST_PANE}],
    html[${ATTR_CHATS}][${ATTR_COMPACT}] [role="main"],
    html[${ATTR_CHATS}][${ATTR_COMPACT}] [${ATTR_CHAT_ROW}] {
      min-width: 0 !important;
      max-width: 100% !important;
      box-sizing: border-box !important;
    }
    html[${ATTR_CHATS}][${ATTR_COMPACT}="chat"] [${ATTR_LIST_PANE}] { display: none !important; }
    html[${ATTR_CHATS}][${ATTR_COMPACT}="chat"] [role="main"] {
      display: flex !important;
      flex: 1 1 100% !important;
      width: 100% !important;
      max-width: 100% !important;
      min-width: 0 !important;
      box-shadow: none !important;
      overflow-x: hidden !important;
    }
    html[${ATTR_CHATS}][${ATTR_COMPACT}="chat"] [${ATTR_CHAT_ROW}] > :first-child {
      flex: 1 1 100% !important;
      width: 100% !important;
      max-width: 100% !important;
      min-width: 0 !important;
    }
    html[${ATTR_CHATS}][${ATTR_COMPACT}="list"] [role="main"] { display: none !important; }
    html[${ATTR_CHATS}][${ATTR_COMPACT}="list"] [${ATTR_LIST_PANE}] {
      display: flex !important;
      flex: 1 1 100% !important;
      width: 100% !important;
      max-width: 100% !important;
      min-width: 0 !important;
      transform: none !important;
      translate: none !important;
      margin-left: 0 !important;
      left: 0 !important;
      position: relative !important;
      visibility: visible !important;
      opacity: 1 !important;
    }
    html[${ATTR_CHATS}][${ATTR_COMPACT}="list"] [${ATTR_LIST_PANE}] > div {
      transform: none !important;
      translate: none !important;
      width: 100% !important;
      max-width: 100% !important;
      min-width: 0 !important;
    }
    html[${ATTR_CHATS}][${ATTR_COMPACT}="chat"][${ATTR_COMPACT_DETAILS}] [${ATTR_CHAT_ROW}] > :first-child {
      display: none !important;
    }
    html[${ATTR_CHATS}][${ATTR_COMPACT}="chat"][${ATTR_COMPACT_DETAILS}] [${ATTR_CHAT_ROW}] > :nth-child(2) {
      display: flex !important;
      flex: 1 1 100% !important;
      width: 100% !important;
      max-width: 100% !important;
      min-width: 0 !important;
      position: relative !important;
    }
    html[${ATTR_CHATS}][${ATTR_COMPACT}]:not([${ATTR_MEDIA}]) :is([role="dialog"], [role="menu"], [role="listbox"]) {
      max-width: calc(100vw - 16px) !important;
      box-sizing: border-box !important;
    }
    .fmess-compact-back,
    .fmess-compact-details-back {
      display: none;
      align-items: center;
      justify-content: center;
      width: 36px;
      height: 36px;
      padding: 0;
      border: 0;
      border-radius: 50%;
      background: transparent;
      color: var(--mwp-header-button-color, var(--primary-icon, inherit));
      cursor: pointer;
      flex: 0 0 36px;
    }
    .fmess-compact-back:hover,
    .fmess-compact-details-back:hover {
      background: var(--hover-overlay, rgba(128, 128, 128, 0.15));
    }
    .fmess-compact-back svg,
    .fmess-compact-details-back svg {
      width: 22px;
      height: 22px;
    }
    html[${ATTR_CHATS}][${ATTR_COMPACT}="chat"] .fmess-compact-back {
      display: inline-flex;
      margin-right: 4px;
    }
    html[${ATTR_CHATS}][${ATTR_COMPACT}="chat"] .fmess-compact-back[hidden] {
      display: none !important;
    }
    html[${ATTR_CHATS}][${ATTR_COMPACT}="chat"][${ATTR_COMPACT_DETAILS}] .fmess-compact-details-back {
      display: inline-flex;
      position: absolute;
      top: 14px;
      left: 12px;
      z-index: 6;
    }
  `;
  rt.withRoot((root) => root.append(edgeStyle));

  const widthStyle = doc.createElement('style');
  const paneWidthRule = (pane: string, width: number): string => {
    const base = `${paneSelectors[pane]} { flex: 0 0 ${width}px !important; width: ${width}px !important; max-width: calc(100% - ${MIN_CHAT_WIDTH}px) !important; }`;
    if (pane !== 'list') return base;
    return `${base}\nhtml[${ATTR_CHATS}][${ATTR_DETAILS_OPEN}]:not([${ATTR_SIDEBAR_COLLAPSED}]):not([${ATTR_COMPACT}]) [${ATTR_LIST_PANE}] { max-width: calc(100% - ${MIN_CHAT_WIDTH + 300}px) !important; }`;
  };
  const showPaneWidths = (): void => {
    widthStyle.textContent = Object.entries(paneWidths)
      .filter(([pane, width]) => Boolean(paneSelectors[pane]) && Number(width) > 0)
      .map(([pane, width]) => paneWidthRule(pane, Number(width)))
      .join('\n');
  };
  showPaneWidths();
  rt.withRoot((root) => root.append(widthStyle));

  const savePaneWidths = (): void => {
    showPaneWidths();
    rt.invoke('set_pane_widths', { widths: paneWidths }).catch(() => {});
  };

  let compactView: 'list' | 'chat' | null = null;
  let compactOpened = -Infinity;
  let compactThread: string | null = null;

  const backLabel = (): string => rt.say('Back to chats', 'Quay lại danh sách chat');

  const compactBack = doc.createElement('button');
  compactBack.type = 'button';
  compactBack.className = 'fmess-compact-back';
  compactBack.innerHTML = BACK_ICON;
  compactBack.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    compactView = 'list';
    syncCompact();
  });

  const compactDetailsBack = doc.createElement('button');
  compactDetailsBack.type = 'button';
  compactDetailsBack.className = 'fmess-compact-details-back';
  compactDetailsBack.innerHTML = BACK_ICON;
  compactDetailsBack.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    doc.querySelector<HTMLElement>(`[${ATTR_UI}="info"]`)?.click();
    rt.setTimeout(() => syncCompact(), 60);
  });

  const nativeBackButton = (header: Element | null): Element | null => {
    if (!header) return null;
    const title = header.querySelector('h1, h2, h3');
    const titleLeft = title?.getBoundingClientRect().left ?? Number.POSITIVE_INFINITY;
    for (const btn of header.querySelectorAll('[role="button"], a[role="link"]')) {
      if (btn === compactBack || btn.classList?.contains('fmess-compact-back')) continue;
      if (btn.querySelector('img, svg image')) continue;
      if (!btn.querySelector('svg')) continue;
      const box = btn.getBoundingClientRect();
      if (box.width <= 0 || box.height <= 0) continue;
      if (box.right <= titleLeft + 8) return btn;
    }
    return null;
  };

  // The header's first line: the box that holds both the name and the buttons.
  // The header itself stacks its lines (the chat's, then a pinned message), so
  // a button put straight into it would take a line of its own.
  const headerLine = (header: Element): Element => {
    const title = header.querySelector('h1, h2, h3');
    let line: Element | null =
      title &&
      header.querySelector(
        `[${ATTR_UI}="info"], [${ATTR_UI}="video-call"], [${ATTR_UI}="audio-call"]`,
      );
    while (line && line !== header && !line.contains(title!)) line = line.parentElement;
    return line || header;
  };

  const openCompactChat = (): void => {
    compactView = 'chat';
    compactOpened = performance.now();
  };

  const showCompactList = (): boolean => {
    if (!doc.documentElement?.hasAttribute(ATTR_COMPACT) || compactView !== 'chat') return false;
    compactView = 'list';
    syncCompact();
    return true;
  };

  const removeAttrIfPresent = (el: Element, attr: string): void => {
    if (el.hasAttribute(attr)) el.removeAttribute(attr);
  };
  const setAttrIfChanged = (el: Element, attr: string, value: string): void => {
    if (el.getAttribute(attr) !== value) el.setAttribute(attr, value);
  };
  const toggleAttrIfChanged = (el: Element, attr: string, force: boolean): void => {
    if (el.hasAttribute(attr) !== force) el.toggleAttribute(attr, force);
  };
  const removeIfConnected = (el: Element): void => {
    if (el.isConnected) el.remove();
  };

  const syncCompact = (snapshot?: SurfaceSnapshot): void => {
    const root = doc.documentElement;
    if (!root) return;
    const wasCompact = root.getAttribute(ATTR_COMPACT);

    const notifyIfChanged = () => {
      if (root.getAttribute(ATTR_COMPACT) !== wasCompact) {
        deps.onCompactChange?.();
      }
    };

    if (win.opener || !deps.onChatsPage()) {
      removeAttrIfPresent(root, ATTR_COMPACT);
      removeAttrIfPresent(root, ATTR_COMPACT_DETAILS);
      removeAttrIfPresent(root, ATTR_DETAILS_OPEN);
      removeIfConnected(compactBack);
      removeIfConnected(compactDetailsBack);
      compactView = null;
      notifyIfChanged();
      return;
    }

    const main = snapshot?.main ?? doc.querySelector('[role="main"]');
    const log = snapshot?.log ?? main?.querySelector('[role="log"]') ?? null;
    const row = snapshot?.row ?? doc.querySelector(`[${ATTR_CHAT_ROW}]`);
    const details =
      snapshot?.details ??
      (row && log && row.contains(log) && row.children.length > 1 ? row.children[1] : null);
    toggleAttrIfChanged(root, ATTR_DETAILS_OPEN, Boolean(details));

    const thread = loc.pathname.match(/\/t\/([^/]+)/)?.[1] ?? null;
    if (thread !== compactThread) {
      compactThread = thread;
      if (thread) openCompactChat();
    }

    const isCompact = win.innerWidth <= COMPACT_BREAKPOINT;
    if (!isCompact) {
      removeAttrIfPresent(root, ATTR_COMPACT);
      removeAttrIfPresent(root, ATTR_COMPACT_DETAILS);
      if (!compactBack.hidden) compactBack.hidden = true;
      removeIfConnected(compactDetailsBack);
      notifyIfChanged();
      return;
    }

    const hasLog = Boolean(log);
    if (compactView !== 'list' && compactView !== 'chat') {
      compactView = hasLog ? 'chat' : 'list';
    }
    const opening = !hasLog && compactView === 'chat' && performance.now() - compactOpened < OPENING_MS;
    if (!hasLog && compactView === 'chat' && !opening) {
      compactView = 'list';
    }
    const nextCompact = opening ? (root.getAttribute(ATTR_COMPACT) ?? 'list') : compactView;
    setAttrIfChanged(root, ATTR_COMPACT, nextCompact);

    const label = backLabel();
    setAttrIfChanged(compactBack, 'aria-label', label);
    setAttrIfChanged(compactBack, 'title', label);
    setAttrIfChanged(compactDetailsBack, 'aria-label', label);
    setAttrIfChanged(compactDetailsBack, 'title', label);

    const header = main?.querySelector(`[${ATTR_UI}="chat-header"]`) ?? null;
    if (compactView === 'chat' && header) {
      const hasNative = Boolean(nativeBackButton(header));
      if (compactBack.hidden !== hasNative) compactBack.hidden = hasNative;
      const line = headerLine(header);
      if (!hasNative && compactBack.parentElement !== line) line.prepend(compactBack);
    } else if (!compactBack.hidden) {
      compactBack.hidden = true;
    }

    const showDetails = compactView === 'chat' && Boolean(details);
    toggleAttrIfChanged(root, ATTR_COMPACT_DETAILS, showDetails);
    if (showDetails && details) {
      if (compactDetailsBack.parentElement !== details) details.prepend(compactDetailsBack);
    } else {
      removeIfConnected(compactDetailsBack);
    }
    notifyIfChanged();
  };

  const handleCompactEscape = (): boolean => {
    const root = doc.documentElement;
    if (!root?.hasAttribute(ATTR_COMPACT) || root.hasAttribute(ATTR_MEDIA)) return false;
    if (root.hasAttribute(ATTR_COMPACT_DETAILS)) {
      const info = doc.querySelector<HTMLElement>(`[${ATTR_UI}="info"]`);
      if (info) {
        info.click();
        rt.setTimeout(() => syncCompact(), 60);
        return true;
      }
      return false;
    }
    if (compactView === 'chat' && !doc.querySelector(`[${ATTR_UI}="edit-composer"]`)) {
      const box = doc.querySelector<HTMLElement>(`[${ATTR_UI}="composer"] [role="textbox"]`);
      if (!box || !(box.textContent ?? '').trim()) {
        compactView = 'list';
        syncCompact();
        return true;
      }
    }
    return false;
  };

  doc.addEventListener(
    'click',
    (event) => {
      if (!doc.documentElement?.hasAttribute(ATTR_COMPACT)) return;
      const target = event.target as Element | null;
      if (!target || typeof target.closest !== 'function') return;
      const row = target.closest(`[${ATTR_LIST_PANE}] [role="row"], [${ATTR_LIST_PANE}] [role="option"]`);
      if (row && !target.closest('[aria-haspopup="menu"]')) {
        openCompactChat();
        syncCompact();
        return;
      }
      const header = target.closest(`[${ATTR_UI}="chat-header"]`);
      const back = header && nativeBackButton(header);
      if (back && (back === target || back.contains(target))) {
        compactView = 'list';
        syncCompact();
      }
    },
    { capture: true, passive: true },
  );

  win.addEventListener('resize', () => syncCompact(), { passive: true });

  let activeDrag: { pane: string; cancel: () => void } | null = null;

  const startPaneDrag = (event: PointerEvent, edge: HTMLDivElement): void => {
    if (event.button !== 0 || doc.documentElement?.hasAttribute(ATTR_COMPACT)) return;
    const pane = edge.dataset.pane;
    const el = edge.parentElement;
    if (!pane || !el) return;
    if (pane === 'list' && doc.documentElement?.hasAttribute(ATTR_SIDEBAR_COLLAPSED)) return;
    activeDrag?.cancel();
    event.preventDefault();
    event.stopPropagation();
    try {
      edge.setPointerCapture(event.pointerId);
    } catch {}
    const startX = event.clientX;
    const startWidth = el.getBoundingClientRect().width;
    const chat = doc.querySelector(`[${ATTR_CHAT_ROW}]`)?.firstElementChild ?? doc.querySelector('[role="main"]');
    const room = Math.max(0, (chat?.getBoundingClientRect().width ?? 0) - MIN_CHAT_WIDTH);
    const min = parseFloat(getComputedStyle(el).minWidth) || 0;
    const max = Math.max(min, startWidth + room);
    const direction = pane === 'details' ? -1 : 1;
    let width = startWidth;
    let frame = 0;
    doc.documentElement.setAttribute(ATTR_RESIZING, '');
    edge.classList.add('dragging');
    const move = (moveEvent: PointerEvent) => {
      width = Math.round(Math.min(max, Math.max(min, startWidth + direction * (moveEvent.clientX - startX))));
      if (!frame) {
        frame = rt.requestAnimationFrame(() => {
          frame = 0;
          el.style.setProperty('flex', `0 0 ${width}px`, 'important');
          el.style.setProperty('width', `${width}px`, 'important');
          el.style.setProperty('max-width', paneCap(pane), 'important');
        });
      }
    };
    const cleanup = (save: boolean) => {
      if (activeDrag?.cancel === cancel) activeDrag = null;
      edge.removeEventListener('pointermove', move);
      edge.removeEventListener('lostpointercapture', end);
      rt.cancelAnimationFrame(frame);
      frame = 0;
      doc.documentElement.removeAttribute(ATTR_RESIZING);
      edge.classList.remove('dragging');
      if (save && width !== startWidth) {
        paneWidths[pane] = width;
        savePaneWidths();
      }
      for (const prop of ['flex', 'width', 'max-width']) el.style.removeProperty(prop);
    };
    const end = () => cleanup(true);
    const cancel = () => {
      try {
        if (edge.hasPointerCapture?.(event.pointerId)) {
          edge.releasePointerCapture(event.pointerId);
        }
      } catch {}
      cleanup(false);
    };
    activeDrag = { pane, cancel };
    edge.addEventListener('pointermove', move);
    edge.addEventListener('lostpointercapture', end);
  };

  const paneEdge = (pane: string): HTMLDivElement => {
    const edge = doc.createElement('div');
    edge.className = 'fmess-pane-edge';
    edge.dataset.pane = pane;
    edge.addEventListener('pointerdown', (event) => startPaneDrag(event, edge));
    edge.addEventListener('dblclick', (event) => {
      event.stopPropagation();
      paneWidths[pane] = null;
      savePaneWidths();
    });
    return edge;
  };

  const listEdge = paneEdge('list');
  const detailsEdge = paneEdge('details');

  return {
    attachEdges({ list, details }) {
      if (list && listEdge.parentElement !== list) list.append(listEdge);
      if (details && detailsEdge.parentElement !== details) details.append(detailsEdge);
      else if (!details && detailsEdge.isConnected) detailsEdge.remove();
    },
    setWidths(widths) {
      if (!widths || typeof widths !== 'object') return;
      for (const key of Object.keys(paneWidths)) delete paneWidths[key];
      Object.assign(paneWidths, widths);
      showPaneWidths();
    },
    cancelDrag(pane) {
      if (!activeDrag) return;
      if (pane && activeDrag.pane !== pane) return;
      activeDrag.cancel();
    },
    syncCompact,
    showCompactList,
    openCompactChat,
    handleCompactEscape,
  };
}
