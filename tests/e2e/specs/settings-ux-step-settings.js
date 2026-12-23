// Synthetic E2E step (Settings window): verifies Update Banner geometry & state
// transitions across all 7 states without overflow, plus Escape key precedence
// (IME ignored -> open dropdown closed -> non-empty search cleared -> window closes).
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

// Wait for Settings UI to hydrate.
for (let i = 0; i < 40; i += 1) {
  if (document.getElementById('version')?.textContent?.trim() && typeof window.__messaSetUpdateState === 'function') {
    break;
  }
  await sleep(100);
}
assert(typeof window.__messaSetUpdateState === 'function', '__messaSetUpdateState missing');

const header = document.getElementById('brand-header');
const bar = header?.querySelector('.brand-update-bar');
const statusEl = document.getElementById('update-status');
const btn = document.getElementById('check-updates');
const progress = document.getElementById('update-progress');
const notesBox = document.getElementById('update-notes');
const notesBody = document.getElementById('update-notes-body');
assert(header && bar && statusEl && btn && progress && notesBox && notesBody, 'brand/update banner elements missing');

// Verify get_update_status IPC is permitted and returns a valid snapshot.
const liveStatus = await window.__TAURI_INTERNALS__.invoke('get_update_status');
assert(liveStatus && typeof liveStatus.state === 'string', `unexpected get_update_status payload: ${JSON.stringify(liveStatus)}`);

const sampleNotes = [
  "## What's new in Messa v26.12.2",
  '',
  '### Navigation',
  '- **Faster switching:** Jump between recent chats.',
  '  - Hold `Ctrl` for numbered jump badges.',
  '- **Cleaner updates:** Progress and notes stay inside Settings.',
].join('\n');
const states = [
  ['idle', {}],
  ['checking', {}],
  ['up-to-date', {}],
  ['available', { version: '26.12.1', notes: sampleNotes }],
  ['downloading', { version: '26.12.1', progress: 64 }],
  ['ready', { version: '26.12.1' }],
  ['error', { error: 'Network unavailable' }],
];

const checkedStates = [];
for (const [state, opts] of states) {
  window.__messaSetUpdateState(state, opts);
  await sleep(30);
  assert(header.dataset.updateState === state, `expected data-update-state=${state}, got ${header.dataset.updateState}`);
  assert(progress.hidden === (state !== 'downloading'), `progress visibility mismatch in state=${state}`);
  assert(notesBox.hidden === (state !== 'available'), `notes visibility mismatch in state=${state}`);
  if (state === 'available') {
    const headings = notesBody.querySelectorAll('.update-notes-heading');
    assert(headings.length === 1 && headings[0].textContent === 'Navigation', `expected 1 Navigation heading, got ${headings.length}`);
    assert(!notesBody.textContent.includes('###'), 'raw markdown ### leaked into rendered release notes');
    assert(!notesBody.textContent.includes("What's new in Messa"), 'redundant top-level title should be omitted');
    assert(notesBody.querySelectorAll(':scope > ul > li').length === 2, 'expected 2 top-level release-note bullets');
    assert(notesBody.querySelectorAll('ul ul li').length === 1, 'expected 1 nested sub-bullet');
    const nr = notesBody.getBoundingClientRect();
    assert(nr.height <= 152, `notes body exceeded max-height (${nr.height})`);
  }
  const hr = header.getBoundingClientRect();
  const br = btn.getBoundingClientRect();
  const sr = statusEl.getBoundingClientRect();
  assert(header.scrollWidth <= header.clientWidth + 2, `header horizontal overflow in state=${state}`);
  assert(br.right <= hr.right + 2, `update button clipped right in state=${state} (${br.right} > ${hr.right})`);
  assert(br.height >= 24 && br.height <= 40, `update button wrapped/collapsed height=${br.height} in state=${state}`);
  assert(sr.width > 40, `update status collapsed in state=${state}`);
  checkedStates.push(state);
}
window.__messaSetUpdateState('idle');
await sleep(30);

// Escape precedence checks:
// Wrap window.__messaCloseSettings so we can assert close_settings is NOT called
// for IME / search-clear / dropdown-close / text-input-blur, and IS called on the final Escape
// (deferring the actual window teardown so probe/mod.rs reads our return value first).
let closeSettingsCalls = 0;
const origClose = window.__messaCloseSettings;
assert(typeof origClose === 'function', '__messaCloseSettings missing');
window.__messaCloseSettings = function () {
  closeSettingsCalls += 1;
  setTimeout(() => {
    origClose().catch((err) => { console.error('close_settings failed:', err); });
  }, 500);
  return Promise.resolve();
};

// 1. IME composition Escape must NOT clear search or close window.
const search = document.getElementById('search');
assert(search, '#search input missing');
search.focus();
search.value = 'theme';
search.dispatchEvent(new Event('input', { bubbles: true }));
await sleep(40);
const imeEv = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
Object.defineProperty(imeEv, 'isComposing', { value: true });
search.dispatchEvent(imeEv);
await sleep(40);
assert(search.value === 'theme', 'Escape during IME composition cleared search unexpectedly');
assert(closeSettingsCalls === 0, 'Escape during IME triggered close_settings');

const key229Ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
Object.defineProperty(key229Ev, 'keyCode', { value: 229 });
search.dispatchEvent(key229Ev);
await sleep(40);
assert(search.value === 'theme', 'Escape with keyCode=229 cleared search unexpectedly');
assert(closeSettingsCalls === 0, 'Escape with keyCode=229 triggered close_settings');

// 2. Normal Escape on non-empty focused search clears search without closing Settings.
search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
await sleep(50);
assert(search.value === '', `Escape did not clear non-empty search (got "${search.value}")`);
assert(closeSettingsCalls === 0, 'Escape clearing search triggered close_settings');

// 3. Open a custom dropdown; Escape closes the dropdown without closing Settings.
const ddTrigger = document.querySelector('.dd-trigger');
assert(ddTrigger, 'custom dropdown trigger missing');
ddTrigger.click();
await sleep(50);
assert(ddTrigger.getAttribute('aria-expanded') === 'true', 'dropdown did not open');
window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
await sleep(50);
assert(ddTrigger.getAttribute('aria-expanded') === 'false', 'Escape did not close open dropdown');
assert(closeSettingsCalls === 0, 'Escape closing dropdown triggered close_settings');

// 4. Final Escape (empty search, no dropdown) invokes close_settings.
search.blur();
window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
await sleep(40);
assert(closeSettingsCalls === 1, `expected close_settings to be called once, got ${closeSettingsCalls}`);

return {
  checkedStates,
  imeIgnored: true,
  searchCleared: true,
  dropdownClosed: true,
  escapeCloseScheduled: true,
  closeSettingsCalls,
};
