const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

// Wait for settings page to initialize
let delaySelect = null;
for (let i = 0; i < 40; i += 1) {
  delaySelect = document.querySelector('select[data-key="shortcutHintDelayMs"]');
  if (delaySelect && document.getElementById('version')?.textContent?.trim()) break;
  await sleep(100);
}
assert(delaySelect, 'select[data-key="shortcutHintDelayMs"] not found in settings.html');

const hideToggleInput = document.querySelector('input[data-key="hideSidebarToggle"]');
assert(hideToggleInput, 'input[data-key="hideSidebarToggle"] not found in settings.html');

// Set Shortcut badge delay to "0" (Off)
delaySelect.value = '0';
delaySelect.dispatchEvent(new Event('change', { bubbles: true }));
await sleep(250);
assert(delaySelect.value === '0', `expected shortcutHintDelayMs="0", got "${delaySelect.value}"`);

// Enable "Hide sidebar toggle button"
if (!hideToggleInput.checked) {
  hideToggleInput.click();
  await sleep(300);
}
assert(hideToggleInput.checked === true, 'hideSidebarToggle switch did not check');

return {
  ok: true,
  delayValue: delaySelect.value,
  hideSidebarToggle: hideToggleInput.checked,
};
