const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

// Wait for settings UI controls to render from get_settings IPC.
let cb = null;
for (let i = 0; i < 40; i += 1) {
  cb = document.querySelector('input[type="checkbox"][data-key="showPinnedChats"]');
  if (cb && document.getElementById('version')?.textContent?.trim()) break;
  await sleep(100);
}
assert(cb, 'showPinnedChats checkbox not found in settings.html');
const checkUpdatesBtn = document.getElementById('check-updates');
assert(checkUpdatesBtn, '#check-updates button not found in settings.html');
const versionText = document.getElementById('version')?.textContent?.trim() ?? '';
assert(/^(Messa |v)\d+\.\d+/.test(versionText), `unexpected version text: ${versionText}`);
const checkedBefore = cb.checked;
assert(checkedBefore === false, `expected showPinnedChats to start false, got ${checkedBefore}`);

cb.checked = true;
cb.dispatchEvent(new Event('change', { bubbles: true }));
await sleep(300);

return {
  checkedBefore,
  checkedAfter: cb.checked,
  selector: 'input[data-key="showPinnedChats"]',
};
