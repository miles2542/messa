import type { AccountInfo } from '../facebook/account.ts';
import type { Runtime } from '../runtime.ts';
import {
  ATTR_ACTIONS_OPEN,
  ATTR_ACTIVE_MSG,
  ATTR_CHATS,
  ATTR_HIDE_SIDEBAR_TOGGLE,
  ATTR_HOVER,
  ATTR_MEDIA,
  ATTR_REACTED,
  ATTR_RESTED,
  ATTR_SIDEBAR_COLLAPSED,
  ATTR_WINDOW_HOVER,
  CSS_BUTTONS,
  CSS_HOVER_LEFT,
  CSS_HOVER_TOP,
  CSS_QUICK_REACTIONS,
  CSS_SEARCH_BOX,
  CSS_WINDOW_BUTTONS,
  CSS_WINDOW_HOVER_LEFT,
  CSS_WINDOW_HOVER_TOP,
  ID_SEARCH_BOX,
  bumpPerfStat,
} from './contract.ts';
import { MESSAGE_ACTION_ICONS, markThemeMessageActions } from './marks.ts';

export interface ThemeHooksDeps {
  onSearch: () => void;
  getCurrentAccount: () => AccountInfo | null;
  openAccountMenuAt: (x: number, y: number) => void;
  onScheduleSearchSync: () => void;
  onToggleSidebar?: () => void;
}

export interface ThemeHooksHandle {
  setActive: (active: boolean) => void;
  syncSearchBox: (placeholder?: string) => void;
}

const MAX_EMOJI_PICTURES = 200;
const REACT_ICONS = MESSAGE_ACTION_ICONS[0]!.prefixes;
const REST_MS = 150;
const REST_PX = 4;

interface ButtonSpec {
  name: string;
  left: number;
  top: number;
  size: number;
}

interface ThemeButton {
  name: string;
  left: number;
  top: number;
  relLeft: number;
  relTop: number;
  size: number;
}

interface CachedListEntry {
  specs: ButtonSpec[];
  rect: DOMRect | null;
}

const parseButtonSpecs = (raw: string): ButtonSpec[] => {
  const value = raw.trim();
  if (!value || value === 'none') return [];
  const specs: ButtonSpec[] = [];
  for (const part of value.split(',')) {
    const [name, leftStr, topStr, sizeStr] = part.trim().replace(/"/g, '').split(/\s+/);
    const left = Number(leftStr);
    const top = Number(topStr);
    const size = Number(sizeStr);
    if (!name || !(size > 0) || !Number.isFinite(left) || !Number.isFinite(top)) continue;
    specs.push({ name, left, top, size });
  }
  return specs;
};

const parseQuickReactions = (raw: string): string[] =>
  raw
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((emoji) => /^[0-9a-f_]+$/.test(emoji));

const EMOJI_PICTURES = new Map<string, string>(
  Object.entries({
    '1f44d': 't55',
    '2764': 'tf3',
    '1f606': 't2d',
    '1f62e': 't1a',
    '1f622': 't67',
    '1f621': 'te6',
  }).map(([emoji, sum]) => [emoji, `https://static.xx.fbcdn.net/images/emoji.php/v9/${sum}/2/32/${emoji}.png`]),
);

const emojiName = (text: string | null | undefined): string =>
  [...(text ?? '')]
    .map((c) => c.codePointAt(0)!.toString(16))
    .filter((c) => c !== 'fe0f')
    .join('_');

export function installThemeHooks(rt: Runtime, deps: ThemeHooksDeps): ThemeHooksHandle {
  const { win, doc } = rt;

  const getStyle = (el: Element): CSSStyleDeclaration =>
    typeof win.getComputedStyle === 'function' ? win.getComputedStyle(el) : getComputedStyle(el);
  const MutationObserverImpl: typeof MutationObserver | undefined =
    (win as unknown as { MutationObserver?: typeof MutationObserver }).MutationObserver ??
    (typeof MutationObserver === 'function' ? MutationObserver : undefined);
  const ResizeObserverImpl: typeof ResizeObserver | undefined =
    (win as unknown as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver ??
    (typeof ResizeObserver === 'function' ? ResizeObserver : undefined);

  const emojiPictures = new Map<string, string>(EMOJI_PICTURES);
  const learnEmoji = (root: Element): void => {
    for (const img of root.querySelectorAll('img[src*="/images/emoji.php/"]')) {
      const src = img.getAttribute('src');
      const emoji = src?.match(/\/([0-9a-f_]+)\.png/)?.[1];
      if (!emoji || !src) continue;
      const key = emoji.replace(/_fe0f/g, '');
      emojiPictures.set(key, src);
      while (emojiPictures.size > MAX_EMOJI_PICTURES) {
        const oldest = emojiPictures.keys().next().value;
        if (oldest === undefined) break;
        emojiPictures.delete(oldest);
      }
    }
  };

  let active = false;
  let activation: AbortController | null = null;
  let rootObserver: MutationObserver | null = null;
  let bodyObserver: MutationObserver | null = null;
  let listResizeObserver: ResizeObserver | null = null;
  let observedResizeList: HTMLElement | null = null;

  let listCache = new WeakMap<Element, CachedListEntry>();
  let windowButtonSpecs: ButtonSpec[] = [];
  let quickReactionSpecs: string[] = [];
  let searchBoxEnabled = false;
  let viewportW = win.innerWidth || 0;
  let viewportH = win.innerHeight || 0;

  let hoveredList: HTMLElement | null = null;
  let litNav: { el: HTMLElement; name: string; relLeft: number; relTop: number } | null = null;
  let litWindow: { name: string; left: number; top: number } | null = null;
  let moveFrame = 0;
  let pendingMove: { target: EventTarget | null; x: number; y: number } | null = null;

  let lastQuickReactionRow: Element | null = null;
  let quickReactionTimers: ReturnType<typeof rt.setTimeout>[] = [];
  let activeActionRow: Element | null = null;
  let activeMsgWrap: Element | null = null;
  let activeActionsObserver: MutationObserver | null = null;
  const heldOpenRows = new Set<Element>();
  let rest: { toolbar: Element | null; x: number; y: number; timer: ReturnType<typeof rt.setTimeout> | 0 } = {
    toolbar: null,
    x: 0,
    y: 0,
    timer: 0,
  };

  const clearRestTimer = (): void => {
    if (rest.timer) rt.clearTimeout(rest.timer);
    rest = { toolbar: null, x: 0, y: 0, timer: 0 };
  };

  const cancelQuickReactionTimers = (): void => {
    for (const id of quickReactionTimers) rt.clearTimeout(id);
    quickReactionTimers = [];
  };

  const clearQuickReactionsDom = (): void => {
    for (const group of doc.querySelectorAll('.fmess-quick-reactions')) group.remove();
  };

  const unlightNav = (el?: HTMLElement | null): void => {
    const target = el ?? litNav?.el ?? null;
    if (!target) {
      litNav = null;
      return;
    }
    target.style.removeProperty(CSS_HOVER_LEFT);
    target.style.removeProperty(CSS_HOVER_TOP);
    target.style.removeProperty('cursor');
    target.removeAttribute(ATTR_HOVER);
    if (litNav?.el === target) litNav = null;
  };

  const unlightWindow = (): void => {
    if (!litWindow) return;
    litWindow = null;
    const root = doc.documentElement;
    if (!root) return;
    root.style.removeProperty(CSS_WINDOW_HOVER_LEFT);
    root.style.removeProperty(CSS_WINDOW_HOVER_TOP);
    root.style.removeProperty('cursor');
    root.removeAttribute(ATTR_WINDOW_HOVER);
  };

  const disconnectBodyObserver = (): void => {
    bodyObserver?.disconnect();
    bodyObserver = null;
  };

  const syncSearchBox = (placeholderOverride?: string): void => {
    if (!active) return;
    const existing = doc.getElementById(ID_SEARCH_BOX);
    if (!searchBoxEnabled) {
      disconnectBodyObserver();
      existing?.remove();
      return;
    }
    if (!doc.body) {
      if (!bodyObserver && MutationObserverImpl && doc.documentElement) {
        bodyObserver = new MutationObserverImpl(() => {
          if (!doc.body) return;
          disconnectBodyObserver();
          syncSearchBox();
        });
        bodyObserver.observe(doc.documentElement, { childList: true });
      }
      return;
    }
    disconnectBodyObserver();
    let box = existing;
    if (!box) {
      box = doc.createElement('div');
      box.id = ID_SEARCH_BOX;
      box.setAttribute('role', 'button');
      box.tabIndex = 0;
      box.addEventListener('mousedown', (event) => event.preventDefault());
      box.addEventListener('click', () => deps.onSearch());
      doc.body.append(box);
    }
    const placeholder =
      placeholderOverride !== undefined
        ? placeholderOverride
        : (doc.querySelector<HTMLInputElement>('[role="navigation"] input[type="search"]')?.placeholder ?? '');
    if (box.textContent !== placeholder) box.textContent = placeholder;
  };

  const refreshThemeConfig = (clearHover = true): void => {
    const root = doc.documentElement;
    listCache = new WeakMap();
    if (clearHover) {
      unlightNav();
      unlightWindow();
    }
    if (!root) {
      windowButtonSpecs = [];
      quickReactionSpecs = [];
      searchBoxEnabled = false;
      return;
    }
    const style = getStyle(root);
    bumpPerfStat('themeHookStyleReads', win);
    windowButtonSpecs = parseButtonSpecs(style.getPropertyValue(CSS_WINDOW_BUTTONS));
    bumpPerfStat('themeHookStyleReads', win);
    searchBoxEnabled = style.getPropertyValue(CSS_SEARCH_BOX).trim() === '1';
    bumpPerfStat('themeHookStyleReads', win);
    const nextReactions = parseQuickReactions(style.getPropertyValue(CSS_QUICK_REACTIONS));
    if (nextReactions.join() !== quickReactionSpecs.join()) {
      clearQuickReactionsDom();
    }
    quickReactionSpecs = nextReactions;
    viewportW = win.innerWidth || viewportW;
    viewportH = win.innerHeight || viewportH;
    syncSearchBox();
  };

  const getListEntry = (list: Element): CachedListEntry => {
    let entry = listCache.get(list);
    if (!entry) {
      bumpPerfStat('themeHookStyleReads', win);
      const specs = parseButtonSpecs(getStyle(list).getPropertyValue(CSS_BUTTONS));
      entry = { specs, rect: null };
      listCache.set(list, entry);
    }
    return entry;
  };

  const themeButtonAt = (list: Element, x: number, y: number, refreshRect: boolean): ThemeButton | null => {
    const entry = getListEntry(list);
    if (!entry.specs.length) return null;
    if (refreshRect || !entry.rect) {
      bumpPerfStat('geometryReads', win);
      entry.rect = list.getBoundingClientRect();
    }
    const box = entry.rect;
    for (const spec of entry.specs) {
      const relLeft = spec.left;
      const relTop = spec.top < 0 ? box.height + spec.top - spec.size : spec.top;
      const absLeft = box.left + relLeft;
      const absTop = spec.top < 0 ? box.bottom + spec.top - spec.size : box.top + spec.top;
      if (x >= absLeft && x <= absLeft + spec.size && y >= absTop && y <= absTop + spec.size) {
        return { name: spec.name, left: absLeft, top: absTop, relLeft, relTop, size: spec.size };
      }
    }
    return null;
  };

  const windowButtonAt = (x: number, y: number): ThemeButton | null => {
    if (!windowButtonSpecs.length) return null;
    const hideSidebarBtn = Boolean(doc.documentElement?.hasAttribute(ATTR_HIDE_SIDEBAR_TOGGLE));
    const width = viewportW || win.innerWidth;
    const height = viewportH || win.innerHeight;
    for (const spec of windowButtonSpecs) {
      if (hideSidebarBtn && spec.name === 'sidebar') continue;
      const left = spec.left < 0 ? width + spec.left - spec.size : spec.left;
      const top = spec.top < 0 ? height + spec.top - spec.size : spec.top;
      if (x >= left && x <= left + spec.size && y >= top && y <= top + spec.size) {
        return { name: spec.name, left, top, relLeft: left, relTop: top, size: spec.size };
      }
    }
    return null;
  };

  const toggleSidebar = (): void => {
    if (deps.onToggleSidebar) {
      deps.onToggleSidebar();
    } else {
      doc.documentElement.toggleAttribute(ATTR_SIDEBAR_COLLAPSED);
    }
    refreshThemeConfig(true);
    deps.onScheduleSearchSync();
  };

  const observeListResize = (list: HTMLElement | null): void => {
    if (list === observedResizeList) return;
    if (listResizeObserver && observedResizeList) {
      listResizeObserver.unobserve(observedResizeList);
    }
    observedResizeList = list;
    if (list && listResizeObserver) {
      listResizeObserver.observe(list);
    }
  };

  const processMouseMove = (): void => {
    moveFrame = 0;
    const move = pendingMove;
    pendingMove = null;
    if (!active || !move) return;
    const { target, x, y } = move;

    const list = target instanceof Element ? target.closest<HTMLElement>('[role="navigation"]') : null;
    if (hoveredList && hoveredList !== list) {
      if (litNav?.el === hoveredList) unlightNav(hoveredList);
      hoveredList = null;
      observeListResize(null);
    }
    if (list) {
      const entering = hoveredList !== list;
      hoveredList = list;
      if (entering) {
        const entry = listCache.get(list);
        if (entry) entry.rect = null;
        observeListResize(list);
      }
      const button = themeButtonAt(list, x, y, false);
      if (!button) {
        if (litNav) unlightNav();
      } else if (
        !litNav ||
        litNav.el !== list ||
        litNav.name !== button.name ||
        litNav.relLeft !== button.relLeft ||
        litNav.relTop !== button.relTop
      ) {
        if (litNav && litNav.el !== list) unlightNav(litNav.el);
        list.style.setProperty(CSS_HOVER_LEFT, `${button.relLeft}px`);
        list.style.setProperty(CSS_HOVER_TOP, `${button.relTop}px`);
        list.style.cursor = 'pointer';
        if (list.getAttribute(ATTR_HOVER) !== button.name) list.setAttribute(ATTR_HOVER, button.name);
        litNav = { el: list, name: button.name, relLeft: button.relLeft, relTop: button.relTop };
      }
    } else if (litNav) {
      unlightNav();
    }

    const winBtn = windowButtonAt(x, y);
    if (!winBtn) {
      unlightWindow();
    } else if (
      !litWindow ||
      litWindow.name !== winBtn.name ||
      litWindow.left !== winBtn.left ||
      litWindow.top !== winBtn.top
    ) {
      const root = doc.documentElement;
      root.style.setProperty(CSS_WINDOW_HOVER_LEFT, `${winBtn.left}px`);
      root.style.setProperty(CSS_WINDOW_HOVER_TOP, `${winBtn.top}px`);
      root.setAttribute(ATTR_WINDOW_HOVER, winBtn.name);
      root.style.cursor = 'pointer';
      litWindow = { name: winBtn.name, left: winBtn.left, top: winBtn.top };
    }
  };

  const reactButton = (row: Element): HTMLElement | undefined =>
    [...row.querySelectorAll<HTMLElement>('[role="toolbar"] [role="button"]')].find((button) => {
      const path = button.querySelector('svg path')?.getAttribute('d') ?? '';
      return REACT_ICONS.some((start) => path.startsWith(start));
    });

  const hasFocusVisibleInside = (el: Element): boolean => {
    const focused = doc.activeElement;
    if (!focused || !el.contains(focused)) return false;
    try {
      return Boolean(focused.matches?.(':focus-visible'));
    } catch {
      return false;
    }
  };

  const pruneHeldOpenRows = (): void => {
    for (const row of heldOpenRows) {
      const tb = row.isConnected ? row.querySelector('[role="toolbar"]') : null;
      if (!tb || (!tb.querySelector('[aria-expanded="true"]') && !hasFocusVisibleInside(tb))) {
        row.removeAttribute(ATTR_ACTIONS_OPEN);
        heldOpenRows.delete(row);
      }
    }
  };

  const findActiveMsgWrap = (row: Element): Element | null => {
    const article = row.closest?.('[role="article"]');
    const none = article?.parentElement?.getAttribute?.('role') === 'none' ? article.parentElement : null;
    const inner = none?.parentElement?.tagName === 'DIV' ? none.parentElement : null;
    const outer = inner?.parentElement?.tagName === 'DIV' ? inner.parentElement : null;
    return outer?.closest?.('[role="log"]') ? outer : null;
  };

  const setActiveMsgWrap = (next: Element | null): void => {
    if (next === activeMsgWrap) return;
    activeMsgWrap?.removeAttribute(ATTR_ACTIVE_MSG);
    activeMsgWrap = next;
    activeMsgWrap?.setAttribute(ATTR_ACTIVE_MSG, '');
  };

  const disconnectActiveActions = (keepIfOpen = false): void => {
    if (keepIfOpen && activeActionRow) {
      const tb = activeActionRow.querySelector('[role="toolbar"]');
      if (tb && (tb.querySelector('[aria-expanded="true"]') || hasFocusVisibleInside(tb))) {
        heldOpenRows.add(activeActionRow);
        return;
      }
    }
    activeActionsObserver?.disconnect();
    activeActionsObserver = null;
    if (activeActionRow) {
      activeActionRow.removeAttribute(ATTR_ACTIONS_OPEN);
      heldOpenRows.delete(activeActionRow);
      activeActionRow = null;
    }
    setActiveMsgWrap(null);
  };

  const syncActiveActions = (row: Element, injectQuick = true): boolean => {
    const toolbar = row.querySelector('[role="toolbar"]');
    if (!toolbar) {
      if (row === activeActionRow) {
        row.removeAttribute(ATTR_ACTIONS_OPEN);
        heldOpenRows.delete(row);
        setActiveMsgWrap(null);
      }
      return false;
    }
    const { group, reactButton: foundReact, hasOpenMenu } = markThemeMessageActions(toolbar, win);
    if (!group) {
      if (row === activeActionRow) {
        row.removeAttribute(ATTR_ACTIONS_OPEN);
        heldOpenRows.delete(row);
        setActiveMsgWrap(null);
      }
      return false;
    }
    if (row === activeActionRow) {
      setActiveMsgWrap(findActiveMsgWrap(row));
      if (hasOpenMenu || hasFocusVisibleInside(toolbar)) {
        if (!row.hasAttribute(ATTR_ACTIONS_OPEN)) row.setAttribute(ATTR_ACTIONS_OPEN, '');
        heldOpenRows.add(row);
      } else if (row.hasAttribute(ATTR_ACTIONS_OPEN)) {
        row.removeAttribute(ATTR_ACTIONS_OPEN);
        heldOpenRows.delete(row);
      }
    }
    if (injectQuick && quickReactionSpecs.length && foundReact) {
      addQuickReactions(row, foundReact);
    }
    return true;
  };

  const watchActiveActionRow = (row: Element): void => {
    pruneHeldOpenRows();
    if (row === activeActionRow) {
      syncActiveActions(row);
      return;
    }
    if (activeActionRow) {
      activeActionsObserver?.disconnect();
      activeActionsObserver = null;
      const prevToolbar = activeActionRow.querySelector('[role="toolbar"]');
      if (prevToolbar && (prevToolbar.querySelector('[aria-expanded="true"]') || hasFocusVisibleInside(prevToolbar))) {
        heldOpenRows.add(activeActionRow);
      } else {
        activeActionRow.removeAttribute(ATTR_ACTIONS_OPEN);
        heldOpenRows.delete(activeActionRow);
      }
      setActiveMsgWrap(null);
    }
    activeActionRow = row;
    syncActiveActions(row);
    if (MutationObserverImpl) {
      activeActionsObserver = new MutationObserverImpl(() => {
        if (!active || activeActionRow !== row) return;
        syncActiveActions(row);
      });
      activeActionsObserver.observe(row, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['aria-expanded', 'd'],
      });
    }
  };

  const addQuickReactions = (row: Element, prefoundReact?: HTMLElement): boolean => {
    if (!quickReactionSpecs.length) return false;
    const react = prefoundReact ?? reactButton(row);
    if (!react) return false;
    let item: Element = react;
    while (item.parentElement && item.parentElement.querySelectorAll('[role="button"]').length === 1) {
      item = item.parentElement;
    }
    const actions = item.parentElement;
    if (!actions) return false;
    if (actions.querySelector(':scope > .fmess-quick-reactions')) return true;
    learnEmoji(row);
    const group = doc.createElement('div');
    group.className = 'fmess-quick-reactions';
    group.setAttribute('role', 'group');
    for (const emoji of quickReactionSpecs) {
      const button = doc.createElement('div');
      button.className = 'fmess-quick-reaction';
      button.setAttribute('role', 'button');
      button.setAttribute('tabindex', '0');
      button.dataset.emoji = emoji;
      const text = String.fromCodePoint(...emoji.split('_').map((c) => parseInt(c, 16)));
      button.setAttribute('aria-label', text);
      const url = emojiPictures.get(emoji);
      if (url) {
        const img = doc.createElement('img');
        img.src = url;
        img.alt = text;
        img.draggable = false;
        button.append(img);
      } else {
        button.textContent = text;
      }
      group.append(button);
    }
    actions.prepend(group);
    return true;
  };

  const pickReaction = async (row: Element, emoji: string | undefined): Promise<void> => {
    reactButton(row)?.click();
    const picker = await rt.waitFor(
      () => [...doc.querySelectorAll('[role="menu"]')].find((menu) => menu.querySelector('[role="menuitemradio"] img[alt]')),
      1500,
    );
    if (!picker) return;
    learnEmoji(picker);
    const choice = [...picker.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
      (option) => emojiName(option.querySelector('img')?.getAttribute('alt')) === emoji,
    );
    if (choice) choice.click();
    else {
      doc.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
    }
  };

  const onWindowButton = (event: MouseEvent): ThemeButton | null => {
    const button = windowButtonAt(event.clientX, event.clientY);
    if (!button) return null;
    event.preventDefault();
    event.stopImmediatePropagation();
    return button;
  };

  const activate = (): void => {
    const controller = new AbortController();
    activation = controller;
    const { signal } = controller;

    if (ResizeObserverImpl) {
      listResizeObserver = new ResizeObserverImpl((entries) => {
        for (const entry of entries) {
          const cached = listCache.get(entry.target);
          if (cached) cached.rect = null;
        }
      });
    }

    if (MutationObserverImpl && doc.documentElement) {
      rootObserver = new MutationObserverImpl(() => {
        if (!active) return;
        refreshThemeConfig(true);
      });
      rootObserver.observe(doc.documentElement, {
        attributes: true,
        attributeFilter: [ATTR_SIDEBAR_COLLAPSED, ATTR_CHATS, ATTR_MEDIA],
      });
    }

    doc.addEventListener(
      'mousemove',
      (event) => {
        pendingMove = { target: event.target, x: event.clientX, y: event.clientY };
        if (!moveFrame) moveFrame = rt.requestAnimationFrame(processMouseMove);
      },
      { passive: true, signal },
    );

    doc.addEventListener(
      'mouseout',
      (event) => {
        const target = event.target;
        const related = event.relatedTarget;
        if (hoveredList && target instanceof Element && hoveredList.contains(target)) {
          if (!(related instanceof Element) || !hoveredList.contains(related)) {
            if (pendingMove?.target instanceof Element && hoveredList.contains(pendingMove.target)) {
              pendingMove = null;
            }
            if (litNav?.el === hoveredList) unlightNav(hoveredList);
            hoveredList = null;
            observeListResize(null);
          }
        }
        if (lastQuickReactionRow && target instanceof Element && lastQuickReactionRow.contains(target)) {
          if (!(related instanceof Element) || !lastQuickReactionRow.contains(related)) {
            cancelQuickReactionTimers();
            lastQuickReactionRow = null;
          }
        }
        if (activeActionRow && target instanceof Element && activeActionRow.contains(target)) {
          if (!(related instanceof Element) || !activeActionRow.contains(related)) {
            disconnectActiveActions(true);
          }
        }
      },
      { capture: true, passive: true, signal },
    );

    doc.documentElement?.addEventListener(
      'mouseleave',
      () => {
        if (moveFrame) {
          rt.cancelAnimationFrame(moveFrame);
          moveFrame = 0;
        }
        pendingMove = null;
        unlightNav();
        unlightWindow();
        hoveredList = null;
        observeListResize(null);
        cancelQuickReactionTimers();
        lastQuickReactionRow = null;
        disconnectActiveActions(true);
      },
      { passive: true, signal },
    );

    doc.addEventListener(
      'click',
      (event) => {
        const list = event.target instanceof Element ? event.target.closest('[role="navigation"]') : null;
        const button = list && themeButtonAt(list, event.clientX, event.clientY, true);
        if (!button || !['account', 'settings'].includes(button.name)) return;
        event.preventDefault();
        event.stopPropagation();
        if (button.name === 'settings') rt.invoke('open_settings').catch(() => {});
        else deps.openAccountMenuAt(button.left + button.size + 6, button.top);
      },
      { capture: true, signal },
    );

    win.addEventListener('mousedown', onWindowButton, { capture: true, signal });
    win.addEventListener('mouseup', onWindowButton, { capture: true, signal });
    win.addEventListener(
      'click',
      (event) => {
        const button = onWindowButton(event);
        if (button?.name === 'settings') rt.invoke('open_settings').catch(() => {});
        else if (button?.name === 'sidebar') toggleSidebar();
        else if (button?.name === 'account') {
          deps.openAccountMenuAt(
            Math.max(0, Math.min(button.left, (viewportW || win.innerWidth) - 276)),
            button.top + button.size + 4,
          );
        }
      },
      { capture: true, signal },
    );

    win.addEventListener(
      'resize',
      () => {
        viewportW = win.innerWidth || viewportW;
        viewportH = win.innerHeight || viewportH;
        listCache = new WeakMap();
        unlightNav();
        unlightWindow();
      },
      { passive: true, signal },
    );

    doc.addEventListener(
      'mouseover',
      (event) => {
        const row =
          event.target instanceof Element ? event.target.closest('[role="main"] [data-scope="messages_table"]') : null;
        if (!row) {
          if (lastQuickReactionRow) {
            cancelQuickReactionTimers();
            lastQuickReactionRow = null;
          }
          if (activeActionRow) disconnectActiveActions(true);
          return;
        }
        watchActiveActionRow(row);
        if (!quickReactionSpecs.length) return;
        if (row === lastQuickReactionRow) return;
        cancelQuickReactionTimers();
        lastQuickReactionRow = row;
        if (addQuickReactions(row)) return;
        for (const ms of [120, 400]) {
          const timer = rt.setTimeout(() => {
            if (active && lastQuickReactionRow === row) {
              syncActiveActions(row, false);
              if (addQuickReactions(row)) cancelQuickReactionTimers();
            }
          }, ms);
          quickReactionTimers.push(timer);
        }
      },
      { capture: true, passive: true, signal },
    );

    doc.addEventListener(
      'focusin',
      (event) => {
        const row =
          event.target instanceof Element ? event.target.closest('[role="main"] [data-scope="messages_table"]') : null;
        if (!row) return;
        watchActiveActionRow(row);
      },
      { capture: true, passive: true, signal },
    );

    doc.addEventListener(
      'focusout',
      (event) => {
        const row =
          event.target instanceof Element ? event.target.closest('[role="main"] [data-scope="messages_table"]') : null;
        if (!row && !heldOpenRows.size) return;
        rt.setTimeout(() => {
          if (!active) return;
          pruneHeldOpenRows();
          if (row && row.isConnected) {
            const tb = row.querySelector('[role="toolbar"]');
            if (!tb || (!tb.querySelector('[aria-expanded="true"]') && !hasFocusVisibleInside(tb))) {
              row.removeAttribute(ATTR_ACTIONS_OPEN);
              heldOpenRows.delete(row);
            }
          }
        }, 0);
      },
      { capture: true, passive: true, signal },
    );

    // A theme's hover card may keep the messages behind it from the pointer, so
    // it can be reached (the Teams look's bridge: a strip across the chat). Text
    // under that strip couldn't be selected. The way to the card is one move,
    // while a press on text comes after the pointer has stopped: once it rests
    // in the card's box but on none of its buttons, the card's toolbar carries
    // data-fmess-rested, for the theme to let the pointer through. It is on the
    // toolbar, which goes when Messenger moves the actions to the message now
    // under the pointer.
    doc.addEventListener(
      'mousemove',
      (event) => {
        const over = event.target instanceof Element ? event.target : null;
        const toolbar = over?.closest('[role="main"] [data-scope="messages_table"] [role="toolbar"]') ?? null;
        const onButton = Boolean(toolbar && over?.closest('[role="button"]'));
        if (onButton && toolbar) toolbar.removeAttribute(ATTR_RESTED);
        const waits = toolbar && !onButton && !event.buttons ? toolbar : null;
        // A hand that holds still still shakes a little.
        if (waits && waits === rest.toolbar && Math.hypot(event.clientX - rest.x, event.clientY - rest.y) < REST_PX) {
          return;
        }
        clearRestTimer();
        rest = {
          toolbar: waits,
          x: event.clientX,
          y: event.clientY,
          timer: waits ? rt.setTimeout(() => waits.setAttribute(ATTR_RESTED, ''), REST_MS) : 0,
        };
      },
      { capture: true, passive: true, signal },
    );

    doc.addEventListener(
      'keydown',
      (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        const button =
          event.target instanceof Element
            ? event.target.closest<HTMLElement>(`#${ID_SEARCH_BOX}, .fmess-quick-reaction`)
            : null;
        if (!button) return;
        event.preventDefault();
        button.click();
      },
      { capture: true, signal },
    );

    doc.addEventListener(
      'click',
      (event) => {
        const button = event.target instanceof Element ? event.target.closest<HTMLElement>('.fmess-quick-reaction') : null;
        const row = button?.closest('[data-scope="messages_table"]');
        if (!row || !button) return;
        event.preventDefault();
        event.stopPropagation();
        pickReaction(row, button.dataset.emoji).catch(() => {});
        row.setAttribute(ATTR_REACTED, '');
        row.addEventListener('mouseleave', () => row.removeAttribute(ATTR_REACTED), { once: true });
      },
      { capture: true, signal },
    );

    refreshThemeConfig(true);
  };

  const deactivate = (): void => {
    activation?.abort();
    activation = null;
    if (moveFrame) {
      rt.cancelAnimationFrame(moveFrame);
      moveFrame = 0;
    }
    pendingMove = null;
    cancelQuickReactionTimers();
    lastQuickReactionRow = null;
    disconnectActiveActions(false);
    for (const row of heldOpenRows) row.removeAttribute(ATTR_ACTIONS_OPEN);
    heldOpenRows.clear();
    for (const el of doc.querySelectorAll(`[${ATTR_ACTIVE_MSG}]`)) el.removeAttribute(ATTR_ACTIVE_MSG);
    for (const el of doc.querySelectorAll(`[${ATTR_ACTIONS_OPEN}]`)) el.removeAttribute(ATTR_ACTIONS_OPEN);
    clearRestTimer();
    for (const el of doc.querySelectorAll(`[${ATTR_RESTED}]`)) el.removeAttribute(ATTR_RESTED);
    rootObserver?.disconnect();
    rootObserver = null;
    disconnectBodyObserver();
    listResizeObserver?.disconnect();
    listResizeObserver = null;
    observedResizeList = null;

    unlightNav();
    if (hoveredList) {
      unlightNav(hoveredList);
      hoveredList = null;
    }
    for (const el of doc.querySelectorAll<HTMLElement>(`[${ATTR_HOVER}]`)) {
      unlightNav(el);
    }
    unlightWindow();
    const root = doc.documentElement;
    if (root && root.hasAttribute(ATTR_WINDOW_HOVER)) {
      root.style.removeProperty(CSS_WINDOW_HOVER_LEFT);
      root.style.removeProperty(CSS_WINDOW_HOVER_TOP);
      root.style.removeProperty('cursor');
      root.removeAttribute(ATTR_WINDOW_HOVER);
    }
    doc.getElementById(ID_SEARCH_BOX)?.remove();
    clearQuickReactionsDom();
    listCache = new WeakMap();
    windowButtonSpecs = [];
    quickReactionSpecs = [];
    searchBoxEnabled = false;
  };

  return {
    setActive(next: boolean) {
      const wasActive = active;
      active = next;
      if (!next) {
        if (wasActive || activation) deactivate();
        else {
          doc.getElementById(ID_SEARCH_BOX)?.remove();
          clearQuickReactionsDom();
        }
        return;
      }
      if (!wasActive) activate();
      else refreshThemeConfig(true);
    },
    syncSearchBox,
  };
}
