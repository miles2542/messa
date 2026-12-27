const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

// Switch to built-in Teams theme; verify Accent controls show disabled notice.
let teamsCard = null;
for (let i = 0; i < 40; i += 1) {
  teamsCard = [...document.querySelectorAll('button.theme-card')].find((b) =>
    b.textContent.trim().includes('Teams'),
  );
  if (teamsCard) break;
  await sleep(100);
}
assert(teamsCard, 'Teams theme card not found');
teamsCard.click();
await sleep(300);

const notice = document.getElementById('accent-disabled-notice');
assert(notice && !notice.hidden, 'accent-disabled-notice should be visible when Teams theme is active');
const body = document.querySelector('.accent-interactive-body');
assert(body?.inert === true, 'accent-interactive-body should be inert when Teams theme is active');

// Switch back to Default Messenger; verify saved Peach swatch is still selected.
const defaultCard = [...document.querySelectorAll('button.theme-card')].find((b) =>
  b.textContent.trim().includes('Messenger'),
);
assert(defaultCard, 'Default Messenger theme card not found');
defaultCard.click();
await sleep(300);

assert(notice.hidden === true, 'accent-disabled-notice should hide on Default Messenger');
assert(body?.inert === false, 'accent-interactive-body should not be inert on Default Messenger');
const peachBtn = document.querySelector('#accent-swatch-grid button[data-preset="peach"]');
assert(peachBtn?.getAttribute('aria-checked') === 'true', 'Peach swatch should remain preserved after theme round-trip');

return {
  noticeShownOnTeams: true,
  preservedAfterReturn: true,
};
