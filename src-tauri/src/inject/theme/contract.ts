// Public DOM attribute and CSS custom-property contract shared between core features and themes.

export const ATTR_UI = 'data-fmess-ui';
export const ATTR_CHATS = 'data-fmess-chats';
export const ATTR_MEDIA = 'data-fmess-media';
export const ATTR_LOGGED_OUT = 'data-fmess-logged-out';
export const ATTR_DARK = 'data-fmess-dark';
export const ATTR_MAIN = 'data-fmess-main';
export const ATTR_OVERLAY_SCROLLBARS = 'data-fmess-overlay-scrollbars';
export const ATTR_LIST_PANE = 'data-fmess-list';
export const ATTR_CHAT_ROW = 'data-fmess-chat-row';
export const ATTR_RESIZING = 'data-fmess-resizing';
export const ATTR_UNREAD = 'data-fmess-unread';
export const ATTR_NAME = 'data-fmess-name';
export const ATTR_HIDE_AVATARS = 'data-fmess-hide-avatars';
export const ATTR_AVATAR = 'data-fmess-avatar';
export const ATTR_AVATAR_ORIG_HREF = 'data-fmess-href';
export const ATTR_REDACT = 'data-fmess-redact';
export const ATTR_UNREDACT = 'data-fmess-unredact';
export const ATTR_REDACT_ITEM = 'data-fmess-redact-item';
export const ATTR_UNCHECKED = 'data-fmess-unchecked';
export const ATTR_SIDEBAR_COLLAPSED = 'data-fmess-sidebar-collapsed';
export const ATTR_HOVER = 'data-fmess-hover';
export const ATTR_WINDOW_HOVER = 'data-fmess-window-hover';
export const ATTR_REACTED = 'data-fmess-reacted';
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

export const markAttr = (el: Element | null | undefined, name: string): void => {
  if (el && el.getAttribute(ATTR_UI) !== name) el.setAttribute(ATTR_UI, name);
};
