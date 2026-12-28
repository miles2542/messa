import type { FMessSettings } from '../globals.ts';
import type { Runtime } from '../runtime.ts';
import {
  ATTR_AVATAR,
  ATTR_AVATAR_ORIG_HREF,
  ATTR_HIDE_AVATARS,
  ATTR_NAME,
  ATTR_REDACT,
  ATTR_REDACT_ITEM,
  ATTR_REDACT_REACTION,
  ATTR_REDACT_WRAP,
  ATTR_UI,
  ATTR_UNREDACT,
  markAttr,
  unmarkAttr,
} from '../theme/contract.ts';

export interface PrivacyState {
  blockTyping: boolean;
  hideAvatars: boolean;
  redactMode: boolean;
}

export interface PrivacyHandle {
  readonly state: PrivacyState;
  setBlockTyping: (enabled: boolean) => void;
  setHideAvatars: (hide: boolean) => void;
  setRedactMode: (enabled: boolean) => void;
  setAccountName: (name: string) => void;
}

const AVATAR_PLACES =
  ':is([role="navigation"] [role="row"], [data-fmess-ui="chat-header"], [role="log"], [data-fmess-ui="details"])';
const AVATAR_IMG_SELECTOR = `img:not([src*="emoji.php"]):not([${ATTR_AVATAR}]), svg image:not([${ATTR_AVATAR}])`;
const AVATAR_COLOURS = ['#c4314b', '#e3008c', '#8764b8', '#4f6bed', '#0078d4', '#038387', '#498205', '#ca5010'];
const TYPING_LABEL = '3';
const PART_DATA = 0x0d;
const PART_CLOSE = 0x0e;
const CHAT_STATE = 'sendChatStateFromComposer';
const CHAT_IDLE = 'idle';
const MAX_AVATAR_RETRIES = 8;
const MAX_INITIAL_PICTURES = 200;

export interface InitialPictureCache {
  get: (name: string) => string;
  readonly size: number;
}

/** Bounded FIFO cache of SVG data URLs for contact initial avatars. */
export function createInitialPictureCache(maxEntries = MAX_INITIAL_PICTURES): InitialPictureCache {
  const cache = new Map<string, string>();
  const get = (name: string): string => {
    const letter = (name.match(/[\p{L}\p{N}]/u)?.[0] ?? '').toLocaleUpperCase();
    const colour = letter
      ? AVATAR_COLOURS[
          [...name].reduce((hash, c) => (hash * 31 + c.codePointAt(0)!) >>> 0, 7) % AVATAR_COLOURS.length
        ]
      : '#bcc0c4';
    const key = `${letter}${colour}`;
    let cached = cache.get(key);
    if (!cached) {
      const text = letter
        ? `<text x='20' y='20' dy='.35em' text-anchor='middle' font-family='-apple-system,system-ui,sans-serif' font-size='18' font-weight='600' fill='white'>${letter}</text>`
        : '';
      const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 40 40'><circle cx='20' cy='20' r='20' fill='${colour}'/>${text}</svg>`;
      cached = `data:image/svg+xml,${encodeURIComponent(svg)}`;
      cache.set(key, cached);
      while (cache.size > maxEntries) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) break;
        cache.delete(oldest);
      }
    }
    return cached;
  };
  return {
    get,
    get size() {
      return cache.size;
    },
  };
}

let sharedDecoder: TextDecoder | null = null;
let sharedEncoder: TextEncoder | null = null;
const getDecoder = (): TextDecoder => (sharedDecoder ??= new TextDecoder());
const getEncoder = (): TextEncoder => (sharedEncoder ??= new TextEncoder());

const parseJson = (text: string): Record<string, unknown> | null => {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

const editJson = (text: string, edit: (value: Record<string, unknown>) => boolean): string | null => {
  const value = parseJson(text);
  if (!value || JSON.stringify(value) !== text) return null;
  return edit(value) ? JSON.stringify(value) : null;
};

const editNested = (
  object: Record<string, unknown>,
  key: string,
  edit: (value: Record<string, unknown>) => boolean,
): boolean => {
  const value = object?.[key];
  if (value && typeof value === 'object') return edit(value as Record<string, unknown>);
  const edited = typeof value === 'string' ? editJson(value, edit) : null;
  if (edited === null) return false;
  object[key] = edited;
  return true;
};

const editTypingRequest = (request: Record<string, unknown>): boolean => {
  if (request.type !== 4) return false;
  return editNested(
    request,
    'payload',
    (update) =>
      update.label === TYPING_LABEL &&
      editNested(update, 'payload', (typing) => {
        if (!typing.is_typing) return false;
        typing.is_typing = 0;
        return true;
      }),
  );
};

/** Rewrites Lightspeed WebSocket data frames to zero out `is_typing`, skipping JSON work on non-typing frames. */
export const editTypingFrame = (bytes: Uint8Array): Uint8Array | null => {
  const decoder = getDecoder();
  const parts: Uint8Array[] = [];
  let edited = false;
  for (let pos = 0; pos < bytes.length; ) {
    if (bytes[pos] === PART_CLOSE) {
      parts.push(bytes.subarray(pos, pos + 3));
      pos += 3;
      continue;
    }
    if (pos + 6 > bytes.length) return null;
    const b3 = bytes[pos + 3];
    const b4 = bytes[pos + 4];
    const b5 = bytes[pos + 5];
    if (b3 === undefined || b4 === undefined || b5 === undefined) return null;
    const end = pos + 6 + (b3 | (b4 << 8) | (b5 << 16));
    if (end > bytes.length) return null;
    let part = bytes.subarray(pos, end);
    const json =
      bytes[pos] === PART_DATA && end > pos + 8 ? decoder.decode(bytes.subarray(pos + 8, end)) : null;
    if (!json || !json.includes('is_typing')) {
      if (!edited && pos === 0 && end === bytes.length) return null;
      parts.push(part);
      pos = end;
      continue;
    }
    const request = editJson(json, editTypingRequest);
    if (request) {
      const encoded = getEncoder().encode(request);
      const length = encoded.length + 2;
      part = new Uint8Array(8 + encoded.length);
      part.set(bytes.subarray(pos, pos + 3));
      part.set([length & 0xff, (length >> 8) & 0xff, length >> 16], 3);
      part.set(bytes.subarray(pos + 6, pos + 8), 6);
      part.set(encoded, 8);
      edited = true;
    }
    parts.push(part);
    pos = end;
  }
  if (!edited) return null;
  const frame = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  parts.reduce((offset, part) => {
    frame.set(part, offset);
    return offset + part.length;
  }, 0);
  return frame;
};

export function installPrivacy(rt: Runtime, settings: FMessSettings): PrivacyHandle {
  const { doc } = rt;
  const state: PrivacyState = {
    blockTyping: Boolean(settings.blockTyping),
    hideAvatars: false,
    redactMode: false,
  };

  const avatarStyle = doc.createElement('style');
  avatarStyle.textContent = `
    html[${ATTR_HIDE_AVATARS}] ${AVATAR_PLACES} :is(img:not([src*="emoji.php"]), svg image):not([${ATTR_AVATAR}]) { visibility: hidden !important; }
  `;
  rt.withRoot((root) => root.append(avatarStyle));

  const initialPictures = createInitialPictureCache();
  const initialPicture = (name: string): string => initialPictures.get(name);

  const pictureName = (picture: Element): string | null | undefined => {
    const box = picture.getBoundingClientRect();
    if (!box.width || Math.abs(box.width - box.height) > 2 || box.width > 100) return box.width ? null : undefined;
    const row = picture.closest('[role="navigation"] [role="row"]');
    if (row) {
      return picture.tagName === 'IMG'
        ? (row.querySelector('a[role="link"] span[dir="auto"]')?.textContent ?? '')
        : (picture.closest('svg')?.getAttribute('aria-label') ?? '');
    }
    const header = picture.closest('[data-fmess-ui="chat-header"]');
    if (header) return header.querySelector('h1, h2, h3')?.textContent ?? '';
    if (picture.closest('[role="log"]')) {
      return box.width > 40 ? null : box.width > 20 ? (picture.getAttribute('alt') ?? '') : '';
    }
    return picture.closest('svg')?.getAttribute('aria-label') ?? picture.getAttribute('alt') ?? '';
  };

  const coverPicture = (picture: Element): void => {
    const name = pictureName(picture);
    if (name === undefined) return;
    if (name === null) {
      picture.setAttribute(ATTR_AVATAR, 'none');
      return;
    }
    const url = initialPicture(name);
    if (picture.tagName === 'IMG') {
      (picture as HTMLElement).style.setProperty('content', `url("${url}")`, 'important');
    } else {
      if (!picture.hasAttribute(ATTR_AVATAR_ORIG_HREF)) {
        picture.setAttribute(
          ATTR_AVATAR_ORIG_HREF,
          picture.getAttribute('href') ?? picture.getAttribute('xlink:href') ?? '',
        );
      }
      picture.setAttribute('href', url);
    }
    picture.setAttribute(ATTR_AVATAR, 'initial');
  };

  const uncoverPicture = (picture: Element): void => {
    if (picture.tagName === 'IMG') {
      (picture as HTMLElement).style.removeProperty('content');
    } else if (picture.hasAttribute(ATTR_AVATAR_ORIG_HREF)) {
      picture.setAttribute('href', picture.getAttribute(ATTR_AVATAR_ORIG_HREF) ?? '');
      picture.removeAttribute(ATTR_AVATAR_ORIG_HREF);
    }
    picture.removeAttribute(ATTR_AVATAR);
  };

  const coverPicturesIn = (root: ParentNode): void => {
    if (!state.hideAvatars) return;
    for (const picture of root.querySelectorAll(
      `${AVATAR_PLACES} :is(img:not([src*="emoji.php"]), svg image):not([${ATTR_AVATAR}])`,
    )) {
      coverPicture(picture);
    }
  };

  const pendingAvatars = new Set<Element>();
  let avatarRetries = 0;
  let pictureFrame = 0;
  let avatarRetryTimer: ReturnType<typeof rt.setTimeout> | 0 = 0;

  const queueAvatarCandidate = (el: Element): void => {
    if (!state.hideAvatars || el.hasAttribute(ATTR_AVATAR)) return;
    if (!el.matches?.('img, image')) return;
    if (el.tagName === 'IMG' && (el.getAttribute('src') ?? '').includes('emoji.php')) return;
    if (!el.closest?.(AVATAR_PLACES)) return;
    pendingAvatars.add(el);
  };

  const queueAvatarsInNode = (node: Node): void => {
    if (node.nodeType !== 1) return;
    const el = node as Element;
    queueAvatarCandidate(el);
    if (!el.querySelectorAll) return;
    const selector = el.closest?.(AVATAR_PLACES)
      ? AVATAR_IMG_SELECTOR
      : `${AVATAR_PLACES} :is(img:not([src*="emoji.php"]), svg image):not([${ATTR_AVATAR}])`;
    for (const picture of el.querySelectorAll(selector)) pendingAvatars.add(picture);
  };

  const flushPendingAvatars = (): void => {
    pictureFrame = 0;
    if (!state.hideAvatars || pendingAvatars.size === 0) return;
    for (const picture of [...pendingAvatars]) {
      if (!picture.isConnected || picture.hasAttribute(ATTR_AVATAR)) {
        pendingAvatars.delete(picture);
        continue;
      }
      coverPicture(picture);
      if (picture.hasAttribute(ATTR_AVATAR)) pendingAvatars.delete(picture);
    }
    if (pendingAvatars.size > 0) {
      if (avatarRetries < MAX_AVATAR_RETRIES) {
        avatarRetries += 1;
        rt.clearTimeout(avatarRetryTimer);
        avatarRetryTimer = rt.setTimeout(scheduleAvatarFlush, 250);
      } else {
        pendingAvatars.clear();
      }
    }
  };

  const scheduleAvatarFlush = (): void => {
    if (!pictureFrame && pendingAvatars.size > 0) {
      pictureFrame = rt.requestAnimationFrame(flushPendingAvatars);
    }
  };

  const avatarWatcher = new MutationObserver((records) => {
    let added = false;
    for (const { type, target, addedNodes } of records) {
      if (type === 'attributes' && target.nodeType === 1) {
        const el = target as Element;
        if (el.hasAttribute(ATTR_AVATAR)) {
          const source = el.getAttribute('href') ?? el.getAttribute('src') ?? '';
          if (source.startsWith('data:image/svg+xml')) continue;
          if (el.hasAttribute(ATTR_AVATAR_ORIG_HREF)) el.setAttribute(ATTR_AVATAR_ORIG_HREF, source);
          el.removeAttribute(ATTR_AVATAR);
        }
        queueAvatarCandidate(el);
        added = true;
      } else if (type === 'childList') {
        for (const node of addedNodes) queueAvatarsInNode(node);
        if (addedNodes.length > 0) added = true;
      }
    }
    if (added && pendingAvatars.size > 0) {
      avatarRetries = 0;
      scheduleAvatarFlush();
    }
  });

  const setHideAvatars = (hide: boolean): void => {
    if (hide === state.hideAvatars) return;
    state.hideAvatars = hide;
    rt.withRoot((root) => root.toggleAttribute(ATTR_HIDE_AVATARS, hide));
    avatarWatcher.disconnect();
    rt.clearTimeout(avatarRetryTimer);
    avatarRetryTimer = 0;
    rt.cancelAnimationFrame(pictureFrame);
    pictureFrame = 0;
    pendingAvatars.clear();
    avatarRetries = 0;
    if (hide) {
      rt.withRoot((root) =>
        avatarWatcher.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'href'] }),
      );
      coverPicturesIn(doc);
    } else {
      for (const picture of doc.querySelectorAll(`[${ATTR_AVATAR}]`)) uncoverPicture(picture);
    }
  };
  setHideAvatars(Boolean(settings.hideAvatars));

  const redactStyle = doc.createElement('style');
  redactStyle.textContent = `
    /* Redact colors: light mode default, dark mode adapts to deep black and subdued media/avatars */
    html[${ATTR_REDACT}] {
      --fmess-redact-pill: #484a4d;
      --fmess-redact-media: brightness(0.35);
      --fmess-redact-avatar: brightness(0.8);
      --fmess-avatar: linear-gradient(#666, #666) !important;
    }
    html[${ATTR_REDACT}]:is([data-fmess-dark], .__fb-dark-mode) {
      --fmess-redact-pill: #000000;
      --fmess-redact-media: brightness(0.12);
      --fmess-redact-avatar: brightness(0.35);
      --fmess-avatar: linear-gradient(#2d2d2d, #2d2d2d) !important;
    }
    /* Redact contact names, snippet previews, message bubbles, pinned banners, search results, tooltips, and dialog messages with solid charcoal pills */
    html[${ATTR_REDACT}] [role="navigation"] [role="row"] [dir="auto"],
    html[${ATTR_REDACT}] [role="listbox"] [role="option"] [dir="auto"]:not([${ATTR_REDACT_WRAP}]),
    html[${ATTR_REDACT}] [data-fmess-ui="chat-header"] [dir="auto"]:not([role="button"] *),
    html[${ATTR_REDACT}] [role="main"] :is([role="banner"], [data-fmess-ui="pinned-banner"]) :is([dir="auto"], span):not([${ATTR_REDACT_WRAP}]):not([role="button"]):not([role="button"] *),
    html[${ATTR_REDACT}] [role="main"] [role="log"] [dir="auto"]:not([${ATTR_REDACT_WRAP}]),
    html[${ATTR_REDACT}] [role="main"] [data-fmess-ui="details"] > div:first-child [dir="auto"]:not([role="button"] *):not([role="tab"] *):not([role="listitem"] *):not([${ATTR_UNREDACT}]),
    html[${ATTR_REDACT}] [${ATTR_REDACT_ITEM}] [dir="auto"]:not([${ATTR_REDACT_WRAP}]),
    html[${ATTR_REDACT}] [role="dialog"] :is([role="article"], [role="listitem"], [dir="auto"], time):not([role="dialog"] h2 *):not([role="dialog"] [role="heading"] *):not([role="button"] *),
    html[${ATTR_REDACT}] #fmess-account-menu .mm-zone-head-name,
    html[${ATTR_REDACT}] [role="tooltip"] {
      background: var(--fmess-redact-pill) !important;
      color: transparent !important;
      -webkit-text-fill-color: transparent !important;
      text-shadow: none !important;
      border-radius: 4px !important;
      box-decoration-break: clone !important;
      -webkit-box-decoration-break: clone !important;
      padding: 2px 4px !important;
      user-select: none !important;
    }
    /* Ensure all text descendants inside redacted containers have transparent fill so diacritics/spans never poke out */
    html[${ATTR_REDACT}] :is(
      [role="navigation"] [role="row"],
      [role="listbox"] [role="option"],
      [role="main"] :is([role="banner"], [data-fmess-ui="pinned-banner"]),
      [role="main"] [role="log"],
      [data-fmess-ui="chat-header"],
      [${ATTR_REDACT_ITEM}]
    ) [dir="auto"]:not([${ATTR_UNREDACT}]) *,
    html[${ATTR_REDACT}] [role="tooltip"] *,
    html[${ATTR_REDACT}] [role="main"] [data-fmess-ui="details"] > div:first-child [dir="auto"]:not([role="button"] *):not([role="tab"] *):not([role="listitem"] *):not([${ATTR_UNREDACT}]) *,
    html[${ATTR_REDACT}] [role="dialog"] [dir="auto"]:not([role="dialog"] h2 *):not([role="dialog"] [role="heading"] *):not([role="button"] *) * {
      color: transparent !important;
      -webkit-text-fill-color: transparent !important;
      text-shadow: none !important;
    }
    /* Hide image emojis inside redacted text spans */
    html[${ATTR_REDACT}] :is(
      [role="navigation"] [role="row"],
      [role="listbox"] [role="option"],
      [role="main"] :is([role="banner"], [data-fmess-ui="pinned-banner"]),
      [role="main"] [role="log"],
      [data-fmess-ui="chat-header"],
      [${ATTR_REDACT_ITEM}]
    ) [dir="auto"]:not([${ATTR_UNREDACT}]) img,
    html[${ATTR_REDACT}] [role="main"] [data-fmess-ui="details"] > div:first-child [dir="auto"]:not([role="button"] *):not([role="tab"] *):not([role="listitem"] *):not([${ATTR_UNREDACT}]) img,
    html[${ATTR_REDACT}] [role="dialog"] [dir="auto"]:not([role="dialog"] h2 *):not([role="dialog"] [role="heading"] *):not([role="button"] *) img {
      opacity: 0 !important;
      visibility: hidden !important;
    }
    /* Redact message reactions attached to bubbles */
    html[${ATTR_REDACT}] [role="main"] [role="log"] [role="button"]:is([${ATTR_REDACT_REACTION}], [aria-label*="reaction" i], [aria-label*="cảm xúc" i]),
    html[${ATTR_REDACT}] [role="main"] [role="log"] [role="button"] img[src*="emoji.php"] {
      filter: grayscale(1) contrast(0) brightness(0.6) !important;
    }
    /* Exclude composer input and buttons so composition remains visible.
       Their colors stay Messenger's or the theme's: a forced "inherit" took
       the page's black, and the buttons went dark on a dark chat. */
    html[${ATTR_REDACT}] :is([role="textbox"], [role="textbox"] *, input, textarea, [data-fmess-ui="composer"], [data-fmess-ui="composer"] *) {
      -webkit-text-fill-color: initial !important;
      user-select: auto !important;
    }
    /* Specifically preserve Profile, Notifications/Mute, and Search action buttons and labels in details sidebar */
    html[${ATTR_REDACT}] [${ATTR_UNREDACT}],
    html[${ATTR_REDACT}] [${ATTR_UNREDACT}] * {
      background: transparent !important;
      color: var(--primary-text, inherit) !important;
      -webkit-text-fill-color: currentColor !important;
      user-select: auto !important;
    }
    /* Redact media (photos, videos, lightbox viewer, previews) synchronously on DOM insertion without route delay */
    html[${ATTR_REDACT}] :is(img:not([src*="emoji.php"]), video) {
      filter: contrast(0) var(--fmess-redact-media) !important;
      user-select: none !important;
    }
    /* Redact avatars: flat gray circle without entropy (higher specificity overrides general media rule) */
    html[${ATTR_REDACT}] #fmess-account,
    html[${ATTR_REDACT}] #fmess-account-menu .mm-zone-avatar,
    html[${ATTR_REDACT}] :is([role="navigation"] [role="row"], [role="listbox"] [role="option"], [data-fmess-ui="chat-header"], [role="log"], [data-fmess-ui="details"] > div:first-child, [${ATTR_REDACT_ITEM}], [role="dialog"], [role="complementary"]) :is(img:not([src*="emoji.php"]), svg image, [role="img"]:not([aria-label*="emoji"])) {
      filter: grayscale(1) contrast(0) var(--fmess-redact-avatar) !important;
    }
    html[${ATTR_REDACT}] #fmess-account-menu .mm-zone-avatar {
      background: var(--fmess-avatar) !important;
      color: transparent !important;
    }
  `;

  let accountName: string | null = null;
  const setAccountName = (name: string): void => {
    accountName = name;
    rt.withRoot((root) => root.setAttribute(ATTR_NAME, state.redactMode ? '' : name));
  };
  const syncAccountName = (root: Element | null): void => {
    if (!root) return;
    if (state.redactMode) {
      const current = root.getAttribute(ATTR_NAME);
      if (current) {
        accountName = current;
        root.setAttribute(ATTR_NAME, '');
      }
    } else if (accountName !== null) {
      if (root.hasAttribute(ATTR_NAME)) root.setAttribute(ATTR_NAME, accountName);
      accountName = null;
    }
  };

  const updateRedactions = (root: Document = doc): void => {
    if (!state.redactMode) return;
    syncAccountName(root.documentElement ?? (typeof document !== 'undefined' ? document.documentElement : null));
    const details = root.querySelector?.('[data-fmess-ui="details"]');
    if (details) {
      const hasSearchInput = Boolean(details.querySelector('input'));
      for (const btn of details.querySelectorAll('[role="button"]')) {
        const isSearchResult =
          hasSearchInput &&
          !btn.hasAttribute('aria-expanded') &&
          Boolean(btn.querySelector('h3[dir="auto"], h3 [dir="auto"]'));
        if (isSearchResult) {
          if (!btn.hasAttribute(ATTR_REDACT_ITEM)) btn.setAttribute(ATTR_REDACT_ITEM, '');
        } else if (btn.hasAttribute(ATTR_REDACT_ITEM)) {
          btn.removeAttribute(ATTR_REDACT_ITEM);
        }
      }
    }
    const detailsTop = root.querySelector?.('[data-fmess-ui="details"] > div:first-child');
    if (detailsTop) {
      for (const btn of detailsTop.querySelectorAll('[role="button"]:not([aria-expanded])')) {
        if (btn.querySelector('[dir="auto"]')) continue;
        const label = btn.parentElement?.querySelector('[dir="auto"]');
        if (label && !label.closest(`[${ATTR_REDACT_ITEM}]`) && !label.hasAttribute(ATTR_UNREDACT)) {
          label.setAttribute(ATTR_UNREDACT, '');
        }
      }
      for (const span of detailsTop.querySelectorAll('[dir="auto"]')) {
        if (span.closest(`[${ATTR_REDACT_ITEM}]`)) continue;
        const text = span.textContent?.trim().toLowerCase() ?? '';
        if (
          ['profile', 'trang cá nhân', 'notifications', 'thông báo', 'mute', 'tắt thông báo', 'search', 'tìm kiếm'].includes(
            text,
          ) &&
          !span.hasAttribute(ATTR_UNREDACT)
        ) {
          span.setAttribute(ATTR_UNREDACT, '');
        }
      }
    }
    const main = root.querySelector?.('[role="main"]') ?? doc.querySelector('[role="main"]');
    if (main) {
      const header = main.querySelector('[data-fmess-ui="chat-header"]');
      const log = main.querySelector('[role="log"]');
      if (header && log) {
        let curr: Element | null = log;
        while (curr && curr !== header.parentElement && curr !== main) {
          let prev: Element | null = curr.previousElementSibling;
          while (prev) {
            if (!prev.contains(header) && prev !== header && !prev.hasAttribute(ATTR_UI)) {
              markAttr(prev, 'pinned-banner', rt.win);
            }
            prev = prev.previousElementSibling;
          }
          curr = curr.parentElement;
        }
        let next = header.nextElementSibling;
        while (next && !next.contains(log)) {
          if (!next.hasAttribute(ATTR_UI)) markAttr(next, 'pinned-banner', rt.win);
          next = next.nextElementSibling;
        }
      }
    }
    const syncFlag = (el: Element, attr: string, on: boolean): void => {
      if (el.hasAttribute(attr) !== on) {
        if (on) el.setAttribute(attr, '');
        else el.removeAttribute(attr);
      }
    };
    for (const el of root.querySelectorAll?.(
      `[role="listbox"] [role="option"] [dir="auto"], [role="main"] [role="log"] [dir="auto"], [${ATTR_REDACT_ITEM}] [dir="auto"]`,
    ) ?? []) {
      syncFlag(el, ATTR_REDACT_WRAP, Boolean(el.querySelector('[dir="auto"]')));
    }
    for (const el of root.querySelectorAll?.(
      '[role="main"] [role="banner"] [dir="auto"], [role="main"] [role="banner"] span, [role="main"] [data-fmess-ui="pinned-banner"] [dir="auto"], [role="main"] [data-fmess-ui="pinned-banner"] span',
    ) ?? []) {
      syncFlag(el, ATTR_REDACT_WRAP, Boolean(el.querySelector('[dir="auto"], span')));
    }
    for (const btn of root.querySelectorAll?.('[role="main"] [role="log"] [role="button"]') ?? []) {
      syncFlag(btn, ATTR_REDACT_REACTION, Boolean(btn.querySelector('img[src*="emoji.php"]')));
    }
  };

  let redactFrame = 0;
  const redactWatcher = new MutationObserver((records) => {
    if (redactFrame) return;
    const relevant = records.some((record) => {
      const target = record.target.nodeType === 1 ? (record.target as Element) : record.target.parentElement;
      if (target?.closest?.('[role="navigation"]')) return false;
      if (record.type === 'attributes') return true;
      if (target?.closest?.('[role="textbox"], [data-fmess-ui="composer"]')) return false;
      return record.addedNodes.length > 0 || record.removedNodes.length > 0;
    });
    if (!relevant) return;
    redactFrame = rt.requestAnimationFrame(() => {
      redactFrame = 0;
      updateRedactions(doc);
    });
  });

  const setRedactMode = (enabled: boolean): void => {
    if (enabled === state.redactMode) return;
    state.redactMode = enabled;
    rt.withRoot((root) => {
      root.toggleAttribute(ATTR_REDACT, enabled);
      syncAccountName(root);
      if (enabled) root.append(redactStyle);
      else redactStyle.remove();
    });
    redactWatcher.disconnect();
    rt.cancelAnimationFrame(redactFrame);
    redactFrame = 0;
    if (enabled) {
      rt.withRoot((root) =>
        redactWatcher.observe(root, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: [ATTR_UI],
        }),
      );
      updateRedactions(doc);
    } else {
      for (const el of doc.querySelectorAll(`[${ATTR_UNREDACT}]`)) el.removeAttribute(ATTR_UNREDACT);
      for (const el of doc.querySelectorAll(`[${ATTR_REDACT_ITEM}]`)) el.removeAttribute(ATTR_REDACT_ITEM);
      for (const el of doc.querySelectorAll(`[${ATTR_REDACT_WRAP}]`)) el.removeAttribute(ATTR_REDACT_WRAP);
      for (const el of doc.querySelectorAll(`[${ATTR_REDACT_REACTION}]`)) el.removeAttribute(ATTR_REDACT_REACTION);
      for (const el of doc.querySelectorAll(`[${ATTR_UI}="pinned-banner"]`)) {
        unmarkAttr(el, 'pinned-banner', rt.win);
      }
    }
  };
  setRedactMode(Boolean(settings.redactMode));

  const nativeSend = WebSocket.prototype.send;
  WebSocket.prototype.send = function (this: WebSocket, data: string | ArrayBufferLike | Blob | ArrayBufferView) {
    const bytes =
      !state.blockTyping || !String(this.url).includes('/ws/lightspeed')
        ? null
        : data instanceof ArrayBuffer
          ? new Uint8Array(data)
          : ArrayBuffer.isView(data)
            ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
            : null;
    const edited = bytes && editTypingFrame(bytes);
    return nativeSend.call(this, (edited ?? data) as string | Blob | BufferSource);
  };

  const nativePostMessage = MessagePort.prototype.postMessage;
  MessagePort.prototype.postMessage = function (
    this: MessagePort,
    message: unknown,
    optionsOrTransfer?: unknown,
  ) {
    let nextMessage = message;
    if (
      state.blockTyping &&
      Array.isArray(message) &&
      message.some((item: { content?: { name?: string } }) => item?.content?.name === CHAT_STATE)
    ) {
      nextMessage = message.map((item: { content?: { name?: string; arg?: Record<string, unknown> } }) =>
        item?.content?.name === CHAT_STATE && item.content.arg?.state !== CHAT_IDLE
          ? { ...item, content: { ...item.content, arg: { ...item.content.arg, state: CHAT_IDLE } } }
          : item,
      );
    }
    return nativePostMessage.call(this, nextMessage, optionsOrTransfer as StructuredSerializeOptions);
  };

  return {
    state,
    setBlockTyping: (enabled) => {
      state.blockTyping = enabled;
    },
    setHideAvatars,
    setRedactMode,
    setAccountName,
  };
}
