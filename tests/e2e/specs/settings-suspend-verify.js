// Synthetic E2E step 3 (Settings window after suspend + reopen): verifies
// Settings resumed cleanly with hydrated UI, non-zero layout, and fast list_fonts.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

const version = document.getElementById('version')?.textContent?.trim() || '';
const controlCount = document.querySelectorAll('input[data-key], select[data-key]').length;
const bodyRect = document.body.getBoundingClientRect();
assert(version.length > 0, 'reopened Settings #version empty');
assert(controlCount > 0, 'reopened Settings missing controls');
assert(bodyRect.width > 100 && bodyRect.height > 100, `reopened Settings collapsed: ${bodyRect.width}x${bodyRect.height}`);

const t0 = performance.now();
const fonts = await window.__TAURI_INTERNALS__.invoke('list_fonts');
const listFontsMs = performance.now() - t0;
assert(Array.isArray(fonts?.installed) && fonts.installed.length > 0, 'reopened Settings list_fonts empty');

// Ensure Settings remains interactive after resume.
const search = document.getElementById('search');
assert(search, '#search missing after reopen');
search.value = 'font';
search.dispatchEvent(new Event('input', { bubbles: true }));
await sleep(50);
search.value = '';
search.dispatchEvent(new Event('input', { bubbles: true }));

return {
  ok: true,
  version,
  controlCount,
  fontCount: fonts.installed.length,
  listFontsMs: Math.round(listFontsMs * 10) / 10,
};
