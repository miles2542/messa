// Theme-only semantic DOM markers (`data-fmess-ui`) kept separate from core
// feature markers in `dom/marks.ts`.
import { bumpPerfStat, markAttr, type ThemeUiMark } from './contract.ts';

const THEME_COMPOSER_ICONS: ReadonlyArray<readonly [string, ThemeUiMark]> = [
  ['M102 926.75 102 929', 'voice-clip'],
  ['M8 .5A3.5 3.5 0 0 0 4.5 4', 'voice-clip'],
  ['M7 4.25a1.25 1.25 0 1 1-2.5 0', 'attach'],
  ['M8.305 1h-.61c-1.368', 'sticker'],
  ['M7.695 1h.61c1.367', 'gif'],
  ['M16.6915026,12.4744748', 'send'],
  ['M10 25.5v-15a1.5 1.5 0 012.17-1.34l15 7.5a1.5', 'record-play'],
  ['M99.825 918.322', 'attach'],
  ['M106.617 923.049', 'sticker'],
  ['M460.25 1079a', 'gif'],
  ['M210.5,405 C209.121', 'emoji'],
];

const THUMBS_UP = 'M16,9.1c';

export const THEME_COMPOSER_MARKS: ReadonlySet<string> = new Set<ThemeUiMark>([
  ...THEME_COMPOSER_ICONS.map(([, name]) => name),
  'record-stop',
  'like',
  'send',
  'more-actions',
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
  'edit-box',
  'edit-field',
  'edit-emoji',
  'edit-done',
]);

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
  win?: Window;
  record?: (el: Element | null | undefined, name: ThemeUiMark) => void;
}

export function markThemeComposer(composer: Element, ctx: ThemeComposerContext = {}): void {
  const { isRecording = false, isRecordCancel, win, record } = ctx;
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
  const buttons: ComposerButtonDescriptor[] =
    ctx.buttons ??
    [...composer.querySelectorAll('[role="button"]')].map((el) => ({
      el,
      path: el.querySelector('svg path')?.getAttribute('d') ?? '',
    }));
  for (const { el: button, path } of buttons) {
    if (isRecordCancel?.(button)) continue;
    const icon = THEME_COMPOSER_ICONS.find(([start]) => path.startsWith(start))?.[1];
    const end = composer.lastElementChild?.tagName === 'SPAN' && composer.lastElementChild.contains(button);
    const like = button.querySelector('img') || path.startsWith(THUMBS_UP);
    if (icon) emit(button, icon);
    else if (!path && button.querySelector('svg')) emit(button, 'record-stop');
    else if (end) emit(button, like ? 'like' : 'send');
    else if (isRecording && !field?.contains(button)) emit(button, 'record-play');
    else if (!field?.contains(button)) emit(button, 'more-actions');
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
  for (const button of panel.querySelectorAll('[role="button"]')) {
    emit(
      button,
      field.contains(button) ? 'edit-emoji' : box?.contains(button) ? 'edit-done' : 'edit-cancel',
    );
  }
  return panel;
}

export function markThemeHeader(header: Element, info: Element, win?: Window): void {
  bumpPerfStat('themeMarkRuns', win);
  markAttr(info, 'info', win);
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
