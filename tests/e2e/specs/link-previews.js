const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

const origin = window.location.origin;

// 1. Register a synthetic MAWExternalLinkUtil through window.__d so Messa's MODULE_PATCHES wraps it.
let extExports = null;
assert(typeof window.__d === 'function', 'window.__d must be installed');
window.__d('MAWExternalLinkUtil', [], function (_a, _b, _c, _d, mod, exports) {
  exports.findFirstAvailableOembedUrlAndRequestPair = () => null;
  exports.getOembedResponse = async () => null;
  exports.getImageBlobResponse = async () => undefined;
  mod.exports = exports;
  extExports = exports;
});
// In fixture mode window.__d invokes factory immediately or stores it; ensure extExports is populated.
if (!extExports && typeof window.require === 'function') {
  extExports = window.require('MAWExternalLinkUtil');
}
assert(extExports && typeof extExports.findFirstAvailableOembedUrlAndRequestPair === 'function', 'MAWExternalLinkUtil not wrapped');

// 2. Real Tauri IPC fetch_og_preview -> JS hook -> PNG Blob
const pngPair = extExports.findFirstAvailableOembedUrlAndRequestPair([
  { entity: { url: `${origin}/og-test` } },
]);
assert(pngPair && pngPair.oEmbedRequest.startsWith('messa-og://'), `expected sentinel pair, got ${JSON.stringify(pngPair)}`);
const pngOembed = await extExports.getOembedResponse({
  request: pngPair.oEmbedRequest,
  fallbackUrl: pngPair.oEmbedUrl,
});
assert(pngOembed && pngOembed.title === 'Synthetic OG Page', `unexpected PNG oembed: ${JSON.stringify(pngOembed)}`);
assert(pngOembed.author_name === 'Fixture Open Graph subtitle', `unexpected subtitle: ${JSON.stringify(pngOembed)}`);
const pngBlob = await extExports.getImageBlobResponse({ xmaData: pngOembed });
assert(pngBlob instanceof Blob && pngBlob.type === 'image/png' && pngBlob.size >= 100, `expected PNG blob, got ${pngBlob?.type} (${pngBlob?.size})`);

// 3. Real Tauri IPC fetch_og_preview -> WebView2 WebP -> JPEG transcoding!
const webpPair = extExports.findFirstAvailableOembedUrlAndRequestPair([
  { entity: { url: `${origin}/og-test-webp` } },
]);
assert(webpPair && webpPair.oEmbedRequest.startsWith('messa-og://'), 'expected sentinel pair for webp');
const webpOembed = await extExports.getOembedResponse({
  request: webpPair.oEmbedRequest,
  fallbackUrl: webpPair.oEmbedUrl,
});
assert(webpOembed && webpOembed.title === 'Synthetic WebP OG', `unexpected WebP oembed: ${JSON.stringify(webpOembed)}`);
const jpegBlob = await extExports.getImageBlobResponse({ xmaData: webpOembed });
assert(jpegBlob instanceof Blob && jpegBlob.type === 'image/jpeg' && jpegBlob.size >= 100, `expected transcoded JPEG blob, got ${jpegBlob?.type} (${jpegBlob?.size})`);

// 4. SSRF rejection of disallowed hosts (different loopback port & AWS metadata IP)
const ssrfLoopback = await window.__TAURI_INTERNALS__.invoke('fetch_og_preview', {
  url: 'http://127.0.0.1:1/secret',
});
assert(ssrfLoopback === null, `expected null for disallowed loopback port, got ${JSON.stringify(ssrfLoopback)}`);

const ssrfMeta = await window.__TAURI_INTERNALS__.invoke('fetch_og_preview', {
  url: 'http://169.254.169.254/latest/meta-data/',
});
assert(ssrfMeta === null, `expected null for metadata IP, got ${JSON.stringify(ssrfMeta)}`);

// 5. Fast paste + Enter hold on synthetic /messages/e2ee/t/... route
window.history.pushState({}, '', '/messages/e2ee/t/200001');
const textbox = document.querySelector('[role="main"] [role="textbox"][contenteditable="true"]');
assert(textbox, 'composer textbox missing');

let replayedEnter = false;
textbox.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.__fmessReplayEnter) {
    replayedEnter = true;
    textbox.textContent = '';
  }
});

textbox.focus();
textbox.textContent = `${origin}/og-test`;
textbox.dispatchEvent(new Event('paste', { bubbles: true }));

const firstEnter = new KeyboardEvent('keydown', {
  key: 'Enter',
  code: 'Enter',
  keyCode: 13,
  which: 13,
  bubbles: true,
  cancelable: true,
});
textbox.dispatchEvent(firstEnter);
assert(firstEnter.defaultPrevented === true, 'initial fast Enter on E2EE route must be held');

const deadline = Date.now() + 2500;
while (!replayedEnter && Date.now() < deadline) {
  await sleep(30);
}
assert(replayedEnter === true, 'held Enter did not replay after debounce settled');

return {
  pngTitle: pngOembed.title,
  pngMime: pngBlob.type,
  pngSize: pngBlob.size,
  webpTranscodedMime: jpegBlob.type,
  webpTranscodedSize: jpegBlob.size,
  ssrfBlocked: ssrfLoopback === null && ssrfMeta === null,
  e2eeEnterHeldAndReplayed: replayedEnter,
};
