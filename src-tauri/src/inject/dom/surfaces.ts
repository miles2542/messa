import type { Runtime } from '../runtime.ts';
import { ATTR_CHAT_ROW, ATTR_LIST_PANE, ATTR_LIST_PARENT, ATTR_UI, ID_ACCOUNT, bumpPerfStat } from '../theme/contract.ts';

export interface SurfaceSnapshot {
  main: Element | null;
  list: Element | null;
  log: Element | null;
  details: Element | null;
  row: Element | null;
}

export interface SurfaceUpdateMeta {
  changed: boolean;
  forced: boolean;
  hasMenu: boolean;
  listChanged: boolean;
}

export interface SurfaceTrackerDeps {
  onChatsPage: () => boolean;
  onUpdate: (snapshot: SurfaceSnapshot, meta: SurfaceUpdateMeta) => void;
  onDialogMutation?: () => void;
}

export interface SurfaceTracker {
  sync: (force?: boolean) => void;
  scheduleSync: () => void;
  invalidateRow: () => void;
  getChatRow: () => Element | null;
}

const ACTIONABLE_CLICK_SELECTOR = `[role="button"], [role="menuitem"], [role="menuitemradio"], [role="option"], [role="tab"], [role="link"], [role="row"], [role="gridcell"], [role="img"], img, a[href], [${ATTR_UI}="chat-header"]`;

const nodeMatchesRole = (node: Node, selector: string): boolean => {
  if (node.nodeType !== 1) return false;
  const el = node as Element;
  return Boolean(el.matches?.(selector) || el.querySelector?.(selector));
};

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
  let observedList: Element | null = null;
  let observedAncestors: Element[] = [];
  let observedListHead: Element | null = null;
  let observingBootSubtree = false;
  let lastSnapshot: SurfaceSnapshot | null = null;
  let pendingForce = false;
  let menuPending = false;
  let bootSettleTries = 0;
  let bootSettleTimer: ReturnType<typeof rt.setTimeout> | 0 = 0;
  const BOOT_SETTLE_MS = 1000;
  const BOOT_SETTLE_MAX_TRIES = 15;

  const clearBootSettle = (): void => {
    if (bootSettleTimer) {
      rt.clearTimeout(bootSettleTimer);
      bootSettleTimer = 0;
    }
  };

  const scheduleSync = (): void => {
    if (syncFrame || win.opener || !deps.onChatsPage()) return;
    syncFrame = rt.requestAnimationFrame(() => {
      syncFrame = 0;
      sync();
    });
  };

  const containerObserver = ObserverCtor
    ? new ObserverCtor((mutations) => {
        let shouldSync = false;
        let sawDialog = false;
        let sawMenu = false;
        for (const m of mutations) {
          if (observingBootSubtree) {
            shouldSync = true;
            break;
          }
          if (m.target === observedListHead) {
            pendingForce = true;
            shouldSync = true;
          } else if (m.target === observedBody) {
            for (const list of [m.addedNodes, m.removedNodes]) {
              for (const node of list) {
                if (!sawDialog && nodeMatchesRole(node, '[role="dialog"]')) sawDialog = true;
                if (!sawMenu && nodeMatchesRole(node, '[role="menu"]')) sawMenu = true;
              }
            }
            if (sawDialog || sawMenu) shouldSync = true;
          } else {
            shouldSync = true;
          }
        }
        if (sawDialog) shouldSync = true;
        if (sawMenu) menuPending = true;
        if (shouldSync) scheduleSync();
      })
    : null;

  const sameElementList = (a: Element[], b: Element[]): boolean =>
    a.length === b.length && a.every((el, i) => el === b[i]);

  const watchContainers = (main: Element | null, row: Element | null, list: Element | null): void => {
    if (!containerObserver) return;
    const nextRow = row && row !== main ? row : null;
    const nextBody = doc.body ?? null;
    const nextAncestors: Element[] = [];
    if (main) {
      for (
        let anc = main.parentElement;
        anc && anc !== nextBody && anc !== doc.documentElement && nextAncestors.length < 24;
        anc = anc.parentElement
      ) {
        nextAncestors.push(anc);
      }
    }
    const nextListHead =
      list && !doc.getElementById(ID_ACCOUNT)
        ? (list.querySelector(`[${ATTR_UI}="list-header"]`) ?? list.firstElementChild)
        : null;
    const nextBootSubtree = !main;
    if (
      main === observedMain &&
      nextRow === observedRow &&
      nextBody === observedBody &&
      list === observedList &&
      sameElementList(nextAncestors, observedAncestors) &&
      nextListHead === observedListHead &&
      nextBootSubtree === observingBootSubtree
    ) {
      return;
    }
    containerObserver.disconnect();
    observedMain = main;
    observedRow = nextRow;
    observedBody = nextBody;
    observedList = list;
    observedAncestors = nextAncestors;
    observedListHead = nextListHead;
    observingBootSubtree = nextBootSubtree;
    if (nextBootSubtree) {
      const bootRoot = nextBody ?? doc.documentElement;
      if (bootRoot) containerObserver.observe(bootRoot, { childList: true, subtree: true });
      return;
    }
    if (main) containerObserver.observe(main, { childList: true });
    if (nextRow) containerObserver.observe(nextRow, { childList: true });
    if (list) containerObserver.observe(list, { childList: true });
    for (const anc of nextAncestors) containerObserver.observe(anc, { childList: true });
    if (nextListHead && nextListHead !== list) containerObserver.observe(nextListHead, { childList: true });
    if (nextBody) containerObserver.observe(nextBody, { childList: true });
  };

  const sync = (force = false): void => {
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

    const listParent = list?.parentElement ?? null;
    if (list && !list.hasAttribute(ATTR_LIST_PANE)) {
      doc.querySelector(`[${ATTR_LIST_PANE}]`)?.removeAttribute(ATTR_LIST_PANE);
      list.setAttribute(ATTR_LIST_PANE, '');
    }
    if (listParent && !listParent.hasAttribute(ATTR_LIST_PARENT)) {
      doc.querySelector(`[${ATTR_LIST_PARENT}]`)?.removeAttribute(ATTR_LIST_PARENT);
      listParent.setAttribute(ATTR_LIST_PARENT, '');
    }
    if (foundRow) {
      row?.removeAttribute(ATTR_CHAT_ROW);
      foundRow.setAttribute(ATTR_CHAT_ROW, '');
      row = foundRow;
    }

    watchContainers(main, row, list);
    const details = row && log && row.contains(log) && row.children.length > 1 ? (row.children[1] ?? null) : null;
    const listChanged = !lastSnapshot || lastSnapshot.list !== list;
    const changed =
      !lastSnapshot ||
      lastSnapshot.main !== main ||
      listChanged ||
      lastSnapshot.log !== log ||
      lastSnapshot.details !== details ||
      lastSnapshot.row !== row;
    const forced = force || pendingForce;
    pendingForce = false;
    const sawMenu = menuPending;
    menuPending = false;
    const hasMenu = sawMenu || Boolean(doc.querySelector('[role="menu"]'));
    deps.onDialogMutation?.();
    lastSnapshot = { main, list, log, details, row };
    deps.onUpdate(lastSnapshot, { changed, forced, hasMenu, listChanged });
    const settled = Boolean(
      main?.isConnected &&
        list?.isConnected &&
        list.hasAttribute(ATTR_LIST_PANE) &&
        list.querySelector(`[${ATTR_UI}="list-header"]`),
    );
    if (settled) clearBootSettle();
    else scheduleBootSettle();
  };

  const invalidateRow = (): void => {
    searchedLog = null;
  };

  const isBootSettled = (): boolean => {
    const main = lastSnapshot?.main;
    const list = lastSnapshot?.list;
    return Boolean(
      main?.isConnected &&
        list?.isConnected &&
        list.hasAttribute(ATTR_LIST_PANE) &&
        list.querySelector(`[${ATTR_UI}="list-header"]`),
    );
  };

  const scheduleBootSettle = (): void => {
    if (bootSettleTimer || win.opener || bootSettleTries >= BOOT_SETTLE_MAX_TRIES) return;
    bootSettleTimer = rt.setTimeout(() => {
      bootSettleTimer = 0;
      bootSettleTries += 1;
      if (!doc.hidden && deps.onChatsPage()) sync();
      if (!isBootSettled() && bootSettleTries < BOOT_SETTLE_MAX_TRIES) {
        scheduleBootSettle();
      }
    }, BOOT_SETTLE_MS);
  };

  win.addEventListener(
    'focus',
    () => {
      if (
        !lastSnapshot?.main?.isConnected ||
        !lastSnapshot?.list?.isConnected ||
        (lastSnapshot.log && !lastSnapshot.row?.isConnected)
      ) {
        scheduleSync();
      }
    },
    { passive: true },
  );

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
      pendingForce = true;
      scheduleSync();
      rt.clearTimeout(clickFollowupTimer);
      clickFollowupTimer = rt.setTimeout(() => {
        clickFollowupTimer = 0;
        pendingForce = true;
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
      if (event.key === 'Escape' || event.target.closest(`[${ATTR_UI}="edit-composer"]`)) {
        pendingForce = true;
        scheduleSync();
        rt.clearTimeout(clickFollowupTimer);
        clickFollowupTimer = rt.setTimeout(() => {
          clickFollowupTimer = 0;
          pendingForce = true;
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
      pendingForce = true;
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
