import { chatLinks } from '../dom/queries.ts';
import type { Runtime, TimerId } from '../runtime.ts';
import { ATTR_AVATAR_ORIG_HREF, ATTR_DARK, ATTR_HIDE_AVATARS, ATTR_REDACT } from '../theme/contract.ts';

export const HUD_DELAY_MS = 140;
export const MAX_MRU_HISTORY = 30;
export const MAX_HUD_ITEMS = 8;
export const MAX_META_CACHE = 64;
export const ID_MRU_SWITCHER = 'fmess-mru-switcher';
export const ID_MRU_STYLE = 'fmess-mru-style';

const AVATAR_COLOURS = ['#c4314b', '#e3008c', '#8764b8', '#4f6bed', '#0078d4', '#038387', '#498205', '#ca5010'];

export interface MruChatEntry {
  key: string;
  href: string;
  title: string;
  avatarUrl: string | null;
}

export interface MruPrivacyState {
  hideAvatars: boolean;
  redactMode: boolean;
}

export interface MruSwitcherDeps {
  onChatsPage: () => boolean;
  isViewerOpen: () => boolean;
  getPrivacyState: () => MruPrivacyState;
  hudDelayMs?: number;
  maxHistory?: number;
  maxHudItems?: number;
  navigateTo?: (entry: MruChatEntry) => void;
}

export interface MruSwitcherHandle {
  recordRoute: (pathname: string) => void;
  handleTabKeyDown: (event: KeyboardEvent) => boolean;
  isActive: () => boolean;
  isHudVisible: () => boolean;
  cancel: () => void;
  getHistory: () => string[];
  getSnapshot: () => Array<{ key: string; selected: boolean }>;
  getMetaCacheSize: () => number;
  syncPrivacy: () => void;
  dispose: () => void;
}

interface CycleSession {
  snapshot: MruChatEntry[];
  selectedIndex: number;
  tabCount: number;
  hudVisible: boolean;
  hudTimer: TimerId | 0;
  previousFocus: Element | null;
}

/** Extracts the normalized thread ID from `/messages/(?:e2ee/)?t/<threadId>`. */
export function extractThreadKey(pathOrHref: string | null | undefined): string | null {
  if (!pathOrHref) return null;
  let pathname = pathOrHref;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(pathOrHref)) {
    try {
      pathname = new URL(pathOrHref).pathname;
    } catch {
      return null;
    }
  }
  const match = pathname.match(/^\/messages\/(?:e2ee\/)?t\/([^/?#]+)/);
  return match?.[1] ?? null;
}

/** Normalizes a thread href to a clean pathname, falling back to `/messages/t/<key>/`. */
export function normalizeThreadHref(pathOrHref: string | null | undefined, fallbackKey: string): string {
  if (pathOrHref) {
    let pathname = pathOrHref;
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(pathOrHref)) {
      try {
        pathname = new URL(pathOrHref).pathname;
      } catch {
        pathname = '';
      }
    }
    if (/^\/messages\/(?:e2ee\/)?t\/[^/?#]+/.test(pathname)) {
      return pathname.endsWith('/') ? pathname : `${pathname}/`;
    }
  }
  return `/messages/t/${fallbackKey}/`;
}

/** Wraps an index cleanly into `[0, length)`. */
export function wrapIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  return ((index % length) + length) % length;
}

/** Computes a deterministic initial glyph and background color for a chat title. */
export function initialForTitle(title: string): { letter: string; color: string } {
  const trimmed = title.trim();
  const letter = (trimmed.match(/[\p{L}\p{N}]/u)?.[0] ?? '').toLocaleUpperCase();
  const color = letter
    ? (AVATAR_COLOURS[
        [...trimmed].reduce((hash, c) => (hash * 31 + c.codePointAt(0)!) >>> 0, 7) % AVATAR_COLOURS.length
      ] ?? '#64748b')
    : '#64748b';
  return { letter: letter || '•', color };
}

const isUsableAvatarUrl = (src: string | null | undefined): src is string => {
  if (!src) return false;
  if (src.includes('emoji.php')) return false;
  if (src.startsWith('data:image/svg+xml')) return false;
  return true;
};

const readTitleFromLink = (link: HTMLAnchorElement): string => {
  const spans = link.querySelectorAll('span[dir="auto"]');
  for (const span of spans) {
    const text = span.textContent?.trim();
    if (text) return text;
  }
  const row = link.closest('[role="row"]');
  if (row) {
    for (const span of row.querySelectorAll('span[dir="auto"]')) {
      const text = span.textContent?.trim();
      if (text) return text;
    }
  }
  return '';
};

const readAvatarFromContainer = (container: Element | null | undefined): string | null => {
  if (!container) return null;
  for (const img of container.querySelectorAll<HTMLImageElement>('img:not([src*="emoji.php"])')) {
    const src = img.currentSrc || img.getAttribute('src') || img.src;
    if (isUsableAvatarUrl(src)) return src;
  }
  for (const svgImg of container.querySelectorAll('svg image')) {
    const orig = svgImg.getAttribute(ATTR_AVATAR_ORIG_HREF);
    const href = orig || svgImg.getAttribute('href') || svgImg.getAttribute('xlink:href');
    if (isUsableAvatarUrl(href)) return href;
  }
  return null;
};

const readActiveHeaderMeta = (doc: Document): { title: string; avatarUrl: string | null } => {
  const header = doc.querySelector('[data-fmess-ui="chat-header"]') ?? doc.querySelector('[role="main"]');
  if (!header) return { title: '', avatarUrl: null };
  const heading = header.querySelector('h1, h2, h3');
  const title = heading?.textContent?.trim() ?? '';
  const avatarUrl = readAvatarFromContainer(header);
  return { title, avatarUrl };
};

const HUD_CSS = `
#${ID_MRU_SWITCHER} {
  --fmess-mru-bg: rgba(255, 255, 255, 0.84);
  --fmess-mru-border: rgba(15, 23, 42, 0.11);
  --fmess-mru-shadow: 0 20px 50px rgba(15, 23, 42, 0.16), 0 4px 12px rgba(15, 23, 42, 0.06), inset 0 1px 0 rgba(255, 255, 255, 0.72);
  --fmess-mru-text: #0f172a;
  --fmess-mru-muted: #64748b;
  --fmess-mru-accent: #4f46e5;
  --fmess-mru-selected-bg: rgba(79, 70, 229, 0.11);
  --fmess-mru-selected-border: rgba(79, 70, 229, 0.34);
  --fmess-mru-selected-text: #1e1b4b;
  --fmess-mru-pill-bg: rgba(15, 23, 42, 0.05);
  --fmess-mru-pill-border: rgba(15, 23, 42, 0.10);
  --fmess-mru-redact-pill: #484a4d;
  --fmess-mru-redact-avatar: #6b7280;

  position: fixed !important;
  top: 50% !important;
  left: 50% !important;
  transform: translate(-50%, -50%) scale(0.98) !important;
  z-index: 2147483645 !important;
  width: min(360px, calc(100vw - 32px)) !important;
  max-height: min(440px, calc(100vh - 48px)) !important;
  display: flex !important;
  flex-direction: column !important;
  gap: 6px !important;
  padding: 10px !important;
  margin: 0 !important;
  box-sizing: border-box !important;
  border-radius: 16px !important;
  background: var(--fmess-mru-bg) !important;
  backdrop-filter: blur(22px) saturate(180%) !important;
  -webkit-backdrop-filter: blur(22px) saturate(180%) !important;
  border: 1px solid var(--fmess-mru-border) !important;
  box-shadow: var(--fmess-mru-shadow) !important;
  color: var(--fmess-mru-text) !important;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif !important;
  font-size: 13.5px !important;
  line-height: 1.3 !important;
  opacity: 0 !important;
  pointer-events: auto !important;
  user-select: none !important;
  transition: opacity 90ms ease-out, transform 90ms ease-out !important;
}

#${ID_MRU_SWITCHER}[data-open="1"] {
  opacity: 1 !important;
  transform: translate(-50%, -50%) scale(1) !important;
}

html:is([${ATTR_DARK}], .__fb-dark-mode) #${ID_MRU_SWITCHER} {
  --fmess-mru-bg: rgba(20, 22, 30, 0.84);
  --fmess-mru-border: rgba(255, 255, 255, 0.12);
  --fmess-mru-shadow: 0 24px 60px rgba(0, 0, 0, 0.52), 0 4px 14px rgba(0, 0, 0, 0.32), inset 0 1px 0 rgba(255, 255, 255, 0.08);
  --fmess-mru-text: #f8fafc;
  --fmess-mru-muted: #94a3b8;
  --fmess-mru-accent: #6366f1;
  --fmess-mru-selected-bg: rgba(99, 102, 241, 0.22);
  --fmess-mru-selected-border: rgba(129, 140, 248, 0.45);
  --fmess-mru-selected-text: #ffffff;
  --fmess-mru-pill-bg: rgba(255, 255, 255, 0.07);
  --fmess-mru-pill-border: rgba(255, 255, 255, 0.12);
  --fmess-mru-redact-pill: #000000;
  --fmess-mru-redact-avatar: #2d2d2d;
}

#${ID_MRU_SWITCHER} .fmess-mru-header {
  display: flex !important;
  align-items: center !important;
  justify-content: space-between !important;
  padding: 2px 6px 4px !important;
  gap: 8px !important;
}

#${ID_MRU_SWITCHER} .fmess-mru-heading {
  font-size: 11px !important;
  font-weight: 600 !important;
  letter-spacing: 0.04em !important;
  text-transform: uppercase !important;
  color: var(--fmess-mru-muted) !important;
}

#${ID_MRU_SWITCHER} .fmess-mru-hints {
  display: flex !important;
  align-items: center !important;
  gap: 4px !important;
}

#${ID_MRU_SWITCHER} .fmess-mru-kbd {
  font-size: 10px !important;
  font-weight: 600 !important;
  padding: 1px 5px !important;
  border-radius: 5px !important;
  color: var(--fmess-mru-muted) !important;
  background: var(--fmess-mru-pill-bg) !important;
  border: 1px solid var(--fmess-mru-pill-border) !important;
}

#${ID_MRU_SWITCHER} .fmess-mru-list {
  display: flex !important;
  flex-direction: column !important;
  gap: 2px !important;
  overflow-y: auto !important;
  max-height: 360px !important;
}

#${ID_MRU_SWITCHER} .fmess-mru-item {
  position: relative !important;
  display: flex !important;
  align-items: center !important;
  gap: 10px !important;
  padding: 7px 10px !important;
  border-radius: 10px !important;
  border: 1px solid transparent !important;
  background: transparent !important;
  color: var(--fmess-mru-text) !important;
  cursor: pointer !important;
  box-sizing: border-box !important;
  min-height: 42px !important;
}

#${ID_MRU_SWITCHER} .fmess-mru-item[aria-selected="true"] {
  background: var(--fmess-mru-selected-bg) !important;
  border-color: var(--fmess-mru-selected-border) !important;
  color: var(--fmess-mru-selected-text) !important;
}

#${ID_MRU_SWITCHER} .fmess-mru-item[aria-selected="true"]::before {
  content: "" !important;
  position: absolute !important;
  left: 3px !important;
  top: 8px !important;
  bottom: 8px !important;
  width: 3px !important;
  border-radius: 999px !important;
  background: var(--fmess-mru-accent) !important;
}

#${ID_MRU_SWITCHER} .fmess-mru-avatar {
  width: 28px !important;
  height: 28px !important;
  border-radius: 50% !important;
  flex: 0 0 28px !important;
  overflow: hidden !important;
  display: flex !important;
  align-items: center !important;
  justify-content: center !important;
  font-size: 12px !important;
  font-weight: 600 !important;
  color: #ffffff !important;
  background: var(--fmess-mru-accent) !important;
}

#${ID_MRU_SWITCHER} .fmess-mru-avatar-img {
  width: 100% !important;
  height: 100% !important;
  object-fit: cover !important;
  display: block !important;
}

#${ID_MRU_SWITCHER} .fmess-mru-title {
  flex: 1 1 auto !important;
  min-width: 0 !important;
  overflow: hidden !important;
  text-overflow: ellipsis !important;
  white-space: nowrap !important;
  font-size: 13.5px !important;
  font-weight: 500 !important;
}

#${ID_MRU_SWITCHER} .fmess-mru-item[aria-selected="true"] .fmess-mru-title {
  font-weight: 600 !important;
}

#${ID_MRU_SWITCHER} .fmess-mru-badge {
  flex: 0 0 auto !important;
  font-size: 10.5px !important;
  font-weight: 500 !important;
  color: var(--fmess-mru-muted) !important;
  padding: 1px 6px !important;
  border-radius: 999px !important;
  background: var(--fmess-mru-pill-bg) !important;
}

html[${ATTR_HIDE_AVATARS}] #${ID_MRU_SWITCHER} .fmess-mru-avatar-img {
  display: none !important;
}

html[${ATTR_REDACT}] #${ID_MRU_SWITCHER} .fmess-mru-title,
#${ID_MRU_SWITCHER}[data-redacted="1"] .fmess-mru-title {
  background: var(--fmess-mru-redact-pill) !important;
  color: transparent !important;
  -webkit-text-fill-color: transparent !important;
  border-radius: 4px !important;
  max-width: 68% !important;
  flex: 0 1 auto !important;
  padding: 1px 4px !important;
  text-shadow: none !important;
}

html[${ATTR_REDACT}] #${ID_MRU_SWITCHER} .fmess-mru-avatar,
#${ID_MRU_SWITCHER}[data-redacted="1"] .fmess-mru-avatar {
  background: var(--fmess-mru-redact-avatar) !important;
  color: transparent !important;
  -webkit-text-fill-color: transparent !important;
}

html[${ATTR_REDACT}] #${ID_MRU_SWITCHER} .fmess-mru-avatar-img,
#${ID_MRU_SWITCHER}[data-redacted="1"] .fmess-mru-avatar-img {
  opacity: 0 !important;
  visibility: hidden !important;
}

html[data-fmess-motion="off"] #${ID_MRU_SWITCHER},
html[data-fmess-motion="off"] #${ID_MRU_SWITCHER} * {
  transition-duration: 0.01ms !important;
  animation-duration: 0.01ms !important;
}

@media (prefers-reduced-motion: reduce) {
  html:not([data-fmess-motion="on"]) #${ID_MRU_SWITCHER},
  html:not([data-fmess-motion="on"]) #${ID_MRU_SWITCHER} * {
    transition-duration: 0.01ms !important;
    animation-duration: 0.01ms !important;
  }
}
`;

export function createMruSwitcher(rt: Runtime, deps: MruSwitcherDeps): MruSwitcherHandle {
  const { win, doc, loc } = rt;
  const hudDelayMs = deps.hudDelayMs ?? HUD_DELAY_MS;
  const maxHistory = deps.maxHistory ?? MAX_MRU_HISTORY;
  const maxHudItems = deps.maxHudItems ?? MAX_HUD_ITEMS;
  const maxMetaCache = Math.max(MAX_META_CACHE, maxHistory + maxHudItems);

  const mruKeys: string[] = [];
  const metaByKey = new Map<string, MruChatEntry>();
  let session: CycleSession | null = null;
  let hudEl: HTMLElement | null = null;
  let styleEl: HTMLStyleElement | null = null;
  let disposed = false;

  const ensureStyle = (): void => {
    if (styleEl?.isConnected) return;
    styleEl = doc.createElement('style');
    styleEl.id = ID_MRU_STYLE;
    styleEl.textContent = HUD_CSS;
    rt.withRoot((root) => {
      if (!disposed && styleEl && !styleEl.isConnected) root.append(styleEl);
    });
  };

  const promoteKey = (key: string): void => {
    const idx = mruKeys.indexOf(key);
    if (idx === 0) return;
    if (idx > 0) mruKeys.splice(idx, 1);
    mruKeys.unshift(key);
    if (mruKeys.length > maxHistory) mruKeys.length = maxHistory;
  };

  const upsertMeta = (entry: Partial<MruChatEntry> & { key: string }): MruChatEntry => {
    const prev = metaByKey.get(entry.key);
    const next: MruChatEntry = {
      key: entry.key,
      href: entry.href ? normalizeThreadHref(entry.href, entry.key) : (prev?.href ?? `/messages/t/${entry.key}/`),
      title: entry.title && entry.title.trim() ? entry.title.trim() : (prev?.title ?? ''),
      avatarUrl: entry.avatarUrl ?? prev?.avatarUrl ?? null,
    };
    metaByKey.set(entry.key, next);
    return next;
  };

  const scanVisibleChats = (): MruChatEntry[] => {
    const seen = new Set<string>();
    const list: MruChatEntry[] = [];
    for (const link of chatLinks(doc)) {
      const rawHref = link.getAttribute('href') || link.href;
      const key = extractThreadKey(rawHref);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const title = readTitleFromLink(link);
      const avatarUrl = readAvatarFromContainer(link.closest('[role="row"]') ?? link);
      const meta = upsertMeta({
        key,
        href: normalizeThreadHref(rawHref, key),
        title,
        avatarUrl,
      });
      list.push(meta);
    }
    return list;
  };

  const pruneMeta = (visible: MruChatEntry[], extraKey?: string | null): void => {
    if (metaByKey.size <= maxMetaCache) return;
    const keep = new Set<string>(mruKeys);
    for (const item of visible) keep.add(item.key);
    if (session) {
      for (const item of session.snapshot) keep.add(item.key);
    }
    if (extraKey) keep.add(extraKey);
    for (const key of metaByKey.keys()) {
      if (!keep.has(key)) metaByKey.delete(key);
    }
  };

  const recordRoute = (pathname: string): void => {
    const key = extractThreadKey(pathname);
    if (!key) return;
    if (session) return;
    promoteKey(key);
    const visible = scanVisibleChats();
    const matched = visible.find((item) => item.key === key);
    if (matched) {
      upsertMeta({ key, href: normalizeThreadHref(pathname, key), title: matched.title, avatarUrl: matched.avatarUrl });
      pruneMeta(visible, key);
      return;
    }
    const header = readActiveHeaderMeta(doc);
    upsertMeta({
      key,
      href: normalizeThreadHref(pathname, key),
      title: header.title,
      avatarUrl: header.avatarUrl,
    });
    pruneMeta(visible, key);
  };

  const buildSnapshot = (): MruChatEntry[] => {
    const visible = scanVisibleChats();
    const currentKey = extractThreadKey(loc.pathname);
    if (currentKey && !visible.some((item) => item.key === currentKey)) {
      const header = readActiveHeaderMeta(doc);
      upsertMeta({
        key: currentKey,
        href: normalizeThreadHref(loc.pathname, currentKey),
        title: header.title,
        avatarUrl: header.avatarUrl,
      });
    }

    const orderedKeys: string[] = [];
    const seen = new Set<string>();
    const addKey = (key: string | null): void => {
      if (!key || seen.has(key) || orderedKeys.length >= maxHudItems) return;
      seen.add(key);
      orderedKeys.push(key);
    };

    addKey(currentKey);
    for (const key of mruKeys) addKey(key);
    for (const item of visible) addKey(item.key);

    const snapshot = orderedKeys.map((key) => {
      const cached = metaByKey.get(key);
      return {
        key,
        href: cached?.href ?? `/messages/t/${key}/`,
        title: cached?.title || rt.say('Conversation', 'Cuộc trò chuyện'),
        avatarUrl: cached?.avatarUrl ?? null,
      };
    });
    pruneMeta(visible, currentKey);
    return snapshot;
  };

  const defaultNavigateTo = (entry: MruChatEntry): void => {
    // 1. Prefer clicking a live mounted anchor in the visible chat list.
    for (const link of chatLinks(doc)) {
      if (extractThreadKey(link.getAttribute('href') || link.href) === entry.key) {
        link.click();
        return;
      }
    }
    // 2. Check any mounted anchor in the navigation pane (e.g., pinned or offscreen row).
    const navLinks = doc.querySelectorAll<HTMLAnchorElement>('[role="navigation"] a[href*="/messages/"]');
    for (const link of navLinks) {
      if (extractThreadKey(link.getAttribute('href') || link.href) === entry.key) {
        link.click();
        return;
      }
    }
    // 3. Virtualized/unmounted fallback: SPA history transition + popstate without page reload.
    if (typeof win.history?.pushState === 'function') {
      win.history.pushState(null, '', entry.href);
      if (typeof PopStateEvent === 'function') {
        win.dispatchEvent(new PopStateEvent('popstate'));
      } else {
        win.dispatchEvent(new Event('popstate'));
      }
    }
  };

  const navigateTo = (entry: MruChatEntry): void => {
    if (deps.navigateTo) deps.navigateTo(entry);
    else defaultNavigateTo(entry);
  };

  const unmountHud = (): void => {
    if (hudEl) {
      hudEl.remove();
      hudEl = null;
    }
  };

  const renderHud = (): void => {
    if (!session || !session.hudVisible) return;
    ensureStyle();
    const privacy = deps.getPrivacyState();
    const redact = Boolean(privacy.redactMode || doc.documentElement?.hasAttribute(ATTR_REDACT));
    const hideAvatars = Boolean(privacy.hideAvatars || doc.documentElement?.hasAttribute(ATTR_HIDE_AVATARS));

    if (!hudEl) {
      hudEl = doc.createElement('div');
      hudEl.id = ID_MRU_SWITCHER;
      hudEl.setAttribute('role', 'listbox');
      hudEl.setAttribute('aria-label', rt.say('Recent chats', 'Đoạn chat gần đây'));
      rt.withRoot((root) => {
        if (hudEl && !hudEl.isConnected && session?.hudVisible) root.append(hudEl);
      });
    }

    hudEl.setAttribute('data-open', '1');
    if (redact) hudEl.setAttribute('data-redacted', '1');
    else hudEl.removeAttribute('data-redacted');

    hudEl.textContent = '';

    const header = doc.createElement('div');
    header.className = 'fmess-mru-header';
    const heading = doc.createElement('span');
    heading.className = 'fmess-mru-heading';
    heading.textContent = rt.say('Recent chats', 'Đoạn chat gần đây');
    const hints = doc.createElement('div');
    hints.className = 'fmess-mru-hints';
    for (const label of ['Tab', 'Esc']) {
      const kbd = doc.createElement('span');
      kbd.className = 'fmess-mru-kbd';
      kbd.textContent = label;
      hints.append(kbd);
    }
    header.append(heading, hints);

    const list = doc.createElement('div');
    list.className = 'fmess-mru-list';

    const activeSession = session;
    activeSession.snapshot.forEach((entry, index) => {
      const row = doc.createElement('div');
      row.className = 'fmess-mru-item';
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', index === activeSession.selectedIndex ? 'true' : 'false');
      row.setAttribute('data-index', String(index));

      const avatar = doc.createElement('div');
      avatar.className = 'fmess-mru-avatar';
      const initial = initialForTitle(entry.title);

      if (redact) {
        avatar.textContent = '';
      } else if (hideAvatars || !entry.avatarUrl) {
        avatar.style.background = initial.color;
        avatar.textContent = initial.letter;
      } else {
        avatar.style.background = initial.color;
        const img = doc.createElement('img');
        img.className = 'fmess-mru-avatar-img';
        img.src = entry.avatarUrl;
        img.alt = '';
        img.addEventListener('error', () => {
          img.remove();
          avatar.textContent = initial.letter;
        });
        avatar.append(img);
      }

      const titleEl = doc.createElement('span');
      titleEl.className = 'fmess-mru-title';
      titleEl.textContent = redact ? '••••••••••' : entry.title;

      row.append(avatar, titleEl);

      if (index === 0) {
        const badge = doc.createElement('span');
        badge.className = 'fmess-mru-badge';
        badge.textContent = rt.say('Current', 'Hiện tại');
        row.append(badge);
      }

      row.addEventListener('mousedown', (ev) => {
        ev.preventDefault();
        if (!session) return;
        session.selectedIndex = index;
        commit();
      });

      list.append(row);
    });

    hudEl.append(header, list);
  };

  const clearHudTimer = (active: CycleSession): void => {
    if (active.hudTimer) {
      rt.clearTimeout(active.hudTimer);
      active.hudTimer = 0;
    }
  };

  const showHud = (): void => {
    if (!session || session.hudVisible) return;
    clearHudTimer(session);
    session.hudVisible = true;
    renderHud();
  };

  const restorePreviousFocus = (el: Element | null): void => {
    if (!el || !(el as HTMLElement).isConnected) return;
    if (typeof (el as HTMLElement).focus === 'function') {
      try {
        (el as HTMLElement).focus();
      } catch {}
    }
  };

  const cancel = (restoreFocus = false): void => {
    if (!session) return;
    const prevFocus = session.previousFocus;
    clearHudTimer(session);
    session = null;
    unmountHud();
    if (restoreFocus) restorePreviousFocus(prevFocus);
  };

  const commit = (): void => {
    if (!session) return;
    const active = session;
    clearHudTimer(active);
    session = null;
    unmountHud();

    const target = active.snapshot[active.selectedIndex];
    if (!target) return;
    const currentKey = extractThreadKey(loc.pathname);
    if (target.key === currentKey) {
      restorePreviousFocus(active.previousFocus);
      return;
    }
    promoteKey(target.key);
    navigateTo(target);
  };

  const handleTabKeyDown = (event: KeyboardEvent): boolean => {
    if (!deps.onChatsPage() || deps.isViewerOpen()) {
      if (session) cancel(false);
      return false;
    }
    const direction = event.shiftKey ? -1 : 1;

    if (!session) {
      const snapshot = buildSnapshot();
      if (snapshot.length < 2) return true;
      const selectedIndex = wrapIndex(direction, snapshot.length);
      const nextSession: CycleSession = {
        snapshot,
        selectedIndex,
        tabCount: 1,
        hudVisible: false,
        hudTimer: 0,
        previousFocus: doc.activeElement,
      };
      session = nextSession;
      nextSession.hudTimer = rt.setTimeout(() => {
        if (session === nextSession) showHud();
      }, hudDelayMs);
      return true;
    }

    session.tabCount += 1;
    session.selectedIndex = wrapIndex(session.selectedIndex + direction, session.snapshot.length);
    if (!session.hudVisible) {
      showHud();
    } else {
      renderHud();
    }
    return true;
  };

  const onKeyDownCapture = (event: KeyboardEvent): void => {
    if (!session) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      cancel(true);
    }
  };

  const onKeyUpCapture = (event: KeyboardEvent): void => {
    if (!session) return;
    if (
      event.key === 'Control' ||
      event.code === 'ControlLeft' ||
      event.code === 'ControlRight' ||
      !event.ctrlKey
    ) {
      commit();
    }
  };

  const onBlur = (): void => {
    if (session) cancel(false);
  };

  const onVisibilityChange = (): void => {
    if (doc.hidden && session) cancel(false);
  };

  win.addEventListener('keydown', onKeyDownCapture, true);
  win.addEventListener('keyup', onKeyUpCapture, true);
  win.addEventListener('blur', onBlur);
  doc.addEventListener('visibilitychange', onVisibilityChange);

  return {
    recordRoute,
    handleTabKeyDown,
    isActive: () => session !== null,
    isHudVisible: () => Boolean(session?.hudVisible),
    cancel: () => cancel(true),
    getHistory: () => [...mruKeys],
    getSnapshot: () =>
      session
        ? session.snapshot.map((entry, idx) => ({
            key: entry.key,
            selected: idx === session!.selectedIndex,
          }))
        : [],
    getMetaCacheSize: () => metaByKey.size,
    syncPrivacy: () => {
      if (session?.hudVisible) renderHud();
    },
    dispose: () => {
      disposed = true;
      cancel(false);
      metaByKey.clear();
      styleEl?.remove();
      styleEl = null;
      win.removeEventListener('keydown', onKeyDownCapture, true);
      win.removeEventListener('keyup', onKeyUpCapture, true);
      win.removeEventListener('blur', onBlur);
      doc.removeEventListener('visibilitychange', onVisibilityChange);
    },
  };
}
