// Universal E2EE link social previews (OG cards) + cold-start iframe race fix
// + fast Ctrl+V + Enter race guard for /messages/e2ee/t/... routes.
import { findComposerTextbox, isVisible } from '../dom/queries.ts';
import { int64Key, type Runtime, type TimerId } from '../runtime.ts';
import { hasBlockingOverlay } from './composer-focus.ts';

export const SENTINEL_PREFIX = 'messa-og://';
export const IFRAME_ID = 'maw-intermediate-iframe';

export const OG_CACHE_MAX = 32;
export const OG_POSITIVE_TTL_MS = 5 * 60 * 1000;
export const OG_NEGATIVE_TTL_MS = 30 * 1000;
export const IFRAME_LOAD_SETTLE_MS = 50;
export const IFRAME_LOAD_TIMEOUT_MS = 2500;
export const PASTE_DEBOUNCE_WINDOW_MS = 180;
export const DRAFT_READY_MIN_MS = 130;
export const POST_FETCH_SETTLE_MS = 60;
export const HOLD_HINT_DELAY_MS = 120;
export const HOLD_CEILING_MS = 1800;
export const MAX_TRANSCODE_WIDTH = 1200;
export const TRANSCODE_JPEG_QUALITY = 0.88;

const BLOCKED_META_HOSTS = ['facebook.com', 'messenger.com', 'fb.com', 'fbcdn.net', 'fbsbx.com'];
const URL_IN_TEXT_RE =
  /(?:https?:\/\/[^\s<>"']+|(?:^|[\s(])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|org|net|io|dev|app|co|ai|gg|me|edu|gov|tv|info|biz|uk|de|fr|jp|vn|ca|au|xyz|tech|site|online|news|blog|pages)(?:\/[^\s<>"']*)?)/i;

const HINT_STYLE_ID = 'fmess-link-preview-hint-style';
const HINT_EL_ID = 'fmess-link-preview-hint';

export interface OgPreviewResult {
  url: string;
  title: string;
  subtitle?: string | null;
  imageUrl?: string | null;
  imageBase64?: string | null;
  imageMime?: string | null;
}

export interface OembedPayload {
  title: string;
  author_name?: string;
  thumbnail_url?: string;
  url: string;
  type: 'link';
}

export interface LinkPreviewsDeps {
  hasBlockingOverlay?: (doc: Document) => boolean;
  transcodeImage?: (bytes: Uint8Array, mime: string) => Promise<Blob | null>;
  now?: () => number;
  pasteDebounceWindowMs?: number;
  draftReadyMinMs?: number;
  postFetchSettleMs?: number;
  holdHintDelayMs?: number;
  holdCeilingMs?: number;
  iframeLoadSettleMs?: number;
  iframeLoadTimeoutMs?: number;
}

export interface LinkPreviewsHandle {
  wrapExternalLinkUtil: (exports: Record<string, unknown>) => boolean;
  wrapOembedIframeContainer: (exports: Record<string, unknown>) => boolean;
  onRouteChange: () => void;
  dispose: () => void;
  getState: () => {
    activeFetches: number;
    holding: boolean;
    ogCacheSize: number;
    blobCacheSize: number;
  };
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

interface SyntheticEnterEvent extends KeyboardEvent {
  __fmessReplayEnter?: boolean;
}

class BoundedTtlCache<T> {
  private readonly map = new Map<string, CacheEntry<T>>();
  private readonly maxEntries: number;

  constructor(maxEntries: number) {
    this.maxEntries = maxEntries;
  }

  get(key: string, now: number): { hit: true; value: T } | { hit: false } {
    const entry = this.map.get(key);
    if (!entry) return { hit: false };
    if (entry.expiresAt <= now) {
      this.map.delete(key);
      return { hit: false };
    }
    // Refresh insertion order for LRU.
    this.map.delete(key);
    this.map.set(key, entry);
    return { hit: true, value: entry.value };
  }

  set(key: string, value: T, ttlMs: number, now: number): void {
    this.map.delete(key);
    this.map.set(key, { value, expiresAt: now + ttlMs });
    while (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }

  get size(): number {
    return this.map.size;
  }
}

export function isLinkPreviewsEnabled(win: Window): boolean {
  if (win.__fmessSettings?.e2eeLinkPreviews === false) return false;
  try {
    if (win.localStorage?.getItem('fmess.e2eeLinkPreviews') === '0') return false;
  } catch {}
  return true;
}

export function isE2eeThreadPath(pathname: string): boolean {
  return /^\/messages\/e2ee\/t\/[^/?#]+/.test(pathname);
}

function isMetaHost(host: string): boolean {
  const lower = host.replace(/\.+$/, '').toLowerCase();
  return BLOCKED_META_HOSTS.some((blocked) => lower === blocked || lower.endsWith(`.${blocked}`));
}

function isPrivateOrLocalHost(host: string): boolean {
  const lower = host.replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
  if (!lower || lower === 'localhost' || lower.endsWith('.localhost') || lower.endsWith('.local')) {
    return true;
  }
  // IPv6 literal
  if (lower.includes(':')) {
    return true;
  }
  // IPv4 literal check
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

export function normalizeExternalUrl(raw: unknown, allowedTestOrigin?: string): string | null {
  if (typeof raw !== 'string') return null;
  let trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;

  if (!/^https?:\/\//i.test(trimmed)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return null;
    trimmed = `https://${trimmed}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  if (!parsed.hostname) return null;
  if (isMetaHost(parsed.hostname)) return null;

  const isAllowedSynthetic = Boolean(allowedTestOrigin && parsed.origin === allowedTestOrigin);
  if (!isAllowedSynthetic && isPrivateOrLocalHost(parsed.hostname)) {
    return null;
  }

  return parsed.href;
}

export function extractFirstUrlFromText(text: string): string | null {
  if (!text) return null;
  const match = URL_IN_TEXT_RE.exec(text);
  if (!match) return null;
  return match[0].trim().replace(/^[(\[]+|[),.!?;:\]]+$/g, '');
}

function base64ToBytes(b64: string): Uint8Array | null {
  try {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

async function defaultTranscodeToJpeg(doc: Document, bytes: Uint8Array, mime: string): Promise<Blob | null> {
  if (typeof createImageBitmap !== 'function') return null;
  let bitmap: ImageBitmap | null = null;
  try {
    const srcBlob = new Blob([bytes as BlobPart], { type: mime });
    bitmap = await createImageBitmap(srcBlob);
    if (bitmap.width <= 1 || bitmap.height <= 1) return null;

    let width = bitmap.width;
    let height = bitmap.height;
    if (width > MAX_TRANSCODE_WIDTH) {
      const scale = MAX_TRANSCODE_WIDTH / width;
      width = MAX_TRANSCODE_WIDTH;
      height = Math.max(1, Math.round(height * scale));
    }

    if (typeof OffscreenCanvas !== 'undefined') {
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(bitmap, 0, 0, width, height);
      return await canvas.convertToBlob({ type: 'image/jpeg', quality: TRANSCODE_JPEG_QUALITY });
    }

    const canvas = doc.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, width, height);
    return await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((blob) => resolve(blob), 'image/jpeg', TRANSCODE_JPEG_QUALITY);
    });
  } catch {
    return null;
  } finally {
    try {
      bitmap?.close();
    } catch {}
  }
}

export function installLinkPreviews(rt: Runtime, deps: LinkPreviewsDeps = {}): LinkPreviewsHandle {
  const { win, doc, loc } = rt;
  const nowFn = deps.now ?? (() => Date.now());
  const overlayCheck = deps.hasBlockingOverlay ?? hasBlockingOverlay;
  const pasteDebounceWindowMs = deps.pasteDebounceWindowMs ?? PASTE_DEBOUNCE_WINDOW_MS;
  const draftReadyMinMs = deps.draftReadyMinMs ?? DRAFT_READY_MIN_MS;
  const postFetchSettleMs = deps.postFetchSettleMs ?? POST_FETCH_SETTLE_MS;
  const holdHintDelayMs = deps.holdHintDelayMs ?? HOLD_HINT_DELAY_MS;
  const holdCeilingMs = deps.holdCeilingMs ?? HOLD_CEILING_MS;
  const iframeLoadSettleMs = deps.iframeLoadSettleMs ?? IFRAME_LOAD_SETTLE_MS;
  const iframeLoadTimeoutMs = deps.iframeLoadTimeoutMs ?? IFRAME_LOAD_TIMEOUT_MS;

  const allowedTestOrigin =
    loc.hostname === '127.0.0.1' && loc.protocol === 'http:' ? loc.origin : undefined;

  const ogCache = new BoundedTtlCache<OembedPayload | null>(OG_CACHE_MAX);
  const blobCache = new BoundedTtlCache<Blob>(OG_CACHE_MAX);
  const inflightOg = new Map<string, Promise<OembedPayload | undefined>>();

  // In-flight preview tracking shared between module wrappers and the Enter guard.
  let activeFetches = 0;
  let lastFetchFinishedAt = 0;
  const settleWaiters = new Set<() => void>();

  const notifySettleWaiters = (): void => {
    for (const fn of settleWaiters) {
      try {
        fn();
      } catch {}
    }
  };

  const trackFetch = <T>(promise: Promise<T>): Promise<T> => {
    activeFetches += 1;
    return promise.finally(() => {
      activeFetches = Math.max(0, activeFetches - 1);
      if (activeFetches === 0) {
        lastFetchFinishedAt = nowFn();
        notifySettleWaiters();
      }
    });
  };

  // --- A. Cold-start iframe load gate (MAWOembedIframeContainer.react) ---
  const iframeReadyMap = new WeakMap<HTMLIFrameElement, Promise<void>>();
  const iframeLoadedSet = new WeakSet<HTMLIFrameElement>();

  const watchIframeReadiness = (iframe: HTMLIFrameElement): Promise<void> => {
    if (iframeLoadedSet.has(iframe)) return Promise.resolve();
    const existing = iframeReadyMap.get(iframe);
    if (existing) return existing;

    // Cross-origin fbsbx.com iframes throw SecurityError when probing contentDocument,
    // which proves the iframe has already navigated off about:blank.
    try {
      const innerDoc = iframe.contentDocument;
      if (innerDoc && innerDoc.URL && innerDoc.URL !== 'about:blank' && innerDoc.readyState === 'complete') {
        iframeLoadedSet.add(iframe);
        return Promise.resolve();
      }
    } catch {
      iframeLoadedSet.add(iframe);
      return Promise.resolve();
    }

    const readyPromise = new Promise<void>((resolve) => {
      let settled = false;
      let settleTimer: TimerId | 0 = 0;
      let timeoutTimer: TimerId | 0 = 0;

      const done = (): void => {
        if (settled) return;
        settled = true;
        iframeLoadedSet.add(iframe);
        if (settleTimer) rt.clearTimeout(settleTimer);
        if (timeoutTimer) rt.clearTimeout(timeoutTimer);
        try {
          iframe.removeEventListener('load', onLoad);
        } catch {}
        resolve();
      };

      const onLoad = (): void => {
        if (settled) return;
        settleTimer = rt.setTimeout(done, iframeLoadSettleMs);
      };

      try {
        iframe.addEventListener('load', onLoad, { once: true });
      } catch {}
      timeoutTimer = rt.setTimeout(done, iframeLoadTimeoutMs);
    });

    iframeReadyMap.set(iframe, readyPromise);
    return readyPromise;
  };

  const wrapOembedIframeContainer = (exports: Record<string, unknown>): boolean => {
    const origCreate = exports.createMAWOembedIframeContainer;
    const origRequestUrl = exports.requestUrl;
    if (typeof origRequestUrl !== 'function') return false;

    if (typeof origCreate === 'function') {
      exports.createMAWOembedIframeContainer = function (this: unknown, ...args: unknown[]) {
        const res = origCreate.apply(this, args);
        try {
          const el = doc.getElementById(IFRAME_ID) as HTMLIFrameElement | null;
          if (el) void watchIframeReadiness(el);
        } catch {}
        return res;
      };
    }

    exports.requestUrl = function (this: unknown, url: unknown, type: unknown, frameTarget: unknown) {
      let target = frameTarget as { contentWindow?: Window | null; postMessage?: unknown } | null | undefined;
      let iframeEl = (doc.getElementById?.(IFRAME_ID) as HTMLIFrameElement | null) ?? null;

      if (!iframeEl && typeof exports.createMAWOembedIframeContainer === 'function') {
        try {
          (exports.createMAWOembedIframeContainer as () => void)();
          iframeEl = (doc.getElementById?.(IFRAME_ID) as HTMLIFrameElement | null) ?? null;
        } catch {}
      }

      const resolvedTarget =
        target && target.contentWindow
          ? target
          : iframeEl && iframeEl.contentWindow
            ? iframeEl
            : target && typeof target.postMessage === 'function'
              ? { contentWindow: target }
              : iframeEl;

      if (!resolvedTarget) {
        return origRequestUrl.call(this, url, type, frameTarget);
      }

      if (iframeEl && !iframeLoadedSet.has(iframeEl)) {
        const self = this;
        return watchIframeReadiness(iframeEl).then(() => {
          const freshEl = (doc.getElementById?.(IFRAME_ID) as HTMLIFrameElement | null) ?? iframeEl;
          const liveTarget =
            (resolvedTarget as { contentWindow?: Window | null }).contentWindow
              ? resolvedTarget
              : freshEl?.contentWindow
                ? freshEl
                : resolvedTarget;
          return origRequestUrl.call(self, url, type, liveTarget);
        });
      }

      return origRequestUrl.call(this, url, type, resolvedTarget);
    };

    return true;
  };

  // --- B. Universal external OG enrichment (MAWExternalLinkUtil) ---
  const buildImageBlob = async (result: OgPreviewResult): Promise<Blob | null> => {
    if (!result.imageBase64 || !result.imageMime) return null;
    const bytes = base64ToBytes(result.imageBase64);
    if (!bytes || bytes.byteLength < 100) return null;

    const mime = result.imageMime.toLowerCase();
    if (mime === 'image/jpeg' || mime === 'image/png') {
      return new Blob([bytes as BlobPart], { type: mime });
    }
    if (mime === 'image/webp' || mime === 'image/avif' || mime === 'image/gif') {
      const transcoder = deps.transcodeImage ?? ((b, m) => defaultTranscodeToJpeg(doc, b, m));
      return await transcoder(bytes, mime);
    }
    return null;
  };

  const fetchLocalOg = (targetUrl: string): Promise<OembedPayload | undefined> => {
    const now = nowFn();
    const cached = ogCache.get(targetUrl, now);
    if (cached.hit) {
      return Promise.resolve(cached.value ?? undefined);
    }

    const existing = inflightOg.get(targetUrl);
    if (existing) return existing;

    const run = trackFetch(
      (async (): Promise<OembedPayload | undefined> => {
        try {
          const result = await rt.invoke<OgPreviewResult | null>('fetch_og_preview', { url: targetUrl });
          const finishNow = nowFn();
          if (!result || !result.title) {
            ogCache.set(targetUrl, null, OG_NEGATIVE_TTL_MS, finishNow);
            return undefined;
          }

          const blob = await buildImageBlob(result);
          const thumbKey = blob ? result.imageUrl || targetUrl : undefined;

          if (blob) {
            if (thumbKey) blobCache.set(thumbKey, blob, OG_POSITIVE_TTL_MS, finishNow);
            blobCache.set(targetUrl, blob, OG_POSITIVE_TTL_MS, finishNow);
            if (result.url && result.url !== targetUrl) {
              blobCache.set(result.url, blob, OG_POSITIVE_TTL_MS, finishNow);
            }
          }

          const payload: OembedPayload = {
            title: result.title,
            author_name: result.subtitle || undefined,
            thumbnail_url: thumbKey,
            url: targetUrl,
            type: 'link',
          };
          ogCache.set(targetUrl, payload, OG_POSITIVE_TTL_MS, finishNow);
          return payload;
        } catch {
          ogCache.set(targetUrl, null, OG_NEGATIVE_TTL_MS, nowFn());
          return undefined;
        } finally {
          inflightOg.delete(targetUrl);
        }
      })(),
    );

    inflightOg.set(targetUrl, run);
    return run;
  };

  const wrapExternalLinkUtil = (exports: Record<string, unknown>): boolean => {
    const origFind = exports.findFirstAvailableOembedUrlAndRequestPair;
    const origGetOembed = exports.getOembedResponse;
    const origGetImageBlob = exports.getImageBlobResponse;
    if (
      typeof origFind !== 'function' ||
      typeof origGetOembed !== 'function' ||
      typeof origGetImageBlob !== 'function'
    ) {
      return false;
    }

    exports.findFirstAvailableOembedUrlAndRequestPair = function (
      this: unknown,
      entries: Array<{ entity?: { url?: string } }> | null | undefined,
    ) {
      const nativePair = origFind.call(this, entries);
      if (nativePair != null) return nativePair;
      if (!isLinkPreviewsEnabled(win) || !Array.isArray(entries)) return null;

      for (const entry of entries) {
        const rawUrl = entry?.entity?.url;
        const normalized = normalizeExternalUrl(rawUrl, allowedTestOrigin);
        if (normalized) {
          return {
            oEmbedRequest: `${SENTINEL_PREFIX}${normalized}`,
            oEmbedUrl: String(rawUrl),
          };
        }
      }
      return null;
    };

    exports.getOembedResponse = async function (
      this: unknown,
      params: { request?: string; fallbackUrl?: string; qplEvent?: unknown } | null | undefined,
    ) {
      const req = params?.request;
      if (typeof req === 'string' && req.startsWith(SENTINEL_PREFIX)) {
        if (!isLinkPreviewsEnabled(win)) return undefined;
        const targetUrl = req.slice(SENTINEL_PREFIX.length);
        return await fetchLocalOg(targetUrl);
      }

      const nativeResult = await trackFetch(Promise.resolve(origGetOembed.call(this, params)));
      if (nativeResult != null) return nativeResult;

      if (isLinkPreviewsEnabled(win) && params?.fallbackUrl) {
        const normalized = normalizeExternalUrl(params.fallbackUrl, allowedTestOrigin);
        if (normalized) {
          return await fetchLocalOg(normalized);
        }
      }
      return undefined;
    };

    exports.getImageBlobResponse = async function (
      this: unknown,
      params: { xmaData?: { thumbnail_url?: string; url?: string } | null; qplEvent?: unknown } | null | undefined,
    ) {
      const now = nowFn();
      const thumbUrl = params?.xmaData?.thumbnail_url;
      const pageUrl = params?.xmaData?.url;

      if (thumbUrl) {
        const hit = blobCache.get(thumbUrl, now);
        if (hit.hit) return hit.value;
      }
      if (pageUrl) {
        const hit = blobCache.get(pageUrl, now);
        if (hit.hit) return hit.value;
      }

      const nativeBlob = await trackFetch(Promise.resolve(origGetImageBlob.call(this, params)));
      if (nativeBlob != null) return nativeBlob;

      if (isLinkPreviewsEnabled(win) && pageUrl) {
        const normalized = normalizeExternalUrl(pageUrl, allowedTestOrigin);
        if (normalized) {
          await fetchLocalOg(normalized);
          const afterNow = nowFn();
          if (thumbUrl) {
            const hit = blobCache.get(thumbUrl, afterNow);
            if (hit.hit) return hit.value;
          }
          const byPage = blobCache.get(normalized, afterNow);
          if (byPage.hit) return byPage.value;
        }
      }
      return undefined;
    };

    return true;
  };

  // --- C. Fast Ctrl+V + Enter Race Guard (E2EE Routes Only) ---
  let lastEditAt = 0;
  let lastSeenUrl: string | null = null;
  const dismissedUrls = new Set<string>();

  interface PendingHold {
    composer: HTMLElement;
    snapshotText: string;
    startPath: string;
    startedAt: number;
    hintTimer: TimerId | 0;
    ceilingTimer: TimerId | 0;
    pollTimer: TimerId | 0;
    onSettledCheck: () => void;
  }

  let pendingHold: PendingHold | null = null;
  let hintStyleInstalled = false;

  const ensureHintStyle = (): void => {
    if (hintStyleInstalled || !doc.head) return;
    if (doc.getElementById?.(HINT_STYLE_ID)) {
      hintStyleInstalled = true;
      return;
    }
    const style = doc.createElement('style');
    style.id = HINT_STYLE_ID;
    style.textContent = `
#${HINT_EL_ID} {
  position: fixed;
  z-index: 2147483000;
  pointer-events: none;
  padding: 5px 11px;
  border-radius: 999px;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  font-size: 12px;
  line-height: 1.35;
  color: var(--primary-text, #1c1e21);
  background: var(--surface-background, rgba(255, 255, 255, 0.94));
  border: 1px solid var(--divider, rgba(0, 0, 0, 0.12));
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.14);
  opacity: 0;
  transform: translateY(3px);
  transition: opacity 120ms ease, transform 120ms ease;
}
#${HINT_EL_ID}[data-visible="1"] {
  opacity: 1;
  transform: translateY(0);
}
:root[data-fmess-motion="off"] #${HINT_EL_ID} {
  transition: none !important;
  transform: none !important;
}
`;
    doc.head.append(style);
    hintStyleInstalled = true;
  };

  const removeHint = (): void => {
    try {
      doc.getElementById?.(HINT_EL_ID)?.remove();
    } catch {}
  };

  const showHintAboveComposer = (composer: HTMLElement): void => {
    try {
      ensureHintStyle();
      removeHint();
      const rect = composer.getBoundingClientRect();
      if (rect.width <= 0 && rect.height <= 0) return;
      const el = doc.createElement('div');
      el.id = HINT_EL_ID;
      el.setAttribute('role', 'status');
      el.setAttribute('aria-live', 'polite');
      el.textContent = rt.say(
        'Fetching link preview… Press Enter to send now',
        'Đang tải xem trước liên kết… Nhấn Enter để gửi ngay',
      );
      el.style.left = `${Math.max(12, Math.round(rect.left))}px`;
      el.style.bottom = `${Math.max(16, Math.round((win.innerHeight || 800) - rect.top + 8))}px`;
      doc.body?.append(el);
      rt.requestAnimationFrame(() => {
        if (el.isConnected) el.setAttribute('data-visible', '1');
      });
    } catch {}
  };

  const getComposerText = (composer: HTMLElement): string =>
    (composer.textContent ?? '').replace(/\u200B/g, '').trim();

  const textHasLinks = (text: string): boolean => {
    if (!text) return false;
    try {
      const mod = win.require?.('MWHasLinksUtil');
      if (typeof mod?.getHasLinks === 'function') {
        return Boolean(mod.getHasLinks(text));
      }
    } catch {}
    return extractFirstUrlFromText(text) !== null;
  };

  const isPreviewLoadingInDom = (composer: HTMLElement): boolean => {
    try {
      const main = composer.closest?.('[role="main"]') ?? doc;
      // Meta's MWXLinkPreviewLoadingIndicator / FDSGlimmer renders loading indicators above the composer.
      const bars = main.querySelectorAll?.(
        '[role="progressbar"], [data-visualcompletion="loading-state"], [aria-busy="true"]',
      );
      if (!bars) return false;
      const compRect = composer.getBoundingClientRect();
      for (const bar of bars) {
        if (!isVisible(bar)) continue;
        const r = bar.getBoundingClientRect();
        // Only count loading indicators directly above/adjacent to the composer (within 140px).
        if (Math.abs(compRect.top - r.bottom) <= 140 && r.bottom <= compRect.bottom) {
          return true;
        }
      }
    } catch {}
    return false;
  };

  const hasCurrentDraftId = (): boolean => {
    try {
      const threadId = /^\/messages\/e2ee\/t\/(\d+)/.exec(loc.pathname)?.[1];
      if (!threadId) return false;
      const mod = win.require?.('MWPComposerDraftMessages');
      if (typeof mod?.getDraftMessage === 'function') {
        const draft = mod.getDraftMessage(int64Key(threadId));
        return Boolean(draft?.id);
      }
    } catch {}
    return false;
  };

  const cancelPendingHold = (): void => {
    if (!pendingHold) return;
    const hold = pendingHold;
    pendingHold = null;
    if (hold.hintTimer) rt.clearTimeout(hold.hintTimer);
    if (hold.ceilingTimer) rt.clearTimeout(hold.ceilingTimer);
    if (hold.pollTimer) rt.clearTimeout(hold.pollTimer);
    settleWaiters.delete(hold.onSettledCheck);
    removeHint();
  };

  const replayEnterOnComposer = (composer: HTMLElement, snapshotText: string): void => {
    if (!composer.isConnected) return;
    try {
      const KeyEventCtor =
        (win as unknown as { KeyboardEvent?: typeof KeyboardEvent }).KeyboardEvent ??
        (typeof KeyboardEvent !== 'undefined' ? KeyboardEvent : null);
      if (KeyEventCtor) {
        const synthetic = new KeyEventCtor('keydown', {
          key: 'Enter',
          code: 'Enter',
          keyCode: 13,
          which: 13,
          bubbles: true,
          cancelable: true,
        }) as SyntheticEnterEvent;
        synthetic.__fmessReplayEnter = true;
        composer.dispatchEvent(synthetic);
      }
    } catch {}

    // Fallback: if Lexical ignored the synthetic keydown and text did not clear on the next frame,
    // click the visible send button inside the composer region.
    rt.requestAnimationFrame(() => {
      if (!composer.isConnected) return;
      if (getComposerText(composer) !== snapshotText) return;
      try {
        const main = composer.closest?.('[role="main"]');
        const sendBtn = main?.querySelector<HTMLElement>(
          '[role="button"][aria-label*="send" i], [role="button"][aria-label*="gửi" i], button[aria-label*="send" i], button[aria-label*="gửi" i]',
        );
        if (sendBtn && isVisible(sendBtn)) {
          sendBtn.click();
        }
      } catch {}
    });
  };

  const isTargetInsideMainComposer = (target: EventTarget | null): HTMLElement | null => {
    if (!target || typeof (target as Node).nodeType !== 'number') return null;
    const composer = findComposerTextbox(doc);
    if (!composer) return null;
    const el = (target as Node).nodeType === 1 ? (target as Element) : (target as Node).parentElement;
    if (!el) return null;
    if (el.closest?.('[data-fmess-ui="edit-composer"]')) return null;
    return composer.contains(el) ? composer : null;
  };

  const onComposerActivity = (event: Event): void => {
    if (!isE2eeThreadPath(loc.pathname)) return;
    const composer = isTargetInsideMainComposer(event.target);
    if (!composer) return;

    if (pendingHold) {
      cancelPendingHold();
    }

    lastEditAt = nowFn();
    const text = getComposerText(composer);
    const url = extractFirstUrlFromText(text);
    if (!url) {
      lastSeenUrl = null;
      dismissedUrls.clear();
    } else if (url !== lastSeenUrl) {
      lastSeenUrl = url;
    }
  };

  const onDocumentClick = (event: Event): void => {
    if (!isE2eeThreadPath(loc.pathname) || !lastSeenUrl) return;
    const target = event.target && (event.target as Node).nodeType === 1 ? (event.target as Element) : null;
    const btn = target?.closest?.('[role="button"], button');
    if (!btn) return;
    const composer = findComposerTextbox(doc);
    if (!composer) return;
    const main = composer.closest?.('[role="main"]');
    if (!main || !main.contains(btn)) return;

    const label = (btn.getAttribute('aria-label') ?? '').toLowerCase();
    const isDismissLabel =
      label.includes('remove') ||
      label.includes('dismiss') ||
      label.includes('close') ||
      label.includes('xóa') ||
      label.includes('đóng') ||
      label.includes('gỡ');
    if (!isDismissLabel) return;

    try {
      const compRect = composer.getBoundingClientRect();
      const btnRect = btn.getBoundingClientRect();
      // Only treat as link-preview dismiss if the button sits directly above the composer.
      if (btnRect.bottom <= compRect.top + 8 && compRect.top - btnRect.bottom <= 160) {
        dismissedUrls.add(lastSeenUrl);
        if (pendingHold) cancelPendingHold();
      }
    } catch {}
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && pendingHold) {
      cancelPendingHold();
      return;
    }

    if (pendingHold && (event.key === 'Backspace' || event.key === 'Delete')) {
      cancelPendingHold();
      return;
    }

    if (event.key !== 'Enter') return;
    if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.isComposing || event.keyCode === 229) return;
    if (event.defaultPrevented) return;
    if ((event as SyntheticEnterEvent).__fmessReplayEnter) return;

    // Second-Enter override: send immediately while holding.
    if (pendingHold) {
      const { composer, snapshotText } = pendingHold;
      event.preventDefault();
      event.stopImmediatePropagation();
      cancelPendingHold();
      replayEnterOnComposer(composer, snapshotText);
      return;
    }

    if (!isLinkPreviewsEnabled(win)) return;
    if (!isE2eeThreadPath(loc.pathname)) return;

    const composer = isTargetInsideMainComposer(event.target);
    if (!composer) return;
    if (overlayCheck(doc)) return;

    const text = getComposerText(composer);
    if (!textHasLinks(text)) return;

    const url = extractFirstUrlFromText(text);
    if (url && dismissedUrls.has(url)) return;

    const now = nowFn();
    const elapsedSinceEdit = now - lastEditAt;
    const withinDebounce = lastEditAt > 0 && elapsedSinceEdit < pasteDebounceWindowMs;
    const fetchingNow = activeFetches > 0;
    const loadingDom = isPreviewLoadingInDom(composer);

    if (!withinDebounce && !fetchingNow && !loadingDom) return;

    event.preventDefault();
    event.stopImmediatePropagation();

    const startPath = loc.pathname;
    const startedAt = now;

    const finishAndSend = (): void => {
      if (!pendingHold) return;
      const hold = pendingHold;
      cancelPendingHold();
      if (loc.pathname !== hold.startPath) return;
      if (!hold.composer.isConnected) return;
      if (getComposerText(hold.composer) !== hold.snapshotText) return;
      rt.requestAnimationFrame(() => {
        if (loc.pathname !== hold.startPath) return;
        if (!hold.composer.isConnected) return;
        if (getComposerText(hold.composer) !== hold.snapshotText) return;
        replayEnterOnComposer(hold.composer, hold.snapshotText);
      });
    };

    const checkSettled = (): void => {
      if (!pendingHold) return;
      if (loc.pathname !== startPath || !composer.isConnected) {
        cancelPendingHold();
        return;
      }
      if (getComposerText(composer) !== text) {
        cancelPendingHold();
        return;
      }
      const curNow = nowFn();
      const elapsed = lastEditAt > 0 ? curNow - lastEditAt : draftReadyMinMs;
      const draftReady =
        elapsed >= draftReadyMinMs && (hasCurrentDraftId() || elapsed >= draftReadyMinMs + 120);
      const fetchesDone = activeFetches === 0;
      const fetchSettled =
        lastFetchFinishedAt === 0 || curNow - lastFetchFinishedAt >= postFetchSettleMs;
      const domDone = !isPreviewLoadingInDom(composer);

      if (draftReady && fetchesDone && fetchSettled && domDone) {
        finishAndSend();
      }
    };

    const hold: PendingHold = {
      composer,
      snapshotText: text,
      startPath,
      startedAt,
      hintTimer: 0,
      ceilingTimer: 0,
      pollTimer: 0,
      onSettledCheck: checkSettled,
    };
    pendingHold = hold;
    settleWaiters.add(checkSettled);

    hold.hintTimer = rt.setTimeout(() => {
      if (pendingHold === hold) {
        showHintAboveComposer(composer);
      }
    }, holdHintDelayMs);

    hold.ceilingTimer = rt.setTimeout(() => {
      if (pendingHold === hold) {
        finishAndSend();
      }
    }, holdCeilingMs);

    const schedulePoll = (): void => {
      if (pendingHold !== hold) return;
      hold.pollTimer = rt.setTimeout(() => {
        if (pendingHold !== hold) return;
        checkSettled();
        if (pendingHold === hold) {
          schedulePoll();
        }
      }, 40);
    };
    schedulePoll();
  };

  const onRouteChange = (): void => {
    cancelPendingHold();
    lastEditAt = 0;
    lastFetchFinishedAt = 0;
    lastSeenUrl = null;
    dismissedUrls.clear();
  };

  doc.addEventListener('paste', onComposerActivity, true);
  doc.addEventListener('input', onComposerActivity, true);
  doc.addEventListener('click', onDocumentClick, true);
  doc.addEventListener('keydown', onKeyDown, true);

  const dispose = (): void => {
    cancelPendingHold();
    doc.removeEventListener('paste', onComposerActivity, true);
    doc.removeEventListener('input', onComposerActivity, true);
    doc.removeEventListener('click', onDocumentClick, true);
    doc.removeEventListener('keydown', onKeyDown, true);
  };

  return {
    wrapExternalLinkUtil,
    wrapOembedIframeContainer,
    onRouteChange,
    dispose,
    getState: () => ({
      activeFetches,
      holding: pendingHold !== null,
      ogCacheSize: ogCache.size,
      blobCacheSize: blobCache.size,
    }),
  };
}
