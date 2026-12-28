// Theme-only semantic DOM markers (`data-fmess-ui`) kept separate from core
// feature markers in `dom/marks.ts`.
import { ATTR_UI, bumpPerfStat, markAttr, unmarkAttr, type ThemeUiMark } from './contract.ts';

// Messenger icon path prefixes for message hover actions (legacy + Dec 2026 redraw).
export const MESSAGE_ACTION_ICONS: ReadonlyArray<{
  prefixes: readonly string[];
  item: ThemeUiMark;
  button: ThemeUiMark;
}> = [
  { prefixes: ['M111 203a9.5', 'M13.5 10a1.5'], item: 'action-item-react', button: 'action-react' },
  { prefixes: ['M101 936.5c', 'M6.497 1.035C'], item: 'action-item-reply', button: 'action-reply' },
  { prefixes: ['M456 410a2', 'M8.25 4a1.75'], item: 'action-item-more', button: 'action-more' },
];

export const THEME_ACTION_MARKS: ReadonlySet<string> = new Set<ThemeUiMark>([
  'action-group',
  'action-item-react',
  'action-item-reply',
  'action-item-more',
  'action-react',
  'action-reply',
  'action-more',
]);

export interface MessageActionsResult {
  group: HTMLElement | null;
  reactButton: HTMLElement | null;
  hasOpenMenu: boolean;
}

const THEME_COMPOSER_ICONS: ReadonlyArray<readonly [string, ThemeUiMark]> = [
  ['M16.6915026,12.4744748', 'send'],
  ['M10 25.5v-15a1.5 1.5 0 012.17-1.34l15 7.5a1.5', 'record-play'],
];

const THUMBS_UP = 'M16,9.1c';

const COMPOSER_WRAP_MARKS: Partial<Record<string, ThemeUiMark>> = {
  attach: 'composer-attach-wrap',
  'more-actions': 'composer-more-wrap',
  sticker: 'composer-sticker-wrap',
  gif: 'composer-gif-wrap',
  'voice-clip': 'composer-voice-wrap',
};

export const THEME_COMPOSER_MARKS: ReadonlySet<string> = new Set<ThemeUiMark>([
  ...THEME_COMPOSER_ICONS.map(([, name]) => name),
  'record-stop',
  'like',
  'send',
  'more-actions',
  'composer-tools',
  'composer-field',
  'composer-attach-wrap',
  'composer-more-wrap',
  'composer-sticker-wrap',
  'composer-gif-wrap',
  'composer-voice-wrap',
  'composer-like-wrap',
]);

export const THEME_REPLY_MARKS: ReadonlySet<string> = new Set<ThemeUiMark>([
  'reply-text',
  'reply-title',
  'reply-quote',
]);

export const THEME_EDIT_MARKS: ReadonlySet<string> = new Set<ThemeUiMark>([
  'edit-composer',
  'edit-bar',
  'edit-cancel',
  'edit-cancel-wrap',
  'edit-box',
  'edit-field',
  'edit-field-wrap',
  'edit-emoji',
  'edit-emoji-wrap',
  'edit-done',
]);

const findComposerButtonWrap = (button: Element, composer: Element, tools: Element | null): Element | null => {
  for (let el = button.parentElement; el && el !== composer && el !== tools; el = el.parentElement) {
    if (
      el.tagName === 'SPAN' &&
      el.parentElement?.tagName === 'DIV' &&
      el.parentElement !== composer &&
      el.parentElement !== tools &&
      composer.contains(el.parentElement)
    ) {
      return el.parentElement;
    }
  }
  return null;
};

const aroundWithButton = (el: Element, log: Element): Element | null => {
  for (let box = el.parentElement; box && !box.contains(log); box = box.parentElement) {
    for (const button of box.querySelectorAll('[role="button"]')) {
      if (!el.contains(button)) return box;
    }
  }
  return null;
};

export interface ComposerButtonDescriptor {
  el: Element;
  path: string;
}

export interface ThemeComposerContext {
  buttons?: ComposerButtonDescriptor[];
  isRecording?: boolean;
  isRecordCancel?: (button: Element) => boolean;
  isCoreIcon?: (button: Element) => boolean;
  win?: Window;
  record?: (el: Element | null | undefined, name: ThemeUiMark) => void;
}

export function markThemeComposer(composer: Element, ctx: ThemeComposerContext = {}): void {
  const { isRecording = false, isRecordCancel, isCoreIcon, win, record } = ctx;
  const emit = (el: Element | null | undefined, name: ThemeUiMark): void => {
    if (record) record(el, name);
    else markAttr(el, name, win);
  };
  bumpPerfStat('themeMarkRuns', win);
  const bar = composer.previousElementSibling;
  const title = bar?.querySelector('h3')?.parentElement;
  if (title && title !== bar && title.parentElement !== bar) {
    emit(title.parentElement, 'reply-text');
    emit(title, 'reply-title');
    emit(title.nextElementSibling, 'reply-quote');
  }
  const field = [...composer.children].find((child) => child.querySelector('[role="textbox"]'));
  const tools = field?.previousElementSibling?.tagName === 'DIV' ? field.previousElementSibling : null;
  if (field) {
    emit(field, 'composer-field');
    if (tools) emit(tools, 'composer-tools');
  }
  const endSpan = composer.lastElementChild?.tagName === 'SPAN' ? composer.lastElementChild : null;
  const buttons: ComposerButtonDescriptor[] =
    ctx.buttons ??
    [...composer.querySelectorAll('[role="button"]')].map((el) => ({
      el,
      path: el.querySelector('svg path')?.getAttribute('d') ?? '',
    }));
  for (const { el: button, path } of buttons) {
    const existingMark = button.getAttribute(ATTR_UI);
    const coreWrap = existingMark ? COMPOSER_WRAP_MARKS[existingMark] : undefined;
    if (coreWrap) emit(findComposerButtonWrap(button, composer, tools), coreWrap);
    if (isRecordCancel?.(button) || isCoreIcon?.(button)) continue;
    const icon = THEME_COMPOSER_ICONS.find(([start]) => path.startsWith(start))?.[1];
    const end = Boolean(endSpan?.contains(button));
    const like = Boolean(button.querySelector('img') || path.startsWith(THUMBS_UP));
    if (icon) emit(button, icon);
    else if (!path && button.querySelector('svg')) emit(button, 'record-stop');
    else if (end) {
      emit(button, like ? 'like' : 'send');
      if (like && endSpan) emit(endSpan, 'composer-like-wrap');
    } else if (isRecording && !field?.contains(button)) emit(button, 'record-play');
    else if (!field?.contains(button)) {
      emit(button, 'more-actions');
      emit(findComposerButtonWrap(button, composer, tools), 'composer-more-wrap');
    }
  }
}

export function markThemeEdit(
  textbox: Element,
  log: Element | null | undefined,
  win?: Window,
  record?: (el: Element | null | undefined, name: ThemeUiMark) => void,
): Element | null {
  if (!log) return null;
  const emit = (el: Element | null | undefined, name: ThemeUiMark): void => {
    if (record) record(el, name);
    else markAttr(el, name, win);
  };
  bumpPerfStat('themeMarkRuns', win);
  const field = aroundWithButton(textbox, log);
  const row = field && aroundWithButton(field, log);
  const panel = row && aroundWithButton(row, log);
  if (!panel || panel.children.length !== 2) return null;
  const box = [...panel.children].find((child) => child.contains(row));
  const bar = [...panel.children].find((child) => child !== box);
  emit(panel, 'edit-composer');
  emit(bar, 'edit-bar');
  emit(box, 'edit-box');
  emit(field, 'edit-field');
  if (field.parentElement?.tagName === 'DIV') emit(field.parentElement, 'edit-field-wrap');
  let cancelBtn: Element | null = null;
  let emojiBtn: Element | null = null;
  for (const button of panel.querySelectorAll('[role="button"]')) {
    if (field.contains(button)) {
      emojiBtn = button;
      emit(button, 'edit-emoji');
    } else if (box?.contains(button)) {
      emit(button, 'edit-done');
    } else {
      cancelBtn = button;
      emit(button, 'edit-cancel');
    }
  }
  if (bar && cancelBtn) {
    emit([...bar.children].find((c) => c.tagName === 'DIV' && c.contains(cancelBtn)), 'edit-cancel-wrap');
  }
  if (emojiBtn) {
    emit([...field.children].find((c) => c.tagName === 'DIV' && c.contains(emojiBtn)), 'edit-emoji-wrap');
  }
  return panel;
}

export function markThemeHeader(header: Element, info: Element, win?: Window): void {
  bumpPerfStat('themeMarkRuns', win);
  const buttons = [...header.querySelectorAll('[role="button"]')];
  bumpPerfStat('geometryReads', win);
  const top = info.getBoundingClientRect().top;
  const calls = buttons
    .slice(0, buttons.indexOf(info))
    .filter((button) => {
      if (!button.querySelector('svg')) return false;
      bumpPerfStat('geometryReads', win);
      return Math.abs(button.getBoundingClientRect().top - top) < 8;
    })
    .slice(-2);
  if (calls.length === 2) {
    markAttr(calls[0], 'audio-call', win);
    markAttr(calls[1], 'video-call', win);
  }
}

export function markThemeListMenu(list: Element | null | undefined, win?: Window): Element | null {
  bumpPerfStat('themeMarkRuns', win);
  const menu = list?.querySelector('[role="button"][aria-haspopup="menu"]:not([role="grid"] *)') ?? null;
  markAttr(menu, 'list-menu', win);
  return menu;
}

export function markThemeReactions(menu: Element, win?: Window): void {
  bumpPerfStat('themeMarkRuns', win);
  markAttr(menu.querySelector('[role="button"]'), 'more-emojis', win);
}

const isQuickReactionEl = (el: Element): boolean =>
  Boolean(el.classList?.contains?.('fmess-quick-reactions') || el.classList?.contains?.('fmess-quick-reaction'));

const isInsideQuickReactions = (el: Element, stop: Element): boolean => {
  for (let cur: Element | null = el; cur && cur !== stop; cur = cur.parentElement) {
    if (isQuickReactionEl(cur)) return true;
  }
  return false;
};

export function markThemeMessageActions(toolbar: Element, win?: Window): MessageActionsResult {
  let firstBtn: HTMLElement | null = null;
  for (const btn of toolbar.querySelectorAll<HTMLElement>('[role="button"]')) {
    if (!isInsideQuickReactions(btn, toolbar)) {
      firstBtn = btn;
      break;
    }
  }
  if (!firstBtn) {
    return { group: null, reactButton: null, hasOpenMenu: false };
  }
  let item: Element = firstBtn;
  while (item.parentElement && item.parentElement !== toolbar) {
    let count = 0;
    for (const btn of item.parentElement.querySelectorAll('[role="button"]')) {
      if (!isInsideQuickReactions(btn, toolbar)) {
        count += 1;
        if (count > 1) break;
      }
    }
    if (count > 1) break;
    item = item.parentElement;
  }
  const group = (item.parentElement && item.parentElement !== toolbar ? item.parentElement : null) as HTMLElement | null;
  if (!group) {
    return { group: null, reactButton: null, hasOpenMenu: false };
  }
  bumpPerfStat('themeMarkRuns', win);
  markAttr(group, 'action-group', win);

  let reactButton: HTMLElement | null = null;
  let hasOpenMenu = false;
  for (const child of group.children) {
    if (isQuickReactionEl(child)) continue;
    const btn = child.querySelector<HTMLElement>('[role="button"]');
    if (!btn) continue;
    if (btn.getAttribute('aria-expanded') === 'true') hasOpenMenu = true;
    const path = btn.querySelector('svg path')?.getAttribute('d') ?? '';
    const match = path ? MESSAGE_ACTION_ICONS.find((spec) => spec.prefixes.some((p) => path.startsWith(p))) : undefined;
    if (match) {
      markAttr(child, match.item, win);
      markAttr(btn, match.button, win);
      if (match.button === 'action-react') reactButton = btn;
    } else {
      const prevItem = child.getAttribute('data-fmess-ui');
      if (prevItem && THEME_ACTION_MARKS.has(prevItem)) unmarkAttr(child, prevItem as ThemeUiMark, win);
      const prevBtn = btn.getAttribute('data-fmess-ui');
      if (prevBtn && THEME_ACTION_MARKS.has(prevBtn)) unmarkAttr(btn, prevBtn as ThemeUiMark, win);
    }
  }
  return { group, reactButton, hasOpenMenu };
}

export function clearThemeMessageActions(root: Element | null | undefined, win?: Window): void {
  if (!root) return;
  for (const el of root.querySelectorAll('[data-fmess-ui]')) {
    const name = el.getAttribute('data-fmess-ui');
    if (name && THEME_ACTION_MARKS.has(name)) {
      unmarkAttr(el, name as ThemeUiMark, win);
    }
  }
}
