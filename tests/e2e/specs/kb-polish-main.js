const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};
const sendInput = async (steps) => {
  const prev = window.__fmessInputDone || 0;
  window.__fmessInputError = null;
  window.__fmessInputRequest = steps;
  const deadline = Date.now() + 8000;
  while ((window.__fmessInputDone || 0) === prev) {
    if (Date.now() > deadline) throw new Error('CDP input timed out');
    await sleep(30);
  }
  if (window.__fmessInputError) throw new Error(String(window.__fmessInputError));
};

const currentThread = () => location.pathname.match(/^\/messages\/(?:e2ee\/)?t\/([^/]+)/)?.[1] || null;

// Wait for chat list & composer
for (let i = 0; i < 40; i += 1) {
  if (
    document.querySelector('[role="grid"] [role="row"] a[href*="/messages/"]') &&
    document.querySelector('[role="main"] [role="textbox"][contenteditable="true"]')
  ) {
    break;
  }
  await sleep(50);
}

// 1. Open search (Ctrl+K), type 'a', verify hold-Ctrl badges render on search results
await sendInput([{ key: 'k', modifiers: ['ctrl'] }]);
await sleep(160);
const searchInput = document.querySelector('[data-fmess-ui="search-input"], input[type="search"]');
assert(searchInput, 'search input missing after Ctrl+K');
await sendInput([{ type: 'a' }]);

let searchOpts = [];
for (let i = 0; i < 30; i += 1) {
  searchOpts = [...document.querySelectorAll('#fx-search-listbox [role="option"]')];
  if (searchOpts.length >= 2) break;
  await sleep(60);
}
assert(searchOpts.length >= 2, `expected >= 2 search options, got ${searchOpts.length}`);

// Hold Ctrl past 140 ms default delay -> badges align on search options
await sendInput([{ keyDown: 'Control', modifiers: ['ctrl'] }]);
await sleep(220);
const searchBadges = [...document.querySelectorAll('.fmess-jump-badge')];
assert(searchBadges.length >= 2, `expected >= 2 search badges, got ${searchBadges.length}`);
const cardRect = document.querySelector('[data-fmess-ui="search-card"]')?.getBoundingClientRect();
assert(cardRect && cardRect.width > 0, 'search card rect missing');
const firstBadgeRect = searchBadges[0].getBoundingClientRect();
assert(
  firstBadgeRect.top >= cardRect.top - 4 && firstBadgeRect.bottom <= cardRect.bottom + 4,
  `first search badge outside search card: badge=${JSON.stringify(firstBadgeRect)} card=${JSON.stringify(cardRect)}`,
);
await sendInput([{ keyUp: 'Control' }]);
await sleep(160);
assert(document.querySelectorAll('.fmess-jump-badge').length === 0, 'search badges did not clear on keyup');

// 2. Press Ctrl+2 while search is open -> selects 2nd search option
const secondOpt = searchOpts[1];
const expectedText = (secondOpt.textContent || '').trim();
let clickedSecond = false;
secondOpt.addEventListener('click', () => {
  clickedSecond = true;
}, { once: true });
await sendInput([{ key: '2', modifiers: ['ctrl'] }]);
await sleep(180);
assert(clickedSecond, `Ctrl+2 did not click 2nd search option (${expectedText})`);

// Ensure search overlay is closed before toast checks
await sendInput([{ key: 'Escape' }]);
await sleep(120);

// 3. Ctrl+Shift+M verified-success toast appears when mutation resolves
await sendInput([{ key: 'M', modifiers: ['ctrl', 'shift'] }]);
let toastText = '';
for (let i = 0; i < 25; i += 1) {
  const pill = document.getElementById('fmess-action-toast');
  if (pill && pill.dataset.visible === '1') {
    toastText = (pill.textContent || '').trim();
    break;
  }
  await sleep(50);
}
assert(
  toastText.includes('Notification sounds') || toastText.includes('âm thanh thông báo'),
  `expected sounds toast after Ctrl+Shift+M, got "${toastText}"`,
);

// Hide existing toast cleanly before testing failure path
if (window.__fmessActionToast) window.__fmessActionToast.hide();
await sleep(220);

// 4. Forced mutation failure must NOT show action toast
const soundsMod = window.require?.('MWChatChangeSoundsSettingMutation');
assert(soundsMod && typeof soundsMod.commit === 'function', 'MWChatChangeSoundsSettingMutation missing in fixture');
const origCommit = soundsMod.commit;
soundsMod.commit = () => Promise.reject(new Error('forced-e2e-failure'));
let toastShownOnFailure = false;
try {
  await sendInput([{ key: 'M', modifiers: ['ctrl', 'shift'] }]);
  await sleep(300);
  const pill = document.getElementById('fmess-action-toast');
  toastShownOnFailure = Boolean(pill && pill.dataset.visible === '1');
} finally {
  soundsMod.commit = origCommit;
}
assert(!toastShownOnFailure, 'action toast must NOT appear when soundsOn mutation fails');

return {
  ok: true,
  searchBadgeCount: searchBadges.length,
  clickedSecond,
  toastText,
  toastShownOnFailure,
  thread: currentThread(),
};
