// Public DOM attribute, UI mark, element hook, and CSS custom-property contract
// shared between core features and themes.
import type { FMessPerfStats } from '../globals.ts';

export const UI_MARKS = {
  core: [
    'composer',
    'composer-bar',
    'chat-header',
    'list-header',
    'list-header-wrap',
    'list-tabs-wrap',
    'info',
    'voice-clip',
    'attach',
    'sticker',
    'gif',
    'emoji',
    'details',
    'details-search',
    'details-mute',
    'reactions',
    'record-cancel',
    'search-card',
    'search-scroller',
    'pinned-banner',
    'pinned-chats',
    'viewer-close',
    'tooltip-kbd',
  ],
  theme: [
    'audio-call',
    'video-call',
    'list-menu',
    'record-play',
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
    'reply-text',
    'reply-title',
    'reply-quote',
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
    'more-emojis',
    'action-group',
    'action-item-react',
    'action-item-reply',
    'action-item-more',
    'action-react',
    'action-reply',
    'action-more',
  ],
} as const;

export const THEME_CONTRACT = {
  attributes: [
    'data-fmess-chats',
    'data-fmess-compact',
    'data-fmess-compact-details',
    'data-fmess-dark',
    'data-fmess-details',
    'data-fmess-hover',
    'data-fmess-list',
    'data-fmess-list-parent',
    'data-fmess-list-search',
    'data-fmess-list-search-wrap',
    'data-fmess-list-search-outer',
    'data-fmess-list-header-parent',
    'data-fmess-list-header-outer',
    'data-fmess-has-account',
    'data-fmess-composer-parent',
    'data-fmess-has-composer-bar',
    'data-fmess-active-msg',
    'data-fmess-actions-open',
    'data-fmess-media',
    'data-fmess-name',
    'data-fmess-reacted',
    'data-fmess-rested',
    'data-fmess-sidebar-collapsed',
    'data-fmess-sidebar-mode',
    'data-fmess-sidebar-peek',
    'data-fmess-hide-sidebar-toggle',
    'data-fmess-ui',
    'data-fmess-unread',
    // Documented external-compatibility attributes supported for custom themes.
    'data-fmess-window-hover',
    'data-fmess-logged-out',
    'data-fmess-main',
    'data-fmess-overlay-scrollbars',
    'data-fmess-resizing',
    'data-fmess-hide-avatars',
    'data-fmess-redact',
    'data-fmess-pinned-row',
  ],
  // Declared by theme CSS, read by JS.
  cssConfigVars: [
    '--fmess-buttons',
    '--fmess-window-buttons',
    '--fmess-search-box',
    '--fmess-quick-reactions',
  ],
  // Set by JS (or compatibility fallback), read by theme CSS.
  cssRuntimeVars: [
    '--fmess-avatar',
    '--fmess-title-bar',
    '--fmess-hover-left',
    '--fmess-hover-top',
    '--fmess-window-hover-left',
    '--fmess-window-hover-top',
    '--fmess-search-top',
  ],
  hookIds: [
    'fmess-account',
    'fmess-search-box',
    'fmess-splash',
    'fmess-theme',
    'fmess-font',
    'fmess-downloaded',
    'fmess-passkey-note',
    'fmess-scroll-indicator',
    'fmess-sidebar-toggle',
    'fmess-sidebar-toggle-float',
    'fmess-sidebar-hotzone',
  ],
  hookClasses: [
    'fmess-pane-edge',
    'fmess-compact-back',
    'fmess-compact-details-back',
    'fmess-quick-reaction',
    'fmess-quick-reactions',
  ],
} as const;

export type CoreUiMark = (typeof UI_MARKS.core)[number];
export type ThemeUiMark = (typeof UI_MARKS.theme)[number];
export type UiMark = CoreUiMark | ThemeUiMark;
export type PublicThemeAttr = (typeof THEME_CONTRACT.attributes)[number];
export type CssConfigVar = (typeof THEME_CONTRACT.cssConfigVars)[number];
export type CssRuntimeVar = (typeof THEME_CONTRACT.cssRuntimeVars)[number];
export type ElementHookId = (typeof THEME_CONTRACT.hookIds)[number];
export type ElementHookClass = (typeof THEME_CONTRACT.hookClasses)[number];

export const ATTR_UI = 'data-fmess-ui';
export const ATTR_CHATS = 'data-fmess-chats';
export const ATTR_MEDIA = 'data-fmess-media';
export const ATTR_LOGGED_OUT = 'data-fmess-logged-out';
export const ATTR_DARK = 'data-fmess-dark';
export const ATTR_MAIN = 'data-fmess-main';
export const ATTR_OVERLAY_SCROLLBARS = 'data-fmess-overlay-scrollbars';
export const ATTR_LIST_PANE = 'data-fmess-list';
export const ATTR_LIST_PARENT = 'data-fmess-list-parent';
export const ATTR_CHAT_ROW = 'data-fmess-chat-row';
export const ATTR_RESIZING = 'data-fmess-resizing';
export const ATTR_COMPACT = 'data-fmess-compact';
export const ATTR_COMPACT_DETAILS = 'data-fmess-compact-details';
export const ATTR_DETAILS_OPEN = 'data-fmess-details';
export const ATTR_UNREAD = 'data-fmess-unread';
export const ATTR_NAME = 'data-fmess-name';
export const ATTR_HIDE_AVATARS = 'data-fmess-hide-avatars';
export const ATTR_AVATAR = 'data-fmess-avatar';
export const ATTR_AVATAR_ORIG_HREF = 'data-fmess-href';
export const ATTR_REDACT = 'data-fmess-redact';
export const ATTR_UNREDACT = 'data-fmess-unredact';
export const ATTR_REDACT_ITEM = 'data-fmess-redact-item';
export const ATTR_REDACT_WRAP = 'data-fmess-redact-wrap';
export const ATTR_REDACT_REACTION = 'data-fmess-redact-reaction';
export const ATTR_LIST_SEARCH = 'data-fmess-list-search';
export const ATTR_LIST_SEARCH_WRAP = 'data-fmess-list-search-wrap';
export const ATTR_LIST_SEARCH_OUTER = 'data-fmess-list-search-outer';
export const ATTR_LIST_HEADER_PARENT = 'data-fmess-list-header-parent';
export const ATTR_LIST_HEADER_OUTER = 'data-fmess-list-header-outer';
export const ATTR_HAS_ACCOUNT = 'data-fmess-has-account';
export const ATTR_COMPOSER_PARENT = 'data-fmess-composer-parent';
export const ATTR_HAS_COMPOSER_BAR = 'data-fmess-has-composer-bar';
export const ATTR_ACTIVE_MSG = 'data-fmess-active-msg';
export const ATTR_ACTIONS_OPEN = 'data-fmess-actions-open';
export const ATTR_UNCHECKED = 'data-fmess-unchecked';
export const ATTR_SIDEBAR_COLLAPSED = 'data-fmess-sidebar-collapsed';
export const ATTR_SIDEBAR_MODE = 'data-fmess-sidebar-mode';
export const ATTR_SIDEBAR_PEEK = 'data-fmess-sidebar-peek';
export const ATTR_HIDE_SIDEBAR_TOGGLE = 'data-fmess-hide-sidebar-toggle';
export const ATTR_HOVER = 'data-fmess-hover';
export const ATTR_WINDOW_HOVER = 'data-fmess-window-hover';
export const ATTR_REACTED = 'data-fmess-reacted';
export const ATTR_RESTED = 'data-fmess-rested';
export const ATTR_PIN_SOURCE = 'data-fmess-pin-source';
export const ATTR_PINNED_ROW = 'data-fmess-pinned-row';
export const ATTR_THREAD_ID = 'data-fmess-thread-id';
export const ATTR_PIN_ITEM = 'data-fmess-pin-item';

export const CSS_SEARCH_TOP = '--fmess-search-top';
export const CSS_AVATAR = '--fmess-avatar';
export const CSS_BUTTONS = '--fmess-buttons';
export const CSS_HOVER_LEFT = '--fmess-hover-left';
export const CSS_HOVER_TOP = '--fmess-hover-top';
export const CSS_WINDOW_BUTTONS = '--fmess-window-buttons';
export const CSS_WINDOW_HOVER_LEFT = '--fmess-window-hover-left';
export const CSS_WINDOW_HOVER_TOP = '--fmess-window-hover-top';
export const CSS_SEARCH_BOX = '--fmess-search-box';
export const CSS_QUICK_REACTIONS = '--fmess-quick-reactions';

export const ID_SPLASH = 'fmess-splash';
export const ID_THEME = 'fmess-theme';
export const ID_FONT = 'fmess-font';
export const ID_ACCOUNT = 'fmess-account';
export const ID_SEARCH_BOX = 'fmess-search-box';
export const ID_DOWNLOADED = 'fmess-downloaded';
export const ID_PASSKEY_NOTE = 'fmess-passkey-note';
export const ID_SCROLL_INDICATOR = 'fmess-scroll-indicator';
export const ID_PINNED_STYLE = 'fmess-pinned-style';
export const ID_PINNED_FALLBACK_MENU = 'fmess-pinned-fallback-menu';
export const ID_SIDEBAR_TOGGLE = 'fmess-sidebar-toggle';
export const ID_SIDEBAR_TOGGLE_FLOAT = 'fmess-sidebar-toggle-float';
export const ID_SIDEBAR_HOTZONE = 'fmess-sidebar-hotzone';

export const createEmptyPerfStats = (): FMessPerfStats => ({
  markAttempts: 0,
  markWrites: 0,
  markRemoves: 0,
  coreMarkRuns: 0,
  themeMarkRuns: 0,
  geometryReads: 0,
  surfaceSyncs: 0,
  themeHookStyleReads: 0,
  scrollbarHitTests: 0,
  scrollbarIndicatorWrites: 0,
});

export const ensurePerfStats = (win?: Window): FMessPerfStats | null => {
  const target = win ?? (typeof window !== 'undefined' ? window : undefined);
  if (!target?.__fmessDebug) return null;
  if (!target.__fmessPerfStats) target.__fmessPerfStats = createEmptyPerfStats();
  return target.__fmessPerfStats;
};

export const bumpPerfStat = (key: keyof FMessPerfStats, win?: Window): void => {
  const stats = ensurePerfStats(win);
  if (stats) stats[key] += 1;
};

export const markAttr = (el: Element | null | undefined, name: UiMark, win?: Window): void => {
  if (!el) return;
  const stats = ensurePerfStats(win);
  if (stats) stats.markAttempts += 1;
  if (el.getAttribute(ATTR_UI) !== name) {
    el.setAttribute(ATTR_UI, name);
    if (stats) stats.markWrites += 1;
  }
};

export const unmarkAttr = (el: Element | null | undefined, expected?: UiMark, win?: Window): boolean => {
  if (!el) return false;
  const current = el.getAttribute(ATTR_UI);
  if (current === null || (expected !== undefined && current !== expected)) return false;
  el.removeAttribute(ATTR_UI);
  const stats = ensurePerfStats(win);
  if (stats) stats.markRemoves += 1;
  return true;
};
