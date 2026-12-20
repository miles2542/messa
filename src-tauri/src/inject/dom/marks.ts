import {
  ATTR_LIST_PANE,
  ATTR_UI,
  CSS_SEARCH_TOP,
  bumpPerfStat,
  markAttr,
  unmarkAttr,
} from '../theme/contract.ts';
import {
  THEME_COMPOSER_MARKS,
  THEME_EDIT_MARKS,
  THEME_REPLY_MARKS,
  markThemeComposer,
  markThemeEdit,
  markThemeHeader,
  markThemeListMenu,
  markThemeReactions,
} from '../theme/marks.ts';

// Facebook's 16x16 filled-circle icons (cross, plus, pause) share the same
// outer circle path, so match into the inner X subpath for record-cancel.
const RECORD_CANCEL = 'M8 .5a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15zm2.78 4.72';

const isComposerChildMark = (name: string): boolean =>
  name === 'record-cancel' || THEME_COMPOSER_MARKS.has(name);

export interface MarkerEnv {
  doc?: Document;
  win?: Window;
  ElementCtor?: typeof Element;
  MutationObserverCtor?: typeof MutationObserver;
  requestAnimationFrameFn?: (cb: FrameRequestCallback) => number;
  getComputedStyleFn?: typeof getComputedStyle;
  getInnerHeight?: () => number;
}

export interface MarkerHandle {
  markUi: (
    main: Element | null | undefined,
    list: Element | null | undefined,
    log: Element | null | undefined,
    details: Element | null | undefined,
  ) => void;
  markReactions: () => void;
  syncSearch: (list?: Element | null) => void;
  scheduleSearchSync: () => number;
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

  const markComposer = (composer: Element): void => {
    markAttr(composer, 'composer', win);
    markAttr(composer.previousElementSibling, 'composer-bar', win);
    const recordCancelButtons = new Set<Element>();
    for (const button of composer.querySelectorAll('[role="button"]')) {
      const path = button.querySelector('svg path')?.getAttribute('d') ?? '';
      if (path.startsWith(RECORD_CANCEL)) {
        recordCancelButtons.add(button);
        markAttr(button, 'record-cancel', win);
      }
    }
    markThemeComposer(composer, {
      isRecording: recordCancelButtons.size > 0,
      isRecordCancel: (button) => recordCancelButtons.has(button),
      win,
    });
  };

  const unmarkOldComposer = (
    main: Element | null | undefined,
    composer: Element | null,
    edit: Element | null,
  ): void => {
    for (const el of main?.querySelectorAll(`[${ATTR_UI}]`) ?? []) {
      const name = el.getAttribute(ATTR_UI);
      if (!name) continue;
      let kept = true;
      if (THEME_EDIT_MARKS.has(name)) kept = Boolean(edit?.contains(el));
      else if (name === 'composer') kept = el === composer;
      else if (name === 'composer-bar') kept = el === composer?.previousElementSibling;
      else if (THEME_REPLY_MARKS.has(name)) kept = Boolean(composer?.previousElementSibling?.contains(el));
      else if (isComposerChildMark(name)) kept = Boolean(composer?.contains(el));
      if (!kept) unmarkAttr(el, undefined, win);
    }
  };

  let markedInfo: Element | null = null;
  let markedSearchCard: HTMLElement | null = null;
  let markedSearchScroller: HTMLElement | null = null;
  let markedSearchOverlay: HTMLElement | null = null;
  let observedSearchInput: Element | null = null;
  let searchTopValue = '';
  let searchFrame = 0;
  let searchRetryFrames = 0;

  const observe = (fn: MutationCallback): MutationObserver | null =>
    ObserverCtor ? new ObserverCtor(fn) : null;

  const searchInputObserver = observe(() => syncSearch());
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
          attributeFilter: ['aria-controls', 'aria-expanded'],
        });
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
      markThemeReactions(menu, win);
    }
  };

  const markUi = (
    main: Element | null | undefined,
    list: Element | null | undefined,
    log: Element | null | undefined,
    details: Element | null | undefined,
  ): void => {
    bumpPerfStat('coreMarkRuns', win);
    const textbox = main?.querySelector('[role="textbox"][contenteditable="true"]');
    const region = textbox?.closest('[role="region"]');
    const composer = region && !region.contains(log ?? null) ? region : null;
    if (composer) markComposer(composer);
    const edit = textbox && !composer ? markThemeEdit(textbox, log, win) : null;
    unmarkOldComposer(main, composer, edit);
    markAttr(details, 'details', win);
    markThemeListMenu(list, win);
    if (log && main && !(markedInfo?.isConnected && main.contains(markedInfo))) {
      const info = [...main.querySelectorAll('[role="button"][aria-expanded]')].find(
        (button) => !log.contains(button) && !composer?.contains(button) && !details?.contains(button),
      );
      if (info) {
        markedInfo = info;
        let header: Element = info;
        while (header.parentElement && !header.parentElement.contains(log)) header = header.parentElement;
        markAttr(header, 'chat-header', win);
        markThemeHeader(header, info, win);
      }
    }
    markReactions();
    syncSearch(list);
  };

  let typedFrame = 0;
  doc.addEventListener(
    'input',
    (event) => {
      if (!(event.target instanceof ElementCtor)) return;
      const composer = event.target.closest(`[${ATTR_UI}="composer"]`);
      if (composer && !typedFrame) {
        typedFrame = rAF(() => {
          typedFrame = 0;
          markComposer(composer);
        });
      }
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

  return { markUi, markReactions, syncSearch, scheduleSearchSync };
}
