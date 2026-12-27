// Synthetic E2E step 2 (Settings window): verifies the selected taskbar badge
// mode survives a full Settings reload and can switch back to Numbers.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};
const invoke = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args);

for (let i = 0; i < 40; i += 1) {
  if (
    document.getElementById('version')?.textContent?.trim() &&
    document.querySelector('#badge-mode-seg [data-seg-value="dot"][aria-checked="true"]')
  ) {
    break;
  }
  await sleep(100);
}

const seg = document.getElementById('badge-mode-seg');
const activeVal = () =>
  seg?.querySelector('.seg-btn[aria-checked="true"]')?.dataset.segValue ?? null;

assert(activeVal() === 'dot', `expected persisted active=dot after reload, got ${activeVal()}`);
const afterReload = await invoke('get_settings');
assert(
  afterReload.badge === true && afterReload.badgeStyle === 'dot',
  `expected persisted dot settings after reload, got ${JSON.stringify(afterReload)}`,
);

seg.querySelector('.seg-btn[data-seg-value="number"]').click();
let restored = null;
for (let i = 0; i < 40; i += 1) {
  const view = await invoke('get_settings');
  if (view.badge === true && view.badgeStyle === 'number') {
    restored = view;
    break;
  }
  await sleep(50);
}
assert(restored, 'timed out waiting for restore to number');
assert(activeVal() === 'number', `expected active=number after restore, got ${activeVal()}`);

return {
  ok: true,
  afterReload: { badge: afterReload.badge, badgeStyle: afterReload.badgeStyle },
  restored: { badge: restored.badge, badgeStyle: restored.badgeStyle },
};
