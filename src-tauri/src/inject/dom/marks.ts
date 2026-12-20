import { ATTR_LIST_PANE, ATTR_UI, CSS_SEARCH_TOP, markAttr } from '../theme/contract.ts';

// Facebook's 16x16 filled-circle icons (cross, plus, pause) share the same
// outer circle path, so match into the inner X subpath for record-cancel.
const RECORD_CANCEL = 'M8 .5a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15zm2.78 4.72';

const COMPOSER_ICONS: ReadonlyArray<readonly [string, string]> = [
  ['M102 926.75 102 929', 'voice-clip'],
  ['M8 .5A3.5 3.5 0 0 0 4.5 4', 'voice-clip'],
  ['M7 4.25a1.25 1.25 0 1 1-2.5 0', 'attach'],
  ['M8.305 1h-.61c-1.368', 'sticker'],
  ['M7.695 1h.61c1.367', 'gif'],
  [RECORD_CANCEL, 'record-cancel'],
  ['M16.6915026,12.4744748', 'send'],
  ['M10 25.5v-15a1.5 1.5 0 012.17-1.34l15 7.5a1.5', 'record-play'],
  ['M99.825 918.322', 'attach'],
  ['M106.617 923.049', 'sticker'],
  ['M460.25 1079a', 'gif'],
  ['M210.5,405 C209.121', 'emoji'],
];

const THUMBS_UP = 'M16,9.1c';

const COMPOSER_MARKS = new Set([
  'composer',
  'composer-bar',
  ...COMPOSER_ICONS.map(([, name]) => name),
  'record-stop',
  'like',
  'send',
  'more-actions',
]);

const REPLY_MARKS = new Set(['reply-text', 'reply-title', 'reply-quote']);
const EDIT_MARKS = new Set([
  'edit-composer',
  'edit-bar',
  'edit-cancel',
  'edit-box',
  'edit-field',
  'edit-emoji',
  'edit-done',
]);

const mark = markAttr;

const aroundWithButton = (el: Element, log: Element): Element | null => {
  for (let box = el.parentElement; box && !box.contains(log); box = box.parentElement) {
    for (const button of box.querySelectorAll('[role="button"]')) {
      if (!el.contains(button)) return box;
    }
  }
  return null;
};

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
    mark(composer, 'composer');
    const bar = composer.previousElementSibling;
    mark(bar, 'composer-bar');
    const title = bar?.querySelector('h3')?.parentElement;
    if (title && title !== bar && title.parentElement !== bar) {
      mark(title.parentElement, 'reply-text');
      mark(title, 'reply-title');
      mark(title.nextElementSibling, 'reply-quote');
    }
    const field = [...composer.children].find((child) => child.querySelector('[role="textbox"]'));
    const buttons = [...composer.querySelectorAll('[role="button"]')];
    const pathOf = (button: Element): string => button.querySelector('svg path')?.getAttribute('d') ?? '';
    const recording = buttons.some((button) => pathOf(button).startsWith(RECORD_CANCEL));
    for (const button of buttons) {
      const path = pathOf(button);
      const icon = COMPOSER_ICONS.find(([start]) => path.startsWith(start))?.[1];
      const end = composer.lastElementChild?.tagName === 'SPAN' && composer.lastElementChild.contains(button);
      const like = button.querySelector('img') || path.startsWith(THUMBS_UP);
      if (icon) mark(button, icon);
      else if (!path && button.querySelector('svg')) mark(button, 'record-stop');
      else if (end) mark(button, like ? 'like' : 'send');
      else if (recording && !field?.contains(button)) mark(button, 'record-play');
      else if (!field?.contains(button)) mark(button, 'more-actions');
    }
  };

  const markEdit = (textbox: Element, log: Element | null | undefined): Element | null => {
    if (!log) return null;
    const field = aroundWithButton(textbox, log);
    const row = field && aroundWithButton(field, log);
    const panel = row && aroundWithButton(row, log);
    if (!panel || panel.children.length !== 2) return null;
    const box = [...panel.children].find((child) => child.contains(row));
    const bar = [...panel.children].find((child) => child !== box);
    mark(panel, 'edit-composer');
    mark(bar, 'edit-bar');
    mark(box, 'edit-box');
    mark(field, 'edit-field');
    for (const button of panel.querySelectorAll('[role="button"]')) {
      mark(button, field.contains(button) ? 'edit-emoji' : box?.contains(button) ? 'edit-done' : 'edit-cancel');
    }
    return panel;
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
      if (EDIT_MARKS.has(name)) kept = Boolean(edit?.contains(el));
      else if (name === 'composer') kept = el === composer;
      else if (name === 'composer-bar') kept = el === composer?.previousElementSibling;
      else if (REPLY_MARKS.has(name)) kept = Boolean(composer?.previousElementSibling?.contains(el));
      else if (COMPOSER_MARKS.has(name)) kept = Boolean(composer?.contains(el));
      if (!kept) el.removeAttribute(ATTR_UI);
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
    if (markedSearchCard?.getAttribute(ATTR_UI) === 'search-card') markedSearchCard.removeAttribute(ATTR_UI);
    markedSearchCard?.style?.removeProperty(CSS_SEARCH_TOP);
    if (markedSearchScroller?.getAttribute(ATTR_UI) === 'search-scroller') {
      markedSearchScroller.removeAttribute(ATTR_UI);
    }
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
      if (/^(?:auto|scroll)$/.test(getStyle(el).overflowY)) {
        scroller = el;
        break;
      }
    }
    const card = scroller?.parentElement ?? null;
    const overlay = card?.parentElement ?? null;
    if (!card || !overlay || overlay === doc.body || overlay === doc.documentElement) return null;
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
    mark(card, 'search-card');
    mark(scroller, 'search-scroller');
  };

  const markReactions = (): void => {
    for (const menu of doc.querySelectorAll('[role="menu"]')) {
      if (!menu.querySelector('[role="menuitemradio"] img[alt]')) continue;
      mark(menu, 'reactions');
      mark(menu.querySelector('[role="button"]'), 'more-emojis');
    }
  };

  const markUi = (
    main: Element | null | undefined,
    list: Element | null | undefined,
    log: Element | null | undefined,
    details: Element | null | undefined,
  ): void => {
    const textbox = main?.querySelector('[role="textbox"][contenteditable="true"]');
    const region = textbox?.closest('[role="region"]');
    const composer = region && !region.contains(log ?? null) ? region : null;
    if (composer) markComposer(composer);
    const edit = textbox && !composer ? markEdit(textbox, log) : null;
    unmarkOldComposer(main, composer, edit);
    mark(details, 'details');
    mark(list?.querySelector('[role="button"][aria-haspopup="menu"]:not([role="grid"] *)'), 'list-menu');
    if (log && main && !(markedInfo?.isConnected && main.contains(markedInfo))) {
      const info = [...main.querySelectorAll('[role="button"][aria-expanded]')].find(
        (button) => !log.contains(button) && !composer?.contains(button) && !details?.contains(button),
      );
      if (info) {
        markedInfo = info;
        mark(info, 'info');
        let header: Element = info;
        while (header.parentElement && !header.parentElement.contains(log)) header = header.parentElement;
        mark(header, 'chat-header');
        const buttons = [...header.querySelectorAll('[role="button"]')];
        const top = info.getBoundingClientRect().top;
        const calls = buttons
          .slice(0, buttons.indexOf(info))
          .filter((button) => button.querySelector('svg') && Math.abs(button.getBoundingClientRect().top - top) < 8)
          .slice(-2);
        if (calls.length === 2) {
          mark(calls[0], 'audio-call');
          mark(calls[1], 'video-call');
        }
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
