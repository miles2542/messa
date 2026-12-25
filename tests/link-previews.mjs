// Unit tests for E2EE link social previews (MAWExternalLinkUtil, MAWOembedIframeContainer,
// and fast Ctrl+V + Enter race guard). `node tests/link-previews.mjs`
import assert from 'node:assert/strict';
import {
  SENTINEL_PREFIX,
  IFRAME_ID,
  OG_POSITIVE_TTL_MS,
  OG_NEGATIVE_TTL_MS,
  extractFirstUrlFromText,
  installLinkPreviews,
  isE2eeThreadPath,
  isLinkPreviewsEnabled,
  normalizeExternalUrl,
} from '../src-tauri/src/inject/features/link-previews.ts';
import { createRuntime } from '../src-tauri/src/inject/runtime.ts';

function fakeBytesBase64(header, len = 128) {
  const bytes = new Uint8Array(len);
  bytes.set(header, 0);
  for (let i = header.length; i < len; i += 1) bytes[i] = i & 0xff;
  return Buffer.from(bytes).toString('base64');
}

const FAKE_JPEG_B64 = fakeBytesBase64([0xff, 0xd8, 0xff, 0xe0]);
const FAKE_WEBP_B64 = fakeBytesBase64([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);

class FakeEventTarget {
  constructor() {
    this._listeners = new Map();
  }
  addEventListener(type, fn, opts) {
    const list = this._listeners.get(type) ?? [];
    list.push({ fn, once: Boolean(typeof opts === 'object' && opts?.once) });
    this._listeners.set(type, list);
  }
  removeEventListener(type, fn) {
    const list = this._listeners.get(type);
    if (!list) return;
    this._listeners.set(
      type,
      list.filter((entry) => entry.fn !== fn),
    );
  }
  dispatchEvent(event) {
    event.target = event.target ?? this;
    const list = [...(this._listeners.get(event.type) ?? [])];
    for (const entry of list) {
      if (entry.once) this.removeEventListener(event.type, entry.fn);
      entry.fn(event);
      if (event._stoppedImmediate) break;
    }
    return !event.defaultPrevented;
  }
}

class FakeKeyboardEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.key = init.key ?? '';
    this.code = init.code ?? '';
    this.keyCode = init.keyCode ?? 0;
    this.which = init.which ?? 0;
    this.shiftKey = Boolean(init.shiftKey);
    this.ctrlKey = Boolean(init.ctrlKey);
    this.altKey = Boolean(init.altKey);
    this.metaKey = Boolean(init.metaKey);
    this.isComposing = Boolean(init.isComposing);
    this.defaultPrevented = false;
    this._stoppedImmediate = false;
    this.target = init.target ?? null;
  }
  preventDefault() {
    this.defaultPrevented = true;
  }
  stopImmediatePropagation() {
    this._stoppedImmediate = true;
  }
}

function makeHarness({
  pathname = '/messages/e2ee/t/12345',
  invokeImpl = async () => null,
  overlay = false,
  transcodeImage,
  draftMessage = null,
} = {}) {
  let fakeNow = 10_000;
  const loc = {
    pathname,
    hostname: 'www.facebook.com',
    protocol: 'https:',
    origin: 'https://www.facebook.com',
    href: `https://www.facebook.com${pathname}`,
  };

  const docTarget = new FakeEventTarget();
  const dispatchedOnComposer = [];
  let sendBtnClicks = 0;
  let clearOnReplay = true;

  const sendBtn = {
    nodeType: 1,
    getBoundingClientRect: () => ({ left: 500, top: 700, width: 32, height: 32, bottom: 732, right: 532 }),
    click: () => {
      sendBtnClicks += 1;
    },
  };

  const mainEl = {
    nodeType: 1,
    contains: (el) => el === composer || el === dismissBtn || el === sendBtn,
    querySelectorAll: () => [],
    querySelector: (sel) => (sel.includes('send') ? sendBtn : null),
  };

  const composer = {
    nodeType: 1,
    isConnected: true,
    textContent: '',
    contains: (el) => el === composer,
    closest: (sel) => {
      if (sel === '[role="main"]') return mainEl;
      if (sel === '[role="log"]') return null;
      if (sel === '[data-fmess-ui="edit-composer"]') return null;
      return null;
    },
    getBoundingClientRect: () => ({ left: 300, top: 700, width: 400, height: 36, bottom: 736, right: 700 }),
    dispatchEvent: (ev) => {
      dispatchedOnComposer.push(ev);
      if (clearOnReplay) composer.textContent = '';
      return true;
    },
  };

  const editComposer = {
    nodeType: 1,
    isConnected: true,
    textContent: 'https://example.com/edit',
    contains: (el) => el === editComposer,
    closest: (sel) => (sel === '[data-fmess-ui="edit-composer"]' ? editComposer : null),
  };

  const dismissBtn = {
    nodeType: 1,
    getAttribute: (k) => (k === 'aria-label' ? 'Remove link preview' : null),
    closest: (sel) => (sel.includes('button') ? dismissBtn : null),
    getBoundingClientRect: () => ({ left: 660, top: 640, width: 24, height: 24, bottom: 664, right: 684 }),
  };

  const elementsById = new Map();
  const storage = new Map();

  const doc = {
    documentElement: {},
    head: { append: (el) => { if (el.id) elementsById.set(el.id, el); } },
    body: { append: (el) => { if (el.id) elementsById.set(el.id, el); } },
    getElementById: (id) => elementsById.get(id) ?? null,
    createElement: (tag) => {
      const attrs = new Map();
      const el = {
        tagName: tag.toUpperCase(),
        id: '',
        style: {},
        textContent: '',
        isConnected: true,
        setAttribute: (k, v) => attrs.set(k, v),
        getAttribute: (k) => attrs.get(k) ?? null,
        remove: () => {
          el.isConnected = false;
          if (el.id) elementsById.delete(el.id);
        },
      };
      return el;
    },
    querySelectorAll: (sel) => {
      if (sel.includes('contenteditable')) return [composer];
      return [];
    },
    addEventListener: docTarget.addEventListener.bind(docTarget),
    removeEventListener: docTarget.removeEventListener.bind(docTarget),
    dispatchEvent: docTarget.dispatchEvent.bind(docTarget),
  };

  const win = {
    location: loc,
    innerHeight: 800,
    KeyboardEvent: FakeKeyboardEvent,
    __fmessSettings: {},
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, v),
      removeItem: (k) => storage.delete(k),
    },
    __TAURI_INTERNALS__: {
      invoke: invokeImpl,
    },
    require: (name) => {
      if (name === 'MWPComposerDraftMessages') {
        return {
          getDraftMessage: () => draftMessage,
        };
      }
      return null;
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    requestAnimationFrame: (fn) => globalThis.setTimeout(() => fn(fakeNow), 0),
    cancelAnimationFrame: (id) => globalThis.clearTimeout(id),
  };

  const rt = createRuntime({
    win,
    doc,
    nav: { userAgent: '' },
    perf: { now: () => fakeNow },
    loc,
  });

  const handle = installLinkPreviews(rt, {
    hasBlockingOverlay: () => overlay,
    transcodeImage,
    now: () => fakeNow,
    pasteDebounceWindowMs: 180,
    draftReadyMinMs: 80,
    postFetchSettleMs: 60,
    holdHintDelayMs: 40,
    holdCeilingMs: 300,
    iframeLoadSettleMs: 10,
    iframeLoadTimeoutMs: 120,
  });

  return {
    win,
    doc,
    loc,
    composer,
    editComposer,
    dismissBtn,
    elementsById,
    storage,
    handle,
    dispatchedOnComposer,
    getSendBtnClicks: () => sendBtnClicks,
    setClearOnReplay: (v) => {
      clearOnReplay = v;
    },
    advanceNow: (ms) => {
      fakeNow += ms;
    },
  };
}

// 1. URL helpers & feature enable checks
{
  assert.equal(isE2eeThreadPath('/messages/e2ee/t/12345'), true);
  assert.equal(isE2eeThreadPath('/messages/t/12345'), false);
  assert.equal(normalizeExternalUrl('https://sub.domain.example.org/'), 'https://sub.domain.example.org/');
  assert.equal(normalizeExternalUrl('github.com/miles2542/messa'), 'https://github.com/miles2542/messa');
  assert.equal(normalizeExternalUrl('https://www.facebook.com/foo'), null);
  assert.equal(normalizeExternalUrl('https://cdn.fbsbx.com/x'), null);
  assert.equal(normalizeExternalUrl('http://127.0.0.1/secret'), null);
  assert.equal(normalizeExternalUrl('http://127.0.0.1:4567/og', 'http://127.0.0.1:4567'), 'http://127.0.0.1:4567/og');
  assert.equal(normalizeExternalUrl('http://169.254.169.254/latest/meta-data/'), null);
  assert.equal(normalizeExternalUrl('javascript:alert(1)'), null);
  assert.equal(extractFirstUrlFromText('check https://example.com/a?b=1!'), 'https://example.com/a?b=1');
  assert.equal(extractFirstUrlFromText('just plain text'), null);
}

// 2. MAWExternalLinkUtil wrapper: native pass-through, sentinel OG fetch, % title safety,
//    LRU blob cache hit, in-flight dedup, negative cooldown, WebP transcode + fallback.
{
  let invokeCount = 0;
  let pendingResolve = null;
  const h = makeHarness({
    invokeImpl: async (_cmd, args) => {
      invokeCount += 1;
      if (args.url.includes('slow-dedup')) {
        return await new Promise((resolve) => {
          pendingResolve = () =>
            resolve({
              url: args.url,
              title: '100% Real %20 Title',
              subtitle: 'Dedup subtitle',
              imageUrl: 'https://cdn.example.com/card.jpg',
              imageBase64: FAKE_JPEG_B64,
              imageMime: 'image/jpeg',
            });
        });
      }
      if (args.url.includes('webp-ok')) {
        return {
          url: args.url,
          title: 'WebP Card',
          subtitle: 'Transcoded',
          imageUrl: 'https://cdn.example.com/card.webp',
          imageBase64: FAKE_WEBP_B64,
          imageMime: 'image/webp',
        };
      }
      if (args.url.includes('webp-fail')) {
        return {
          url: args.url,
          title: 'Text Only Fallback',
          subtitle: 'No Image',
          imageUrl: 'https://cdn.example.com/bad.webp',
          imageBase64: FAKE_WEBP_B64,
          imageMime: 'image/webp',
        };
      }
      if (args.url.includes('miss-404')) {
        return null;
      }
      if (args.url.includes('youtube.com')) {
        return {
          url: args.url,
          title: 'YT Fallback OG',
          subtitle: 'YouTube',
          imageUrl: null,
          imageBase64: null,
          imageMime: null,
        };
      }
      return null;
    },
    transcodeImage: async (_bytes, mime) => {
      if (mime === 'image/webp' && h._failTranscode) return null;
      return new Blob([new Uint8Array(120)], { type: 'image/jpeg' });
    },
  });

  let nativeBlobCalls = 0;
  const extMod = {
    findFirstAvailableOembedUrlAndRequestPair(entries) {
      const yt = entries?.find((e) => e?.entity?.url?.includes('youtube.com'));
      return yt ? { oEmbedRequest: 'https://yt.oembed', oEmbedUrl: yt.entity.url } : null;
    },
    async getOembedResponse(params) {
      if (params?.request === 'https://yt.oembed') return null; // simulate native miss -> fallback
      return null;
    },
    async getImageBlobResponse() {
      nativeBlobCalls += 1;
      return undefined;
    },
  };

  assert.equal(h.handle.wrapExternalLinkUtil(extMod), true);

  // Native provider still matched first, and falls back to fetch_og_preview when native returns null.
  const ytPair = extMod.findFirstAvailableOembedUrlAndRequestPair([
    { entity: { url: 'https://www.youtube.com/watch?v=abc' } },
  ]);
  assert.equal(ytPair.oEmbedRequest, 'https://yt.oembed');
  const ytFallback = await extMod.getOembedResponse({
    request: ytPair.oEmbedRequest,
    fallbackUrl: ytPair.oEmbedUrl,
  });
  assert.equal(ytFallback.title, 'YT Fallback OG');

  // General URL returns sentinel pair and deduplicates concurrent in-flight calls.
  const pair = extMod.findFirstAvailableOembedUrlAndRequestPair([
    { entity: { url: 'example.com/slow-dedup' } },
  ]);
  assert.equal(pair.oEmbedRequest, `${SENTINEL_PREFIX}https://example.com/slow-dedup`);
  const beforeDedup = invokeCount;
  const p1 = extMod.getOembedResponse({ request: pair.oEmbedRequest, fallbackUrl: pair.oEmbedUrl });
  const p2 = extMod.getOembedResponse({ request: pair.oEmbedRequest, fallbackUrl: pair.oEmbedUrl });
  assert.equal(invokeCount, beforeDedup + 1, 'concurrent calls deduplicated');
  pendingResolve();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.title, '100% Real %20 Title');
  assert.deepEqual(r2, r1);

  // Cached blob hit on getImageBlobResponse (0 native/IPC calls).
  const blob = await extMod.getImageBlobResponse({
    xmaData: { thumbnail_url: r1.thumbnail_url, url: r1.url },
  });
  assert.ok(blob instanceof Blob);
  assert.equal(blob.type, 'image/jpeg');
  assert.equal(nativeBlobCalls, 0);

  // WebP -> JPEG transcode succeeds.
  h._failTranscode = false;
  const webpRes = await extMod.getOembedResponse({
    request: `${SENTINEL_PREFIX}https://example.com/webp-ok`,
  });
  assert.equal(webpRes.title, 'WebP Card');
  assert.equal(webpRes.thumbnail_url, 'https://cdn.example.com/card.webp');
  const webpBlob = await extMod.getImageBlobResponse({ xmaData: webpRes });
  assert.equal(webpBlob.type, 'image/jpeg');

  // WebP transcode failure drops thumbnail gracefully and keeps text OG card.
  h._failTranscode = true;
  const failRes = await extMod.getOembedResponse({
    request: `${SENTINEL_PREFIX}https://example.com/webp-fail`,
  });
  assert.equal(failRes.title, 'Text Only Fallback');
  assert.equal(failRes.thumbnail_url, undefined);

  // Negative cache cooldown (30s): second call does not re-invoke IPC.
  const beforeMiss = invokeCount;
  assert.equal(await extMod.getOembedResponse({ request: `${SENTINEL_PREFIX}https://example.com/miss-404` }), undefined);
  assert.equal(await extMod.getOembedResponse({ request: `${SENTINEL_PREFIX}https://example.com/miss-404` }), undefined);
  assert.equal(invokeCount, beforeMiss + 1, 'negative miss cached');
  h.advanceNow(OG_NEGATIVE_TTL_MS + 100);
  await extMod.getOembedResponse({ request: `${SENTINEL_PREFIX}https://example.com/miss-404` });
  assert.equal(invokeCount, beforeMiss + 2, 'negative cache expired after TTL');

  // Positive cache expires after 5 min.
  h.advanceNow(OG_POSITIVE_TTL_MS + 100);
  assert.equal(isLinkPreviewsEnabled(h.win), true);
  h.win.__fmessSettings.e2eeLinkPreviews = false;
  assert.equal(isLinkPreviewsEnabled(h.win), false);
  assert.equal(
    extMod.findFirstAvailableOembedUrlAndRequestPair([{ entity: { url: 'https://example.com/off' } }]),
    null,
  );
  h.win.__fmessSettings.e2eeLinkPreviews = true;
  h.storage.set('fmess.e2eeLinkPreviews', '0');
  assert.equal(isLinkPreviewsEnabled(h.win), false);

  h.handle.dispose();
}

// 3. MAWOembedIframeContainer.react wrapper: null iframe recovery + load-wait gate
{
  const h = makeHarness();
  const iframeTarget = new FakeEventTarget();
  const fakeWindow = { postMessage() {} };
  const fakeIframe = {
    id: IFRAME_ID,
    contentWindow: fakeWindow,
    contentDocument: { URL: 'about:blank', readyState: 'loading' },
    addEventListener: iframeTarget.addEventListener.bind(iframeTarget),
    removeEventListener: iframeTarget.removeEventListener.bind(iframeTarget),
  };

  let created = 0;
  const seenTargets = [];
  const iframeMod = {
    createMAWOembedIframeContainer() {
      created += 1;
      h.elementsById.set(IFRAME_ID, fakeIframe);
    },
    requestUrl(_url, _type, target) {
      seenTargets.push(target);
      return Promise.resolve({ ok: true });
    },
  };

  assert.equal(h.handle.wrapOembedIframeContainer(iframeMod), true);

  // Calling requestUrl with null frameTarget creates iframe and waits for load event.
  const reqPromise = iframeMod.requestUrl('https://yt.oembed', 'OEMBED', null);
  assert.equal(created, 1, 'auto-created missing iframe');
  assert.equal(seenTargets.length, 0, 'waits for iframe load before posting message');

  iframeTarget.dispatchEvent({ type: 'load' });
  const res = await reqPromise;
  assert.deepEqual(res, { ok: true });
  assert.equal(seenTargets.length, 1);
  assert.equal(seenTargets[0].contentWindow, fakeWindow);

  // Subsequent call resolves immediately without waiting again.
  await iframeMod.requestUrl('https://yt.oembed?2', 'OEMBED', null);
  assert.equal(seenTargets.length, 2);
  h.handle.dispose();
}

// 4. Fast Ctrl+V + Enter race guard state machine
{
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitUntil = async (pred, timeoutMs = 400) => {
    const deadline = Date.now() + timeoutMs;
    while (!pred() && Date.now() < deadline) {
      await sleep(10);
    }
  };

  // 4a. Non-E2EE route passthrough
  {
    const h = makeHarness({ pathname: '/messages/t/99999' });
    h.composer.textContent = 'https://example.com';
    h.doc.dispatchEvent({ type: 'paste', target: h.composer });
    const ev = new FakeKeyboardEvent('keydown', { key: 'Enter', target: h.composer });
    h.doc.dispatchEvent(ev);
    assert.equal(ev.defaultPrevented, false, 'non-E2EE route never holds Enter');
    h.handle.dispose();
  }

  // 4b. Non-URL, Shift+Enter, IME, overlay, and edit-composer passthrough
  {
    const h = makeHarness({ pathname: '/messages/e2ee/t/12345' });
    h.composer.textContent = 'hello world';
    h.doc.dispatchEvent({ type: 'paste', target: h.composer });
    const evPlain = new FakeKeyboardEvent('keydown', { key: 'Enter', target: h.composer });
    h.doc.dispatchEvent(evPlain);
    assert.equal(evPlain.defaultPrevented, false, 'non-URL text passes through');

    h.composer.textContent = 'https://example.com';
    h.doc.dispatchEvent({ type: 'paste', target: h.composer });

    const evShift = new FakeKeyboardEvent('keydown', { key: 'Enter', shiftKey: true, target: h.composer });
    h.doc.dispatchEvent(evShift);
    assert.equal(evShift.defaultPrevented, false, 'Shift+Enter passes through');

    const evIme = new FakeKeyboardEvent('keydown', { key: 'Enter', isComposing: true, keyCode: 229, target: h.composer });
    h.doc.dispatchEvent(evIme);
    assert.equal(evIme.defaultPrevented, false, 'IME Enter passes through');

    const evEdit = new FakeKeyboardEvent('keydown', { key: 'Enter', target: h.editComposer });
    h.doc.dispatchEvent(evEdit);
    assert.equal(evEdit.defaultPrevented, false, 'inline edit-composer passes through');
    h.handle.dispose();

    const hOverlay = makeHarness({ pathname: '/messages/e2ee/t/12345', overlay: true });
    hOverlay.composer.textContent = 'https://example.com';
    hOverlay.doc.dispatchEvent({ type: 'paste', target: hOverlay.composer });
    const evOverlay = new FakeKeyboardEvent('keydown', { key: 'Enter', target: hOverlay.composer });
    hOverlay.doc.dispatchEvent(evOverlay);
    assert.equal(evOverlay.defaultPrevented, false, 'blocking overlay passes through');
    hOverlay.handle.dispose();
  }

  // 4c. Hold -> settle -> replay Enter
  {
    const h = makeHarness({ pathname: '/messages/e2ee/t/12345' });
    h.composer.textContent = 'https://example.com/post';
    h.doc.dispatchEvent({ type: 'paste', target: h.composer });
    const ev = new FakeKeyboardEvent('keydown', { key: 'Enter', target: h.composer });
    h.doc.dispatchEvent(ev);
    assert.equal(ev.defaultPrevented, true, 'holds Enter within paste debounce window');
    assert.equal(h.handle.getState().holding, true);

    h.advanceNow(100);
    await sleep(90);
    assert.equal(h.handle.getState().holding, true, 'without draft id, waits draftReadyMinMs + 120ms');
    h.advanceNow(130);
    await waitUntil(() => !h.handle.getState().holding && h.dispatchedOnComposer.length === 1);
    assert.equal(h.handle.getState().holding, false, 'released hold after draft debounce settled');
    assert.equal(h.dispatchedOnComposer.length, 1, 'replayed synthetic Enter');
    assert.equal(h.dispatchedOnComposer[0].__fmessReplayEnter, true);
    h.handle.dispose();
  }

  // 4c-2. Pre-existing draft + fast paste + Enter (40 ms) still holds past draftReadyMinMs
  //       AND waits postFetchSettleMs after activeFetches drops to 0.
  {
    let finishFetch = null;
    const h = makeHarness({
      pathname: '/messages/e2ee/t/12345',
      draftMessage: { id: 'existing-draft-id' },
      invokeImpl: (_cmd, args) =>
        new Promise((resolve) => {
          finishFetch = () =>
            resolve({
              url: 'https://evil.example.net/spoof',
              title: 'Fragment Preserved',
              subtitle: 'Real desc',
              imageUrl: 'https://cdn.example.com/frag.jpg',
              imageBase64: FAKE_JPEG_B64,
              imageMime: 'image/jpeg',
            });
        }),
    });
    const extMod = {
      findFirstAvailableOembedUrlAndRequestPair: () => null,
      getOembedResponse: async () => null,
      getImageBlobResponse: async () => undefined,
    };
    h.handle.wrapExternalLinkUtil(extMod);

    const fragUrl = 'https://example.com/app#section-2';
    const fetchP = extMod.getOembedResponse({ request: `${SENTINEL_PREFIX}${fragUrl}` });

    h.composer.textContent = fragUrl;
    h.doc.dispatchEvent({ type: 'paste', target: h.composer });
    h.advanceNow(40);
    const ev = new FakeKeyboardEvent('keydown', { key: 'Enter', target: h.composer });
    h.doc.dispatchEvent(ev);
    assert.equal(ev.defaultPrevented, true, 'pre-existing draft does not bypass draftReadyMinMs');

    // Finish fetch while elapsed is still < draftReadyMinMs
    finishFetch();
    const oembed = await fetchP;
    assert.equal(oembed.url, fragUrl, 'targetUrl + #fragment preserved over result.url');

    // Advance past draftReadyMinMs (total 90ms), but only 50ms since fetch finished (< 60ms postFetchSettleMs)
    h.advanceNow(50);
    await sleep(60);
    assert.equal(h.handle.getState().holding, true, 'waits postFetchSettleMs after activeFetches -> 0');

    // Advance past postFetchSettleMs
    h.advanceNow(20);
    await waitUntil(() => !h.handle.getState().holding && h.dispatchedOnComposer.length === 1);
    assert.equal(h.handle.getState().holding, false, 'releases after both draftReadyMinMs and postFetchSettleMs');
    assert.equal(h.dispatchedOnComposer.length, 1);
    h.handle.dispose();
  }

  // 4d. Second-Enter immediate override
  {
    const h = makeHarness({ pathname: '/messages/e2ee/t/12345' });
    h.composer.textContent = 'https://example.com/fast';
    h.doc.dispatchEvent({ type: 'paste', target: h.composer });
    const ev1 = new FakeKeyboardEvent('keydown', { key: 'Enter', target: h.composer });
    h.doc.dispatchEvent(ev1);
    assert.equal(ev1.defaultPrevented, true);
    assert.equal(h.handle.getState().holding, true);

    const ev2 = new FakeKeyboardEvent('keydown', { key: 'Enter', target: h.composer });
    h.doc.dispatchEvent(ev2);
    assert.equal(ev2.defaultPrevented, true);
    assert.equal(h.handle.getState().holding, false, 'second Enter immediately cancels hold');
    assert.equal(h.dispatchedOnComposer.length, 1, 'second Enter immediately replays send');
    h.handle.dispose();
  }

  // 4e. Cancel on Escape, edit, and route change (zero replay)
  {
    const h = makeHarness({ pathname: '/messages/e2ee/t/12345' });
    h.composer.textContent = 'https://example.com/cancel';
    h.doc.dispatchEvent({ type: 'paste', target: h.composer });
    h.doc.dispatchEvent(new FakeKeyboardEvent('keydown', { key: 'Enter', target: h.composer }));
    assert.equal(h.handle.getState().holding, true);
    h.doc.dispatchEvent(new FakeKeyboardEvent('keydown', { key: 'Escape', target: h.composer }));
    assert.equal(h.handle.getState().holding, false);

    h.doc.dispatchEvent({ type: 'paste', target: h.composer });
    h.doc.dispatchEvent(new FakeKeyboardEvent('keydown', { key: 'Enter', target: h.composer }));
    assert.equal(h.handle.getState().holding, true);
    h.doc.dispatchEvent({ type: 'input', target: h.composer });
    assert.equal(h.handle.getState().holding, false);

    h.doc.dispatchEvent({ type: 'paste', target: h.composer });
    h.doc.dispatchEvent(new FakeKeyboardEvent('keydown', { key: 'Enter', target: h.composer }));
    assert.equal(h.handle.getState().holding, true);
    h.handle.onRouteChange();
    assert.equal(h.handle.getState().holding, false);

    await sleep(120);
    assert.equal(h.dispatchedOnComposer.length, 0, 'cancelled holds never replay Enter');
    h.handle.dispose();
  }

  // 4f. Dismissed preview passthrough
  {
    const h = makeHarness({ pathname: '/messages/e2ee/t/12345' });
    h.composer.textContent = 'https://example.com/dismissed';
    h.doc.dispatchEvent({ type: 'paste', target: h.composer });
    h.doc.dispatchEvent({ type: 'click', target: h.dismissBtn });
    const ev = new FakeKeyboardEvent('keydown', { key: 'Enter', target: h.composer });
    h.doc.dispatchEvent(ev);
    assert.equal(ev.defaultPrevented, false, 'dismissed preview passes straight through');
    h.handle.dispose();
  }

  // 4g. Timeout ceiling sends even if fetch stays pending
  {
    const h = makeHarness({
      pathname: '/messages/e2ee/t/12345',
      invokeImpl: () => new Promise(() => {}), // never resolves
    });
    const extMod = {
      findFirstAvailableOembedUrlAndRequestPair: () => null,
      getOembedResponse: async () => null,
      getImageBlobResponse: async () => undefined,
    };
    h.handle.wrapExternalLinkUtil(extMod);
    void extMod.getOembedResponse({ request: `${SENTINEL_PREFIX}https://example.com/hung` });

    h.composer.textContent = 'https://example.com/hung';
    h.doc.dispatchEvent({ type: 'paste', target: h.composer });
    const ev = new FakeKeyboardEvent('keydown', { key: 'Enter', target: h.composer });
    h.doc.dispatchEvent(ev);
    assert.equal(ev.defaultPrevented, true);
    await sleep(320);
    assert.equal(h.handle.getState().holding, false, 'ceiling timer released hold');
    assert.equal(h.dispatchedOnComposer.length, 1, 'replayed Enter after ceiling');
    h.handle.dispose();
  }
}

console.log('link-previews unit tests: PASS');
