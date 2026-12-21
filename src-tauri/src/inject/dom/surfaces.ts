import type { Runtime } from '../runtime.ts';
import { ATTR_CHAT_ROW, ATTR_LIST_PANE, ATTR_UI, bumpPerfStat } from '../theme/contract.ts';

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
  scheduleSync: () => void;
  invalidateRow: () => void;
  getChatRow: () => Element | null;
}

const ACTIONABLE_CLICK_SELECTOR = `[role="button"], [role="menuitem"], [role="menuitemradio"], [role="option"], [role="tab"], [role="link"], [role="row"], [role="gridcell"], a[href], [${ATTR_UI}="chat-header"]`;

export function createSurfaceTracker(rt: Runtime, deps: SurfaceTrackerDeps): SurfaceTracker {
  const { win, doc } = rt;
  const ObserverCtor =
    (win as unknown as { MutationObserver?: typeof MutationObserver }).MutationObserver ??
    (typeof MutationObserver === 'function' ? MutationObserver : undefined);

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
  let syncFrame = 0;
  let clickFollowupTimer: ReturnType<typeof rt.setTimeout> | 0 = 0;
  let observedMain: Element | null = null;
  let observedRow: Element | null = null;
  let observedBody: Element | null = null;

  const scheduleSync = (): void => {
    if (syncFrame || win.opener || !deps.onChatsPage()) return;
    syncFrame = rt.requestAnimationFrame(() => {
      syncFrame = 0;
      sync();
    });
  };

  const containerObserver = ObserverCtor ? new ObserverCtor(() => scheduleSync()) : null;

  const watchContainers = (main: Element | null, row: Element | null): void => {
    if (!containerObserver) return;
    const nextRow = row && row !== main ? row : null;
    const nextBody = doc.body ?? null;
    if (main === observedMain && nextRow === observedRow && nextBody === observedBody) return;
    containerObserver.disconnect();
    observedMain = main;
    observedRow = nextRow;
    observedBody = nextBody;
    if (main) containerObserver.observe(main, { childList: true });
    if (nextRow) containerObserver.observe(nextRow, { childList: true });
    if (nextBody) containerObserver.observe(nextBody, { childList: true });
  };

  const sync = (): void => {
    if (win.opener || !deps.onChatsPage()) return;
    bumpPerfStat('surfaceSyncs', win);
    const main = doc.querySelector('[role="main"]');
    const list = main?.parentElement?.querySelector(':scope > [role="navigation"]') ?? null;
    const log = main?.querySelector('[role="log"]') ?? null;
    let row = chatRow();

    // Compute row geometry before writing pane attributes to avoid forced sync layout.
    let foundRow: Element | null = null;
    if (log && main && !row?.contains(log) && log !== searchedLog) {
      searchedLog = log;
      foundRow = findChatRow(log, main);
    }

    if (list && !list.hasAttribute(ATTR_LIST_PANE)) {
      doc.querySelector(`[${ATTR_LIST_PANE}]`)?.removeAttribute(ATTR_LIST_PANE);
      list.setAttribute(ATTR_LIST_PANE, '');
    }
    if (foundRow) {
      row?.removeAttribute(ATTR_CHAT_ROW);
      foundRow.setAttribute(ATTR_CHAT_ROW, '');
      row = foundRow;
    }

    watchContainers(main, row);
    const details = row && log && row.contains(log) && row.children.length > 1 ? (row.children[1] ?? null) : null;
    deps.onUpdate({ main, list, log, details, row });
  };

  const invalidateRow = (): void => {
    searchedLog = null;
  };

  // Slow reconciliation fallback; primary updates come from route, resize, visibility, clicks, and container observers.
  rt.setInterval(() => {
    if (!doc.hidden) sync();
  }, 5000);

  doc.addEventListener(
    'click',
    (event) => {
      if (!(event.target instanceof Element)) return;
      const actionable = event.target.closest(ACTIONABLE_CLICK_SELECTOR);
      if (!actionable) return;
      const currentRow = chatRow();
      const log = doc.querySelector('[role="main"] [role="log"]');
      const hitHeader = Boolean(event.target.closest(`[${ATTR_UI}="chat-header"]`));
      if (hitHeader || !currentRow?.isConnected || (log && !currentRow.contains(log))) {
        searchedLog = null;
      }
      scheduleSync();
      rt.clearTimeout(clickFollowupTimer);
      clickFollowupTimer = rt.setTimeout(() => {
        clickFollowupTimer = 0;
        scheduleSync();
      }, 150);
    },
    { capture: true, passive: true },
  );

  doc.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape' && event.key !== 'Enter') return;
      if (!(event.target instanceof Element)) return;
      if (event.target.closest(`[${ATTR_UI}="edit-composer"]`)) {
        scheduleSync();
        rt.clearTimeout(clickFollowupTimer);
        clickFollowupTimer = rt.setTimeout(() => {
          clickFollowupTimer = 0;
          scheduleSync();
        }, 150);
      }
    },
    { capture: true, passive: true },
  );

  win.addEventListener(
    'resize',
    () => {
      invalidateRow();
      scheduleSync();
    },
    { passive: true },
  );

  doc.addEventListener(
    'visibilitychange',
    () => {
      if (!doc.hidden) scheduleSync();
    },
    { passive: true },
  );

  rt.withRoot(scheduleSync);

  return { sync, scheduleSync, invalidateRow, getChatRow: chatRow };
}
