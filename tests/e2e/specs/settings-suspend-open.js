// Synthetic E2E step 1 (Settings window): verifies initial hydration, checks
// list_fonts caching on repeat IPC calls, and triggers Escape close (hide + suspend).
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

for (let i = 0; i < 40; i += 1) {
  if (
    document.getElementById('version')?.textContent?.trim() &&
    document.querySelectorAll('input[data-key], select[data-key]').length > 0
  ) {
    break;
  }
  await sleep(100);
}
const version = document.getElementById('version')?.textContent?.trim() || '';
assert(version.length > 0, 'Settings #version did not hydrate');

const invoke = window.__TAURI_INTERNALS__.invoke;
const t0 = performance.now();
const firstFonts = await invoke('list_fonts');
const firstMs = performance.now() - t0;

const t1 = performance.now();
const secondFonts = await invoke('list_fonts');
const secondMs = performance.now() - t1;

assert(Array.isArray(firstFonts?.installed) && firstFonts.installed.length > 0, 'list_fonts returned no installed fonts');
assert(
  JSON.stringify(firstFonts.installed) === JSON.stringify(secondFonts.installed),
  'repeat list_fonts returned mismatched installed fonts',
);

// Trigger Escape close shortly after returning so probe/mod.rs captures our result first.
setTimeout(() => {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
}, 500);

return {
  ok: true,
  version,
  fontCount: firstFonts.installed.length,
  firstMs: Math.round(firstMs * 10) / 10,
  secondMs: Math.round(secondMs * 10) / 10,
};
