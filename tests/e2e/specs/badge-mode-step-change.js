// Synthetic E2E step 1 (Settings window): verifies #sec-notifications 3-way
// taskbar badge segmented control (Off / Dot / Numbers), keyboard navigation,
// search visibility, and persistence before reloading Settings.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};
const invoke = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args);

for (let i = 0; i < 40; i += 1) {
  if (
    document.getElementById('version')?.textContent?.trim() &&
    document.querySelector('#badge-mode-seg [data-seg-value="number"][aria-checked="true"]')
  ) {
    break;
  }
  await sleep(100);
}

const seg = document.getElementById('badge-mode-seg');
assert(seg && seg.closest('#sec-notifications'), '#badge-mode-seg missing from #sec-notifications');
const btnFor = (val) => seg.querySelector(`.seg-btn[data-seg-value="${val}"]`);
const activeVal = () =>
  seg.querySelector('.seg-btn[aria-checked="true"]')?.dataset.segValue ?? null;

async function waitForSettings(pred, label) {
  for (let i = 0; i < 40; i += 1) {
    const view = await invoke('get_settings');
    if (pred(view)) return view;
    await sleep(50);
  }
  throw new Error(`timed out waiting for ${label}`);
}

const initial = await waitForSettings(
  (v) => v.badge === true && v.badgeStyle === 'number',
  'initial number default',
);
assert(activeVal() === 'number', `expected initial active=number, got ${activeVal()}`);

// Click Dot.
btnFor('dot').click();
const afterDot = await waitForSettings(
  (v) => v.badge === true && v.badgeStyle === 'dot',
  'dot selection',
);
assert(activeVal() === 'dot', `expected active=dot, got ${activeVal()}`);

// Click Off (preserves badgeStyle='dot' while setting badge=false).
btnFor('off').click();
const afterOff = await waitForSettings(
  (v) => v.badge === false && v.badgeStyle === 'dot',
  'off selection',
);
assert(activeVal() === 'off', `expected active=off, got ${activeVal()}`);

// Keyboard ArrowRight from Off moves to Dot.
const offBtn = btnFor('off');
offBtn.focus();
offBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
const afterKey = await waitForSettings(
  (v) => v.badge === true && v.badgeStyle === 'dot',
  'ArrowRight to dot',
);
assert(activeVal() === 'dot', `expected active=dot after ArrowRight, got ${activeVal()}`);

// Live search filtering finds the badge row cleanly.
const search = document.getElementById('search');
search.value = 'badge';
search.dispatchEvent(new Event('input', { bubbles: true }));
await sleep(30);
const badgeRow = seg.closest('[data-row]');
assert(badgeRow && !badgeRow.hidden, 'badge row hidden when searching "badge"');
search.value = '';
search.dispatchEvent(new Event('input', { bubbles: true }));
await sleep(30);

// Trigger Settings refresh and verify selection stays intact, then close Settings.
window.__messaRefreshSettings?.();
await sleep(100);
assert(activeVal() === 'dot', `expected active=dot after refresh, got ${activeVal()}`);
await invoke('close_settings');

return {
  ok: true,
  initial: { badge: initial.badge, badgeStyle: initial.badgeStyle },
  afterDot: { badge: afterDot.badge, badgeStyle: afterDot.badgeStyle },
  afterOff: { badge: afterOff.badge, badgeStyle: afterOff.badgeStyle },
  afterKey: { badge: afterKey.badge, badgeStyle: afterKey.badgeStyle },
};
