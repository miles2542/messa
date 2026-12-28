import {
  ATTR_COMPOSER_PARENT,
  ATTR_HAS_ACCOUNT,
  ATTR_HAS_COMPOSER_BAR,
  ATTR_LIST_HEADER_OUTER,
  ATTR_LIST_HEADER_PARENT,
  ATTR_LIST_PANE,
  ATTR_LIST_SEARCH,
  ATTR_LIST_SEARCH_OUTER,
  ATTR_LIST_SEARCH_WRAP,
  ATTR_UI,
  CSS_SEARCH_TOP,
  ID_ACCOUNT,
  UI_MARKS,
  bumpPerfStat,
  markAttr,
  unmarkAttr,
  type UiMark,
} from '../theme/contract.ts';
import {
  markThemeComposer,
  markThemeEdit,
  markThemeHeader,
  markThemeListMenu,
  markThemeReactions,
  type ComposerButtonDescriptor,
} from '../theme/marks.ts';

// Facebook's 16x16 filled-circle icons (cross, plus, pause) share the same
// outer circle path, so match into the inner X subpath for record-cancel.
const RECORD_CANCEL = 'M8 .5a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15zm2.78 4.72';

const CORE_COMPOSER_ICONS: ReadonlyArray<readonly [string, UiMark]> = [
  ['M102 926.75 102 929', 'voice-clip'],
  ['M8 .5A3.5 3.5 0 0 0 4.5 4', 'voice-clip'],
  ['M7 4.25a1.25 1.25 0 1 1-2.5 0', 'attach'],
  ['M99.825 918.322', 'attach'],
  ['M8.305 1h-.61c-1.368', 'sticker'],
  ['M106.617 923.049', 'sticker'],
  ['M7.695 1h.61c1.367', 'gif'],
  ['M460.25 1079a', 'gif'],
  ['M210.5,405 C209.121', 'emoji'],
];

const CORE_DETAILS_ICONS: ReadonlyArray<readonly [string, UiMark]> = [
  ['M7.5 1a6.5 6.5 0 1 0 3.835 11.749', 'details-search'],
  ['M2.5 6a5.5 5.5 0 0 1 11 0v2.053', 'details-mute'],
  ['M2.5 6c0-.322.028-.637.081-.943', 'details-mute'],
];

const THEME_UI_MARKS: ReadonlySet<string> = new Set<string>(UI_MARKS.theme);

const readPlaceholder = (el: Element | null): string =>
  (el as HTMLInputElement | null)?.placeholder ?? el?.getAttribute?.('placeholder') ?? '';

export interface MarkerEnv {
  doc?: Document;
  win?: Window;
  ElementCtor?: typeof Element;
  MutationObserverCtor?: typeof MutationObserver;
  requestAnimationFrameFn?: (cb: FrameRequestCallback) => number;
  getComputedStyleFn?: typeof getComputedStyle;
  getInnerHeight?: () => number;
  themeActive?: boolean;
  onSearchInputChange?: (placeholder: string) => void;
}

export interface MarkUiOptions {
  hasMenu?: boolean;
}

export interface MarkerHandle {
  markUi: (
    main: Element | null | undefined,
    list: Element | null | undefined,
    log: Element | null | undefined,
    details: Element | null | undefined,
    options?: MarkUiOptions,
  ) => void;
  markReactions: () => void;
  syncSearch: (list?: Element | null) => void;
  scheduleSearchSync: () => number;
  setThemeActive: (active: boolean) => void;
}

export function createMarker(env: MarkerEnv = {}): MarkerHandle {
  const doc = env.doc ?? document;
  const win = env.win ?? (typeof window !== 'undefined' ? window : undefined);
  const ElementCtor = env.ElementCtor ?? Element;
  const ObserverCtor = env.MutationObserverCtor ?? (typeof MutationObserver === 'function' ? MutationObserver : undefined);
  const rAF = env.requestAnimationFrameFn ?? requestAnimationFrame;
  const getStyle =
    env.getComputedStyleFn ?? (typeof getComputedStyle === 'function' ? getComputedStyle : undefined);
  const getInnerHeight = env.getInnerHeight ?? (() => (typeof innerHeight === 'number' ? innerHeight : 800));
  const onSearchInputChange = env.onSearchInputChange;

  let themeActive = Boolean(env.themeActive);
  let markedInfo: Element | null = null;
  let markedListMenu: Element | null = null;
  let markedListMenuList: Element | null = null;
  let markedListSearch: Element | null = null;
  let markedListSearchWrap: Element | null = null;
  let markedListSearchOuters = new Set<Element>();
  let markedListHeaderParent: Element | null = null;
  let markedListHeaderOuters = new Set<Element>();
  let markedHasAccount: Element | null = null;
  let markedComposerParent: Element | null = null;
  let ownedComposerMarks = new Set<Element>();
  let ownedEditMarks = new Set<Element>();
  let ownedDetailsMarks = new Set<Element>();
  let observedComposer: Element | null = null;
  let observedComposerBar: Element | null = null;
  let observedComposerParent: Element | null = null;
  let composerDirty = false;
  let composerFrame = 0;

  let markedSearchCard: HTMLElement | null = null;
  let markedSearchScroller: HTMLElement | null = null;
  let markedSearchOverlay: HTMLElement | null = null;
  let observedSearchInput: Element | null = null;
  let searchTopValue = '';
  let searchFrame = 0;
  let searchRetryFrames = 0;

  const observe = (fn: MutationCallback): MutationObserver | null =>
    ObserverCtor ? new ObserverCtor(fn) : null;

  const isInsideTextbox = (node: Node | null | undefined): boolean => {
    const el = node instanceof ElementCtor ? node : node?.parentElement ?? null;
    return Boolean(el?.closest?.('[role="textbox"]'));
  };

  const setFlagAttr = (el: Element | null | undefined, attr: string, on: boolean): void => {
    if (!el) return;
    if (on) {
      if (!el.hasAttribute(attr)) el.setAttribute(attr, '');
    } else if (el.hasAttribute(attr)) {
      el.removeAttribute(attr);
    }
  };

  const releaseUnowned = (prev: Set<Element>, next: Set<Element>): void => {
    for (const el of prev) {
      if (!next.has(el)) unmarkAttr(el, undefined, win);
    }
  };

  const markComposer = (composer: Element): void => {
    const nextOwned = new Set<Element>();
    const markOwned = (el: Element | null | undefined, name: UiMark): void => {
      if (!el) return;
      nextOwned.add(el);
      markAttr(el, name, win);
    };
    markOwned(composer, 'composer');
    const composerBar = composer.previousElementSibling;
    markOwned(composerBar, 'composer-bar');
    const nextComposerParent =
      composer.parentElement?.tagName === 'DIV' && !composer.parentElement.contains(observedLog ?? null)
        ? composer.parentElement
        : null;
    if (nextComposerParent !== markedComposerParent) {
      if (markedComposerParent) {
        setFlagAttr(markedComposerParent, ATTR_COMPOSER_PARENT, false);
        setFlagAttr(markedComposerParent, ATTR_HAS_COMPOSER_BAR, false);
      }
      markedComposerParent = nextComposerParent;
    }
    if (markedComposerParent) {
      setFlagAttr(markedComposerParent, ATTR_COMPOSER_PARENT, true);
      setFlagAttr(markedComposerParent, ATTR_HAS_COMPOSER_BAR, Boolean(composerBar));
    }
    const buttons: ComposerButtonDescriptor[] = [];
    const recordCancelButtons = new Set<Element>();
    const coreIconButtons = new Set<Element>();
    for (const button of composer.querySelectorAll('[role="button"]')) {
      const path = button.querySelector('svg path')?.getAttribute('d') ?? '';
      buttons.push({ el: button, path });
      if (path.startsWith(RECORD_CANCEL)) {
        recordCancelButtons.add(button);
        markOwned(button, 'record-cancel');
        continue;
      }
      const coreIcon = CORE_COMPOSER_ICONS.find(([start]) => path.startsWith(start))?.[1];
      if (coreIcon) {
        coreIconButtons.add(button);
        markOwned(button, coreIcon);
      }
    }
    if (themeActive) {
      markThemeComposer(composer, {
        buttons,
        isRecording: recordCancelButtons.size > 0,
        isRecordCancel: (button) => recordCancelButtons.has(button),
        isCoreIcon: (button) => coreIconButtons.has(button),
        win,
        record: markOwned,
      });
    }
    releaseUnowned(ownedComposerMarks, nextOwned);
    ownedComposerMarks = nextOwned;
    composerDirty = false;
  };

  const composerObserver = observe((mutations) => {
    let relevant = false;
    for (const m of mutations) {
      if (m.type === 'childList' && m.target === observedComposerParent) {
        relevant = true;
        break;
      }
      if (!isInsideTextbox(m.target)) {
        relevant = true;
        break;
      }
    }
    if (!relevant || composerFrame) return;
    composerFrame = rAF(() => {
      composerFrame = 0;
      const composer = observedComposer;
      if (!composer?.isConnected) return;
      if (composer.previousElementSibling !== observedComposerBar) {
        watchComposer(composer, observedLog);
      }
      markComposer(composer);
    });
  });

  let observedLog: Element | null = null;
  const watchComposer = (composer: Element | null, log: Element | null | undefined): void => {
    if (!composerObserver) return;
    const nextLog = log ?? null;
    const bar = composer?.previousElementSibling ?? null;
    const parent =
      composer?.parentElement && !composer.parentElement.contains(nextLog) ? composer.parentElement : null;
    if (
      composer === observedComposer &&
      bar === observedComposerBar &&
      parent === observedComposerParent &&
      nextLog === observedLog
    ) {
      return;
    }
    composerObserver.disconnect();
    observedComposer = composer;
    observedComposerBar = bar;
    observedComposerParent = parent;
    observedLog = nextLog;
    if (!composer) return;
    composerObserver.observe(composer, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['d', 'src'],
    });
    if (bar) {
      composerObserver.observe(bar, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['d', 'src'],
      });
    }
    if (parent) {
      composerObserver.observe(parent, { childList: true });
    }
  };

  const releaseComposerMarks = (): void => {
    if (markedComposerParent) {
      setFlagAttr(markedComposerParent, ATTR_COMPOSER_PARENT, false);
      setFlagAttr(markedComposerParent, ATTR_HAS_COMPOSER_BAR, false);
      markedComposerParent = null;
    }
    if (!ownedComposerMarks.size) return;
    releaseUnowned(ownedComposerMarks, new Set());
    ownedComposerMarks = new Set();
  };

  const releaseEditMarks = (): void => {
    if (!ownedEditMarks.size) return;
    releaseUnowned(ownedEditMarks, new Set());
    ownedEditMarks = new Set();
  };

  const searchInputObserver = observe((mutations) => {
    let portalRelevant = false;
    let placeholderChanged = false;
    for (const m of mutations) {
      if (m.attributeName === 'placeholder') placeholderChanged = true;
      else portalRelevant = true;
    }
    if (placeholderChanged && observedSearchInput) {
      onSearchInputChange?.(readPlaceholder(observedSearchInput));
    }
    if (portalRelevant) syncSearch();
  });
  const searchOverlayObserver = observe(() => syncSearch());
  const searchCardObserver = observe(() => syncSearch());

  const findSearchList = (): Element | null =>
    doc.querySelector?.(`[${ATTR_LIST_PANE}]`) ??
    doc.querySelector?.('[role="main"]')?.parentElement?.querySelector?.(':scope > [role="navigation"]') ??
    null;

  const isSearchInput = (el: unknown): el is Element =>
    el instanceof ElementCtor &&
    el.closest?.('input[type="search"]') === el &&
    Boolean(findSearchList()?.contains?.(el));

  const clearSearchMarks = (keepOverlay = false): void => {
    unmarkAttr(markedSearchCard, 'search-card', win);
    markedSearchCard?.style?.removeProperty(CSS_SEARCH_TOP);
    unmarkAttr(markedSearchScroller, 'search-scroller', win);
    markedSearchCard = null;
    markedSearchScroller = null;
    searchTopValue = '';
    searchCardObserver?.disconnect();
    if (!keepOverlay) {
      markedSearchOverlay = null;
      searchOverlayObserver?.disconnect();
    }
  };

  const findSearchPortal = (
    input: Element | null,
  ): { scroller: HTMLElement; card: HTMLElement; overlay: HTMLElement } | null => {
    const id = input?.getAttribute('aria-controls')?.trim().split(/\s+/)[0];
    if (!id || input?.getAttribute('aria-expanded') === 'false' || typeof doc.getElementById !== 'function') {
      return null;
    }
    const listbox = doc.getElementById(id);
    if (!listbox?.isConnected || !getStyle) return null;
    let scroller: HTMLElement | null = null;
    for (
      let el = listbox.parentElement, depth = 0;
      el && depth < 16 && el !== doc.body && el !== doc.documentElement;
      el = el.parentElement, depth++
    ) {
      bumpPerfStat('geometryReads', win);
      if (/^(?:auto|scroll)$/.test(getStyle(el).overflowY)) {
        scroller = el;
        break;
      }
    }
    const card = scroller?.parentElement ?? null;
    const overlay = card?.parentElement ?? null;
    if (!card || !overlay || overlay === doc.body || overlay === doc.documentElement) return null;
    bumpPerfStat('geometryReads', win);
    return /^(?:absolute|fixed)$/.test(getStyle(overlay).position) ? { scroller: scroller!, card, overlay } : null;
  };

  const scheduleSearchSync = (): number => {
    if (!searchFrame) {
      searchFrame = rAF(() => {
        searchFrame = 0;
        syncSearch();
      });
    }
    return searchFrame;
  };

  const retrySearchSync = (more: boolean): void => {
    if (more && searchRetryFrames < 4) {
      searchRetryFrames++;
      scheduleSearchSync();
      return;
    }
    searchRetryFrames = 0;
  };

  const syncSearch = (list: Element | null | undefined = findSearchList()): void => {
    const input = list?.isConnected ? list.querySelector('input[type="search"]') : null;
    if (input !== observedSearchInput) {
      searchInputObserver?.disconnect();
      observedSearchInput = input || null;
      if (observedSearchInput) {
        searchInputObserver?.observe(observedSearchInput, {
          attributes: true,
          attributeFilter: ['aria-controls', 'aria-expanded', 'placeholder'],
        });
        onSearchInputChange?.(readPlaceholder(observedSearchInput));
      }
    }
    const portal = findSearchPortal(input);
    if (!portal) {
      clearSearchMarks();
      retrySearchSync(
        Boolean(input?.getAttribute('aria-controls')?.trim()) && input?.getAttribute('aria-expanded') !== 'false',
      );
      return;
    }
    const { scroller, card, overlay } = portal;
    bumpPerfStat('geometryReads', win);
    const rect = card.getBoundingClientRect();
    if (!(rect.width > 0 && rect.top >= 0 && rect.top < getInnerHeight() - 60)) {
      clearSearchMarks(overlay === markedSearchOverlay);
      if (overlay !== markedSearchOverlay) {
        markedSearchOverlay = overlay;
        searchOverlayObserver?.observe(overlay, {
          attributes: true,
          attributeFilter: ['style'],
          childList: true,
        });
      }
      retrySearchSync(true);
      return;
    }
    searchRetryFrames = 0;
    if (card !== markedSearchCard || scroller !== markedSearchScroller || overlay !== markedSearchOverlay) {
      clearSearchMarks();
      markedSearchCard = card;
      markedSearchScroller = scroller;
      markedSearchOverlay = overlay;
      searchOverlayObserver?.observe(overlay, {
        attributes: true,
        attributeFilter: ['style'],
        childList: true,
      });
      searchCardObserver?.observe(card, { childList: true });
    }
    const top = `${Math.round(rect.top * 100) / 100}px`;
    if (top !== searchTopValue) card.style?.setProperty(CSS_SEARCH_TOP, (searchTopValue = top));
    markAttr(card, 'search-card', win);
    markAttr(scroller, 'search-scroller', win);
  };

  const markReactions = (): void => {
    for (const menu of doc.querySelectorAll('[role="menu"]')) {
      if (!menu.querySelector('[role="menuitemradio"] img[alt]')) continue;
      markAttr(menu, 'reactions', win);
      if (themeActive) markThemeReactions(menu, win);
    }
  };

  const markUi = (
    main: Element | null | undefined,
    list: Element | null | undefined,
    log: Element | null | undefined,
    details: Element | null | undefined,
    options?: MarkUiOptions,
  ): void => {
    bumpPerfStat('coreMarkRuns', win);
    const textbox = main?.querySelector('[role="textbox"][contenteditable="true"]');
    const region = textbox?.closest('[role="region"]');
    const composer = region && !region.contains(log ?? null) ? region : null;
    if (composer) {
      releaseEditMarks();
      const needsMark =
        !composerObserver ||
        composerDirty ||
        composer !== observedComposer ||
        composer.previousElementSibling !== observedComposerBar;
      watchComposer(composer, log);
      if (needsMark) markComposer(composer);
    } else {
      watchComposer(null, log);
      releaseComposerMarks();
      if (themeActive && textbox) {
        const nextOwnedEdit = new Set<Element>();
        markThemeEdit(textbox, log, win, (el, name) => {
          if (!el) return;
          nextOwnedEdit.add(el);
          markAttr(el, name, win);
        });
        releaseUnowned(ownedEditMarks, nextOwnedEdit);
        ownedEditMarks = nextOwnedEdit;
      } else {
        releaseEditMarks();
      }
    }
    markAttr(details, 'details', win);
    if (details) {
      const nextDetailsMarks = new Set<Element>();
      for (const button of details.querySelectorAll('[role="button"]')) {
        const path = button.querySelector('svg path')?.getAttribute('d') ?? '';
        if (!path) continue;
        const icon = CORE_DETAILS_ICONS.find(([start]) => path.startsWith(start))?.[1];
        if (icon) {
          nextDetailsMarks.add(button);
          markAttr(button, icon, win);
        }
      }
      releaseUnowned(ownedDetailsMarks, nextDetailsMarks);
      ownedDetailsMarks = nextDetailsMarks;
    } else if (ownedDetailsMarks.size) {
      releaseUnowned(ownedDetailsMarks, new Set());
      ownedDetailsMarks = new Set();
    }
    if (list) {
      const searchInput = list.querySelector('input[type="search"]');
      const searchLabel = searchInput?.closest?.('label') ?? null;
      const nextListSearch = searchLabel && list.contains(searchLabel) ? searchLabel : null;
      const nextListSearchWrap =
        nextListSearch?.parentElement &&
        nextListSearch.parentElement !== list &&
        nextListSearch.parentElement.tagName === 'DIV' &&
        list.contains(nextListSearch.parentElement)
          ? nextListSearch.parentElement
          : null;
      const nextListSearchOuters = new Set<Element>();
      if (nextListSearch) {
        let depth = 0;
        let cur: Element | null = nextListSearch;
        const ancestors: Element[] = [];
        while (cur && cur !== list && depth < 32) {
          ancestors.push(cur);
          cur = cur.parentElement;
          depth += 1;
        }
        // Only match when we reached `list`, so indices map to list > div > div > div (> div).
        if (cur === list) {
          for (const idx of [ancestors.length - 3, ancestors.length - 4]) {
            if (idx < 0) continue;
            const anc = ancestors[idx];
            if (anc?.tagName === 'DIV' && !anc.querySelector('[role="grid"], [role="tablist"]')) {
              nextListSearchOuters.add(anc);
            }
          }
        }
      }
      if (nextListSearch !== markedListSearch) {
        setFlagAttr(markedListSearch, ATTR_LIST_SEARCH, false);
        setFlagAttr(nextListSearch, ATTR_LIST_SEARCH, true);
        markedListSearch = nextListSearch;
      } else if (nextListSearch) {
        setFlagAttr(nextListSearch, ATTR_LIST_SEARCH, true);
      }
      if (nextListSearchWrap !== markedListSearchWrap) {
        setFlagAttr(markedListSearchWrap, ATTR_LIST_SEARCH_WRAP, false);
        setFlagAttr(nextListSearchWrap, ATTR_LIST_SEARCH_WRAP, true);
        markedListSearchWrap = nextListSearchWrap;
      } else if (nextListSearchWrap) {
        setFlagAttr(nextListSearchWrap, ATTR_LIST_SEARCH_WRAP, true);
      }
      for (const prevOuter of markedListSearchOuters) {
        if (!nextListSearchOuters.has(prevOuter)) setFlagAttr(prevOuter, ATTR_LIST_SEARCH_OUTER, false);
      }
      for (const nextOuter of nextListSearchOuters) {
        setFlagAttr(nextOuter, ATTR_LIST_SEARCH_OUTER, true);
      }
      markedListSearchOuters = nextListSearchOuters;

      let listHeader: Element | null = list.querySelector(`#${ID_ACCOUNT}`)?.parentElement ?? null;
      if (!listHeader) {
        let cur: Element | null = list.querySelector('a[href="/messages/new/"]');
        while (cur && cur !== list && !cur.querySelector('h1')) cur = cur.parentElement;
        if (cur && cur !== list) listHeader = cur;
      }
      let nextHeaderParent: Element | null = null;
      const nextHeaderOuters = new Set<Element>();
      let nextHasAccount: Element | null = null;
      if (listHeader && list.contains(listHeader)) {
        markAttr(listHeader, 'list-header', win);
        const headerParent = listHeader.parentElement;
        if (headerParent && headerParent !== list && headerParent.tagName === 'DIV') {
          nextHeaderParent = headerParent;
        }
        const headerWrap = headerParent?.parentElement ?? null;
        if (
          headerWrap &&
          headerWrap !== list &&
          list.contains(headerWrap) &&
          !headerWrap.querySelector('[role="grid"]')
        ) {
          markAttr(headerWrap, 'list-header-wrap', win);
          if (headerWrap.querySelector(`#${ID_ACCOUNT}`)) {
            nextHasAccount = headerWrap;
          }
          for (let cur = headerWrap.parentElement; cur && cur !== list; cur = cur.parentElement) {
            if (cur.tagName !== 'DIV') continue;
            if (!cur.querySelector('input[type="search"]') && !cur.querySelector('[role="grid"]')) {
              nextHeaderOuters.add(cur);
            }
          }
        }
      }
      if (nextHeaderParent !== markedListHeaderParent) {
        setFlagAttr(markedListHeaderParent, ATTR_LIST_HEADER_PARENT, false);
        setFlagAttr(nextHeaderParent, ATTR_LIST_HEADER_PARENT, true);
        markedListHeaderParent = nextHeaderParent;
      } else if (nextHeaderParent) {
        setFlagAttr(nextHeaderParent, ATTR_LIST_HEADER_PARENT, true);
      }
      for (const prevOuter of markedListHeaderOuters) {
        if (!nextHeaderOuters.has(prevOuter)) setFlagAttr(prevOuter, ATTR_LIST_HEADER_OUTER, false);
      }
      for (const nextOuter of nextHeaderOuters) {
        setFlagAttr(nextOuter, ATTR_LIST_HEADER_OUTER, true);
      }
      markedListHeaderOuters = nextHeaderOuters;
      if (nextHasAccount !== markedHasAccount) {
        setFlagAttr(markedHasAccount, ATTR_HAS_ACCOUNT, false);
        setFlagAttr(nextHasAccount, ATTR_HAS_ACCOUNT, true);
        markedHasAccount = nextHasAccount;
      } else if (nextHasAccount) {
        setFlagAttr(nextHasAccount, ATTR_HAS_ACCOUNT, true);
      }

      const tablist = list.querySelector('[role="tablist"]');
      const tabsWrap = tablist?.parentElement?.parentElement?.parentElement ?? null;
      if (
        tabsWrap &&
        tabsWrap !== list &&
        list.contains(tabsWrap) &&
        !tabsWrap.querySelector('[role="grid"]') &&
        !tabsWrap.querySelector('h1')
      ) {
        markAttr(tabsWrap, 'list-tabs-wrap', win);
      }
    }
    if (themeActive) {
      if (list !== markedListMenuList || !(markedListMenu?.isConnected && list?.contains(markedListMenu))) {
        markedListMenu = markThemeListMenu(list, win);
        markedListMenuList = list ?? null;
      }
    }
    if (log && main && !(markedInfo?.isConnected && main.contains(markedInfo))) {
      const info = [...main.querySelectorAll('[role="button"][aria-expanded]')].find(
        (button) => !log.contains(button) && !composer?.contains(button) && !details?.contains(button),
      );
      if (info) {
        markedInfo = info;
        let header: Element = info;
        while (header.parentElement && !header.parentElement.contains(log)) header = header.parentElement;
        markAttr(header, 'chat-header', win);
        markAttr(info, 'info', win);
        if (themeActive) markThemeHeader(header, info, win);
      }
    }
    if (options?.hasMenu !== false) markReactions();
    syncSearch(list);
  };

  const setThemeActive = (active: boolean): void => {
    const wasActive = themeActive;
    themeActive = active;
    if (!active) {
      if (wasActive) {
        for (const el of doc.querySelectorAll(`[${ATTR_UI}]`)) {
          const name = el.getAttribute(ATTR_UI);
          if (name && THEME_UI_MARKS.has(name)) {
            unmarkAttr(el, name as UiMark, win);
            ownedComposerMarks.delete(el);
          }
        }
        ownedEditMarks.clear();
        markedListMenu = null;
        markedListMenuList = null;
        markedInfo = null;
        composerDirty = true;
      }
      return;
    }
    // Both false -> true and theme switches invalidate cached theme marks.
    markedInfo = null;
    markedListMenu = null;
    markedListMenuList = null;
    composerDirty = true;
  };

  doc.addEventListener(
    'input',
    (event) => {
      if (!(event.target instanceof ElementCtor)) return;
      if (isSearchInput(event.target)) {
        searchRetryFrames = 0;
        scheduleSearchSync();
      }
    },
    { capture: true, passive: true },
  );

  for (const [type, sync] of [
    [
      'focusin',
      () => {
        searchRetryFrames = 0;
        syncSearch();
      },
    ],
    ['focusout', scheduleSearchSync],
  ] as const) {
    doc.addEventListener(type, (event) => isSearchInput(event.target) && sync(), { capture: true, passive: true });
  }

  if (win && typeof win.addEventListener === 'function') {
    win.addEventListener(
      'resize',
      () => {
        if (
          markedSearchCard ||
          markedSearchOverlay ||
          observedSearchInput?.getAttribute('aria-expanded') === 'true'
        ) {
          scheduleSearchSync();
        }
      },
      { passive: true },
    );
  }

  return { markUi, markReactions, syncSearch, scheduleSearchSync, setThemeActive };
}
