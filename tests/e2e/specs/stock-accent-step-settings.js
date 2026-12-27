const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

// Wait for Appearance section and Accent swatch grid to render.
let peachBtn = null;
for (let i = 0; i < 40; i += 1) {
  peachBtn = document.querySelector('#accent-swatch-grid button[data-preset="peach"]');
  if (peachBtn && document.getElementById('version')?.textContent?.trim()) break;
  await sleep(100);
}
assert(peachBtn, 'Peach accent preset button not found in settings.html');

// Drawer must start collapsed by default.
const drawerToggle = document.getElementById('accent-drawer-toggle');
const drawerPanel = document.getElementById('accent-drawer-panel');
assert(drawerToggle && drawerPanel, 'More color options drawer controls missing');
assert(drawerToggle.getAttribute('aria-expanded') === 'false', 'drawer should start collapsed');
assert(drawerPanel.hidden === true, 'drawer panel should start hidden');

// Click Peach preset.
peachBtn.click();
await sleep(250);
assert(peachBtn.getAttribute('aria-checked') === 'true', 'Peach swatch should be selected');

// Expand drawer and enable Apply to Settings window.
drawerToggle.click();
await sleep(100);
assert(drawerToggle.getAttribute('aria-expanded') === 'true', 'drawer should expand on click');
assert(drawerPanel.hidden === false, 'drawer panel should become visible');

const settingsOpt = document.getElementById('accent-opt-settings');
assert(settingsOpt, 'accent-opt-settings toggle missing');
settingsOpt.checked = true;
settingsOpt.dispatchEvent(new Event('change', { bubbles: true }));
await sleep(250);

const rootAccent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim().toLowerCase();
assert(rootAccent && rootAccent !== '#4f46e5', `expected Settings window --accent to update, got ${rootAccent}`);

return {
  selectedHex: '#f6a68c',
  drawerExpanded: !drawerPanel.hidden,
  settingsAccent: rootAccent,
};
