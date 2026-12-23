import type { SurfaceSnapshot } from '../dom/surfaces.ts';
import type { FMessSettings } from '../globals.ts';
import type { Runtime } from '../runtime.ts';
import { ATTR_CHAT_ROW, ATTR_CHATS, ATTR_LIST_PANE, ATTR_RESIZING, ATTR_SIDEBAR_COLLAPSED } from '../theme/contract.ts';

const MIN_CHAT_WIDTH = 360;

export interface PanesHandle {
  attachEdges: (snapshot: SurfaceSnapshot) => void;
  setWidths: (widths: FMessSettings['paneWidths']) => void;
  cancelDrag: (pane?: 'list' | 'details') => void;
}

export function installPanes(rt: Runtime, settings: FMessSettings): PanesHandle {
  const { doc } = rt;
  const paneWidths: Record<string, number | null | undefined> = { ...settings.paneWidths };
  const paneSelectors: Record<string, string> = {
    list: `html[${ATTR_CHATS}]:not([${ATTR_SIDEBAR_COLLAPSED}]) [${ATTR_LIST_PANE}]`,
    details: `html[${ATTR_CHATS}] [${ATTR_CHAT_ROW}] > :nth-child(2)`,
  };
  const paneCaps: Record<string, string> = {
    list: `calc(100% - ${MIN_CHAT_WIDTH + 300}px)`,
    details: `calc(100% - ${MIN_CHAT_WIDTH}px)`,
  };

  const edgeStyle = doc.createElement('style');
  edgeStyle.textContent = `
    [${ATTR_LIST_PANE}], [${ATTR_CHAT_ROW}] > :nth-child(2) { position: relative; }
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
  `;
  rt.withRoot((root) => root.append(edgeStyle));

  const widthStyle = doc.createElement('style');
  const paneWidthRule = (pane: string, width: number): string =>
    `${paneSelectors[pane]} { flex: 0 0 ${width}px !important; width: ${width}px !important; max-width: ${paneCaps[pane]} !important; }`;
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

  let activeDrag: { pane: string; cancel: () => void } | null = null;

  const startPaneDrag = (event: PointerEvent, edge: HTMLDivElement): void => {
    if (event.button !== 0) return;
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
          el.style.setProperty('max-width', paneCaps[pane] ?? null, 'important');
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
      else if (!details) detailsEdge.remove();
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
  };
}
