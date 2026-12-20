import type { AccountInfo } from '../facebook/account.ts';
import type { Runtime } from '../runtime.ts';
import {
  ATTR_HOVER,
  ATTR_REACTED,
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

export interface ThemeHooksDeps {
  onSearch: () => void;
  getCurrentAccount: () => AccountInfo | null;
  onScheduleSearchSync: () => void;
}

export interface ThemeHooksHandle {
  resetCaches: () => void;
}

const SIDEBAR_COLLAPSED_KEY = 'fmess.sidebarCollapsed';
const REACT_ICON = 'M111 203a9.5';

interface ThemeButton {
  name: string;
  left: number;
  top: number;
  size: number;
}

export function installThemeHooks(rt: Runtime, deps: ThemeHooksDeps): ThemeHooksHandle {
  const { win, doc, perf } = rt;

  const themeButtonAt = (list: Element, x: number, y: number): ThemeButton | null => {
    const box = list.getBoundingClientRect();
    bumpPerfStat('themeHookStyleReads', win);
    for (const spec of getComputedStyle(list).getPropertyValue(CSS_BUTTONS).split(',')) {
      const [name, left, top, size] = spec.trim().replace(/"/g, '').split(/\s+/);
      if (!name || !(Number(size) > 0)) continue;
      const button: ThemeButton = {
        name,
        left: box.left + Number(left),
        top: Number(top) < 0 ? box.bottom + Number(top) - Number(size) : box.top + Number(top),
        size: Number(size),
      };
      if (x >= button.left && x <= button.left + button.size && y >= button.top && y <= button.top + button.size) {
        return button;
      }
    }
    return null;
  };

  let hoveredList: HTMLElement | null = null;
  doc.addEventListener(
    'mousemove',
    (event) => {
      const list = event.target instanceof Element ? event.target.closest<HTMLElement>('[role="navigation"]') : null;
      const unlight = (el: HTMLElement) => {
        el.style.removeProperty(CSS_HOVER_TOP);
        el.style.removeProperty('cursor');
        el.removeAttribute(ATTR_HOVER);
      };
      if (hoveredList && hoveredList !== list) unlight(hoveredList);
      hoveredList = list || null;
      if (!list) return;
      const button = themeButtonAt(list, event.clientX, event.clientY);
      if (!button) return unlight(list);
      const box = list.getBoundingClientRect();
      list.style.setProperty(CSS_HOVER_LEFT, `${button.left - box.left}px`);
      list.style.setProperty(CSS_HOVER_TOP, `${button.top - box.top}px`);
      list.style.cursor = 'pointer';
      if (list.getAttribute(ATTR_HOVER) !== button.name) list.setAttribute(ATTR_HOVER, button.name);
    },
    { passive: true },
  );

  doc.addEventListener(
    'click',
    (event) => {
      const list = event.target instanceof Element ? event.target.closest('[role="navigation"]') : null;
      const button = list && themeButtonAt(list, event.clientX, event.clientY);
      if (!button || !['account', 'settings'].includes(button.name)) return;
      event.preventDefault();
      event.stopPropagation();
      if (button.name === 'settings') rt.invoke('open_settings').catch(() => {});
      else {
        rt.invoke('show_account_menu', {
          name: deps.getCurrentAccount()?.name ?? '',
          x: button.left + button.size + 6,
          y: button.top,
        }).catch(() => {});
      }
    },
    true,
  );

  try {
    if (localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1') {
      rt.withRoot((root) => root.setAttribute(ATTR_SIDEBAR_COLLAPSED, ''));
    }
  } catch {}

  const toggleSidebar = (): void => {
    const collapsed = doc.documentElement.toggleAttribute(ATTR_SIDEBAR_COLLAPSED);
    try {
      localStorage.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? '1' : '0');
    } catch {}
    deps.onScheduleSearchSync();
  };

  let windowButtons: { at: number; specs: string[][] } = { at: 0, specs: [] };
  const windowButtonAt = (x: number, y: number): ThemeButton | null => {
    if (perf.now() - windowButtons.at > 1000) {
      bumpPerfStat('themeHookStyleReads', win);
      const value = getComputedStyle(doc.documentElement).getPropertyValue(CSS_WINDOW_BUTTONS);
      windowButtons = {
        at: perf.now(),
        specs: value.split(',').map((spec) => spec.trim().replace(/"/g, '').split(/\s+/)),
      };
    }
    for (const [name, left, top, size] of windowButtons.specs) {
      if (!name || !(Number(size) > 0)) continue;
      const button: ThemeButton = {
        name,
        size: Number(size),
        left: Number(left) < 0 ? win.innerWidth + Number(left) - Number(size) : Number(left),
        top: Number(top) < 0 ? win.innerHeight + Number(top) - Number(size) : Number(top),
      };
      if (x >= button.left && x <= button.left + button.size && y >= button.top && y <= button.top + button.size) {
        return button;
      }
    }
    return null;
  };

  let litWindowButton = '';
  doc.addEventListener(
    'mousemove',
    (event) => {
      const button = windowButtonAt(event.clientX, event.clientY);
      const lit = button ? `${button.left} ${button.top}` : '';
      if (lit === litWindowButton) return;
      litWindowButton = lit;
      const root = doc.documentElement;
      if (!button) {
        root.style.removeProperty(CSS_WINDOW_HOVER_TOP);
        root.style.removeProperty('cursor');
        root.removeAttribute(ATTR_WINDOW_HOVER);
        return;
      }
      root.style.setProperty(CSS_WINDOW_HOVER_LEFT, `${button.left}px`);
      root.style.setProperty(CSS_WINDOW_HOVER_TOP, `${button.top}px`);
      root.setAttribute(ATTR_WINDOW_HOVER, button.name);
      root.style.cursor = 'pointer';
    },
    { passive: true },
  );

  const onWindowButton = (event: MouseEvent): ThemeButton | null => {
    const button = windowButtonAt(event.clientX, event.clientY);
    if (!button) return null;
    event.preventDefault();
    event.stopImmediatePropagation();
    return button;
  };

  win.addEventListener('mousedown', onWindowButton, true);
  win.addEventListener('mouseup', onWindowButton, true);
  win.addEventListener(
    'click',
    (event) => {
      const button = onWindowButton(event);
      if (button?.name === 'settings') rt.invoke('open_settings').catch(() => {});
      else if (button?.name === 'sidebar') toggleSidebar();
      else if (button?.name === 'account') {
        rt.invoke('show_account_menu', {
          name: deps.getCurrentAccount()?.name ?? '',
          x: Math.max(0, Math.min(button.left, win.innerWidth - 200)),
          y: button.top + button.size + 4,
        }).catch(() => {});
      }
    },
    true,
  );

  rt.setInterval(() => {
    let box = doc.getElementById(ID_SEARCH_BOX);
    bumpPerfStat('themeHookStyleReads', win);
    if (getComputedStyle(doc.documentElement).getPropertyValue(CSS_SEARCH_BOX).trim() !== '1') {
      box?.remove();
      return;
    }
    if (!box) {
      box = doc.createElement('div');
      box.id = ID_SEARCH_BOX;
      box.setAttribute('role', 'button');
      box.tabIndex = 0;
      box.addEventListener('mousedown', (event) => event.preventDefault());
      box.addEventListener('click', () => deps.onSearch());
      doc.body.append(box);
    }
    const placeholder = doc.querySelector<HTMLInputElement>('[role="navigation"] input[type="search"]')?.placeholder ?? '';
    if (box.textContent !== placeholder) box.textContent = placeholder;
  }, 500);

  const emojiPictures = new Map<string, string>(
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

  const learnEmoji = (root: Element): void => {
    for (const img of root.querySelectorAll('img[src*="/images/emoji.php/"]')) {
      const src = img.getAttribute('src');
      const emoji = src?.match(/\/([0-9a-f_]+)\.png/)?.[1];
      if (emoji && src) emojiPictures.set(emoji.replace(/_fe0f/g, ''), src);
    }
  };

  let quickReactions: { at: number; list: string[] } = { at: 0, list: [] };
  const quickReactionList = (): string[] => {
    if (perf.now() - quickReactions.at > 1000) {
      bumpPerfStat('themeHookStyleReads', win);
      const value = getComputedStyle(doc.documentElement).getPropertyValue(CSS_QUICK_REACTIONS);
      const list = value
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter((emoji) => /^[0-9a-f_]+$/.test(emoji));
      if (list.join() !== quickReactions.list.join()) {
        for (const group of doc.querySelectorAll('.fmess-quick-reactions')) group.remove();
      }
      quickReactions = { at: perf.now(), list };
    }
    return quickReactions.list;
  };

  const reactButton = (row: Element): HTMLElement | undefined =>
    [...row.querySelectorAll<HTMLElement>('[role="toolbar"] [role="button"]')].find((button) =>
      button.querySelector('svg path')?.getAttribute('d')?.startsWith(REACT_ICON),
    );

  const addQuickReactions = (row: Element): void => {
    const list = quickReactionList();
    const react = list.length ? reactButton(row) : undefined;
    if (!react) return;
    let item: Element = react;
    while (item.parentElement && item.parentElement.querySelectorAll('[role="button"]').length === 1) {
      item = item.parentElement;
    }
    const actions = item.parentElement;
    if (!actions || actions.querySelector(':scope > .fmess-quick-reactions')) return;
    learnEmoji(row);
    const group = doc.createElement('div');
    group.className = 'fmess-quick-reactions';
    group.setAttribute('role', 'group');
    for (const emoji of list) {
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
  };

  doc.addEventListener(
    'mouseover',
    (event) => {
      const row = event.target instanceof Element ? event.target.closest('[role="main"] [data-scope="messages_table"]') : null;
      if (!row || !quickReactionList().length) return;
      for (const ms of [0, 120, 400]) rt.setTimeout(() => addQuickReactions(row), ms);
    },
    { capture: true, passive: true },
  );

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

  doc.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const button =
        event.target instanceof Element ? event.target.closest<HTMLElement>(`#${ID_SEARCH_BOX}, .fmess-quick-reaction`) : null;
      if (!button) return;
      event.preventDefault();
      button.click();
    },
    true,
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
    true,
  );

  return {
    resetCaches() {
      for (const group of doc.querySelectorAll('.fmess-quick-reactions')) group.remove();
      quickReactions.at = 0;
      windowButtons.at = 0;
    },
  };
}
