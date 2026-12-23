import type { Runtime } from '../runtime.ts';
import { ATTR_CHATS, ATTR_LOGGED_OUT, ATTR_MEDIA, ATTR_UI } from '../theme/contract.ts';

export function installLayout(rt: Runtime): void {
  const { win, doc } = rt;

  const applyLoggedOut = (userId: string | null): void => {
    doc.documentElement?.toggleAttribute(ATTR_LOGGED_OUT, userId === '0');
  };
  const syncLoggedOut = (): void => applyLoggedOut(rt.currentUserId());
  rt.onCurrentUserReady((userId) => applyLoggedOut(userId));
  rt.withRoot(syncLoggedOut);
  win.addEventListener('load', syncLoggedOut);

  const BAR_HIDDEN = `html[${ATTR_CHATS}]`;
  const BAR_SHOWN = `html:not([${ATTR_CHATS}])`;
  const layoutStyle = doc.createElement('style');
  layoutStyle.textContent = `
    ${BAR_HIDDEN} div[role="banner"] { display: none !important; }
    ${BAR_HIDDEN}, ${BAR_HIDDEN} .__fb-dark-mode, ${BAR_HIDDEN} .__fb-light-mode { --header-height: 0px !important; }
    :is(${BAR_SHOWN}), :is(${BAR_SHOWN}) .__fb-dark-mode, :is(${BAR_SHOWN}) .__fb-light-mode { --header-height: 56px !important; }
    /* Logged out, Facebook's pages have no top bar to make room for. */
    html[${ATTR_LOGGED_OUT}], html[${ATTR_LOGGED_OUT}] .__fb-dark-mode, html[${ATTR_LOGGED_OUT}] .__fb-light-mode { --header-height: 0px !important; }
    html[${ATTR_CHATS}], html[${ATTR_CHATS}] .__fb-dark-mode, html[${ATTR_CHATS}] .__fb-light-mode {
      --messenger-card-spacing: 0px !important;
      --messenger-card-corner-radius: 0px !important;
      --messenger-card-box-shadow: none !important;
    }
    html[${ATTR_CHATS}] [role="main"] { box-shadow: -1px 0 0 var(--divider, var(--card-border-color)); }
    html[${ATTR_CHATS}] body { background: var(--surface-background) !important; }
    /* Lock the document root on logged-in chat views so fractional DPI scaling
       or wheel events over non-scrollable areas (dividers, headers) never bob
       the viewport; only inner panes scroll. */
    html[${ATTR_CHATS}]:not([${ATTR_LOGGED_OUT}]),
    html[${ATTR_CHATS}]:not([${ATTR_LOGGED_OUT}]) body {
      overflow: hidden !important;
      overscroll-behavior: none !important;
    }
    /* The same divider before the chat's details (the pane beside the
       messages, with the Search button). */
    html[${ATTR_CHATS}] [role="main"] [data-fmess-ui="details"] {
      box-shadow: -1px 0 0 var(--divider, var(--card-border-color));
    }
    /* The photo/video viewer centres its top bar (close, download, forward)
       in a band --header-height tall, made for Facebook's 56px bar; without
       it the buttons sit off the top. */
    html[${ATTR_MEDIA}] [role="dialog"],
    html[${ATTR_MEDIA}] [role="dialog"] .__fb-dark-mode,
    html[${ATTR_MEDIA}] [role="dialog"] .__fb-light-mode { --header-height: 56px !important; }
    /* Facebook shows the viewer's close button and logo in its top bar,
       which Messa hides, and keeps the viewer's own copy transparent. Show
       that copy's close button (placeViewerClose moves it) without the logo. */
    html[${ATTR_MEDIA}] [${ATTR_UI}="viewer-close"] {
      opacity: 1 !important;
      /* Above the dark gradient the viewer lays over the photo's top edge,
         which download and forward sit above too; under it, close looked grey. */
      z-index: 2147483000 !important;
    }
    html[${ATTR_MEDIA}] [${ATTR_UI}="viewer-close"] > a[href="/"] { display: none !important; }
    /* Its thin X looks out of place beside the solid download and forward
       icons; draw a bold white one instead (the viewer is always dark). */
    html[${ATTR_MEDIA}] [${ATTR_UI}="viewer-close"] [role="button"] svg { display: none !important; }
    html[${ATTR_MEDIA}] [${ATTR_UI}="viewer-close"] [role="button"]::after {
      content: '';
      width: 20px;
      height: 20px;
      background: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20'%3E%3Cpath d='M5.5 5.5l9 9M14.5 5.5l-9 9' stroke='white' stroke-width='6' stroke-linecap='round'/%3E%3C/svg%3E") center / contain no-repeat;
    }
    /* Download and forward show their name on hover; so does close, using
       the label Facebook gives it (translated with the rest of the page). */
    html[${ATTR_MEDIA}] [${ATTR_UI}="viewer-close"] [role="button"]::before {
      content: attr(aria-label);
      position: absolute;
      top: calc(100% + 8px);
      left: 50%;
      transform: translateX(-50%);
      padding: 6px 10px;
      border-radius: 6px;
      background: rgba(0, 0, 0, 0.8);
      color: #fff;
      font: 12px/16px system-ui, -apple-system, sans-serif;
      white-space: nowrap;
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.15s;
    }
    html[${ATTR_MEDIA}] [${ATTR_UI}="viewer-close"] [role="button"]:hover::before { opacity: 1; }
    /* Pressing Escape in an empty composer focuses a row in Messenger's
       grid, drawing a full-width browser focus ring across the chat pane. */
    html[${ATTR_CHATS}] [role="main"] :is([data-scope="messages_table"], [role="row"], [role="gridcell"]):focus,
    html[${ATTR_CHATS}] [role="main"] :is([data-scope="messages_table"], [role="row"], [role="gridcell"]):focus-visible {
      outline: none !important;
      box-shadow: none !important;
    }
    ${BAR_HIDDEN} [data-fmess-ui="search-card"] {
      height: calc(100vh - var(--fmess-search-top, 0px)) !important;
      min-height: 0 !important;
      max-height: none !important;
      box-sizing: border-box !important;
    }
    ${BAR_HIDDEN} [data-fmess-ui="search-scroller"] {
      flex: 1 1 0% !important;
      min-height: 0 !important;
      max-height: none !important;
    }
  `;
  rt.withRoot((root) => root.append(layoutStyle));
}
