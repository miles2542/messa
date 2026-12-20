import type { Runtime } from '../runtime.ts';
import { ATTR_CHAT_ROW, ATTR_LIST_PANE, bumpPerfStat } from '../theme/contract.ts';

export interface SurfaceSnapshot {
  main: Element | null;
  list: Element | null;
  log: Element | null;
  details: Element | null;
  row: Element | null;
}

export interface SurfaceTrackerDeps {
  onChatsPage: () => boolean;
  onUpdate: (snapshot: SurfaceSnapshot) => void;
}

export interface SurfaceTracker {
  sync: () => void;
  invalidate: () => void;
  getChatRow: () => Element | null;
}

export function createSurfaceTracker(rt: Runtime, deps: SurfaceTrackerDeps): SurfaceTracker {
  const { win, doc } = rt;

  const chatRow = (): Element | null => doc.querySelector(`[${ATTR_CHAT_ROW}]`);

  const findChatRow = (log: Element, main: Element): Element | null => {
    for (let el: Element | null = log; el && el !== main; el = el.parentElement) {
      const row: Element | null = el.parentElement;
      if (!row || row.children.length < 2 || row.firstElementChild !== el) continue;
      const details = el.nextElementSibling;
      if (!details) continue;
      bumpPerfStat('geometryReads', win);
      const style = getComputedStyle(row);
      if (style.display === 'flex' && style.flexDirection === 'row') {
        bumpPerfStat('geometryReads', win);
        if (parseFloat(getComputedStyle(details).minWidth) >= 200) {
          return row;
        }
      }
    }
    return null;
  };

  let searchedLog: Element | null = null;

  const sync = (): void => {
    if (win.opener || !deps.onChatsPage()) return;
    bumpPerfStat('surfaceSyncs', win);
    const main = doc.querySelector('[role="main"]');
    const list = main?.parentElement?.querySelector(':scope > [role="navigation"]') ?? null;
    if (list && !list.hasAttribute(ATTR_LIST_PANE)) {
      doc.querySelector(`[${ATTR_LIST_PANE}]`)?.removeAttribute(ATTR_LIST_PANE);
      list.setAttribute(ATTR_LIST_PANE, '');
    }
    const log = main?.querySelector('[role="log"]') ?? null;
    let row = chatRow();
    if (log && main && !row?.contains(log) && log !== searchedLog) {
      searchedLog = log;
      const found = findChatRow(log, main);
      if (found) {
        row?.removeAttribute(ATTR_CHAT_ROW);
        found.setAttribute(ATTR_CHAT_ROW, '');
        row = found;
      }
    }
    const details = row && log && row.contains(log) && row.children.length > 1 ? row.children[1] : null;
    deps.onUpdate({ main, list, log, details, row });
  };

  const invalidate = (): void => {
    searchedLog = null;
  };

  rt.setInterval(sync, 1000);
  doc.addEventListener(
    'click',
    () => {
      searchedLog = null;
      rt.setTimeout(sync, 50);
      rt.setTimeout(sync, 400);
    },
    { capture: true, passive: true },
  );
  win.addEventListener(
    'resize',
    () => {
      searchedLog = null;
    },
    { passive: true },
  );

  return { sync, invalidate, getChatRow: chatRow };
}
