// Synthetic WebView2 E2E contract check for DOM recognizers and built-in themes.
// Verifies unthemed fast path (zero theme marks / style reads), full lifecycle
// marks under active themes, and clean switching across teams / whatsapp / zalo / default.
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};
const t = window.__messaTest;
assert(t && typeof t.waitFor === 'function', 'window.__messaTest prelude missing');

const uiOf = (el) => el?.getAttribute?.('data-fmess-ui') ?? null;
const byUi = (name, root = document) => [...root.querySelectorAll(`[data-fmess-ui="${name}"]`)];
const waitUi = (name, timeout = 5000) =>
  t.waitFor(() => document.querySelector(`[data-fmess-ui="${name}"]`), { timeout });

const THEME_ONLY_MARKS = [
  'audio-call',
  'video-call',
  'info',
  'list-menu',
  'voice-clip',
  'attach',
  'sticker',
  'gif',
  'record-play',
  'record-stop',
  'emoji',
  'like',
  'send',
  'more-actions',
  'reply-text',
  'reply-title',
  'reply-quote',
  'edit-composer',
  'edit-bar',
  'edit-cancel',
  'edit-box',
  'edit-field',
  'edit-emoji',
  'edit-done',
  'more-emojis',
];

const moveMouse = (target, x, y) => {
  target.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: y, bubbles: true }));
};

const waitFrames = async (count = 2) => {
  for (let i = 0; i < count; i += 1) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
};

const shotDir = typeof globalThis.__THEME_CONTRACT_SHOT_DIR__ === 'string'
  ? globalThis.__THEME_CONTRACT_SHOT_DIR__
  : null;
const capture = async (name) => {
  if (!shotDir) return null;
  const sep = shotDir.includes('\\') ? '\\' : '/';
  const out = `${shotDir}${sep}${name}.png`;
  await t.sleep(250);
  await t.snapshot(out);
  return out;
};

// Trigger a surface tracker sync after DOM state mutations (fixture click/input
// runs production listeners, and clicking header triggers a coalesced sync).
const triggerMarkSync = async () => {
  const header = document.querySelector('.fx-chat-header');
  if (header) {
    header.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  }
  await t.sleep(160);
};

// 1. Unthemed steady state: core marks present, zero theme-only marks, zero themeMarkRuns & themeHookStyleReads.
await waitUi('composer');
await waitUi('chat-header');
await waitUi('details');

const list = document.querySelector('[data-fmess-list], [role="navigation"]');
assert(list, 'sidebar navigation list missing');
const listRect0 = list.getBoundingClientRect();
moveMouse(list, listRect0.left + 30, listRect0.top + 60);
moveMouse(list, listRect0.left + 30, listRect0.top + 100);
await waitFrames(3);

for (const coreMark of ['composer', 'chat-header', 'details']) {
  assert(byUi(coreMark).length >= 1, `expected unthemed core mark data-fmess-ui="${coreMark}"`);
}
for (const themeMark of THEME_ONLY_MARKS) {
  assert(byUi(themeMark).length === 0, `unexpected theme mark in unthemed mode: "${themeMark}"`);
}
const unthemedStats = window.__fmessPerfStats;
assert(unthemedStats && unthemedStats.themeMarkRuns === 0, `expected themeMarkRuns === 0 unthemed, got ${JSON.stringify(unthemedStats)}`);
assert(unthemedStats.themeHookStyleReads === 0, `expected themeHookStyleReads === 0 unthemed, got ${JSON.stringify(unthemedStats)}`);

const screenshots = [];
const defaultShot = await capture('default');
if (defaultShot) screenshots.push(defaultShot);

// 2. Apply `teams` theme and verify all theme marks, search box placeholder, hover, and sidebar collapse.
assert(typeof window.__fmessApplySettings === 'function', '__fmessApplySettings missing');
const baseSettings = { ...(window.__fmessSettings || {}) };
const themeCss = {};
for (const id of ['teams', 'whatsapp', 'zalo']) {
  const res = await fetch(`/__fixture/themes/${id}.css`);
  assert(res.ok, `failed to fetch fixture theme ${id}: ${res.status}`);
  themeCss[id] = await res.text();
}

window.__fmessApplySettings({ ...baseSettings, theme: { css: themeCss.teams, light: false } });
const teamsStyle = await t.waitFor(() => document.getElementById('fmess-theme'), { timeout: 3000 });
assert(teamsStyle && teamsStyle.textContent.includes(themeCss.teams.slice(0, 40)), '#fmess-theme did not install teams');

const expectedBaseline = [
  'chat-header',
  'audio-call',
  'video-call',
  'info',
  'details',
  'list-menu',
  'composer',
  'voice-clip',
  'attach',
  'sticker',
  'gif',
  'more-actions',
  'emoji',
  'like',
];
for (const mark of expectedBaseline) {
  await waitUi(mark, 3000);
  assert(byUi(mark).length >= 1, `expected teams baseline data-fmess-ui="${mark}" to be stamped`);
}
assert(byUi('record-cancel').length === 0, 'more-actions must not be mis-marked as record-cancel');

// Verify #fmess-search-box syncs placeholder with sidebar search input.
const searchInput = document.querySelector('[role="navigation"] input[type="search"]');
assert(searchInput, 'sidebar search input missing');
const searchBox = await t.waitFor(() => document.getElementById('fmess-search-box'), { timeout: 2500 });
assert(searchBox, 'teams theme did not spawn #fmess-search-box');
assert(
  searchBox.textContent === (searchInput.placeholder ?? ''),
  `#fmess-search-box placeholder mismatch: "${searchBox.textContent}" vs "${searchInput.placeholder}"`,
);
const teamsSearchBoxSeen = true;

// Hover over Teams `meet` button (12 90 44) and verify data-fmess-hover + CSS vars.
const teamsListRect = list.getBoundingClientRect();
moveMouse(list, teamsListRect.left + 12 + 22, teamsListRect.top + 90 + 22);
await t.waitFor(() => list.getAttribute('data-fmess-hover') === 'meet', { timeout: 2000 });
assert(list.style.getPropertyValue('--fmess-hover-left').trim() === '12px', 'teams hover left var missing');
assert(list.style.getPropertyValue('--fmess-hover-top').trim() === '90px', 'teams hover top var missing');

// Collapse sidebar -> --fmess-buttons becomes `none`, hover clears and stays clear.
const rootEl = document.documentElement;
const beforeCollapsed = rootEl.hasAttribute('data-fmess-sidebar-collapsed');
rootEl.toggleAttribute('data-fmess-sidebar-collapsed', true);
await waitFrames(3);
assert(
  getComputedStyle(list).getPropertyValue('--fmess-buttons').trim() === 'none',
  `expected --fmess-buttons: none when collapsed, got "${getComputedStyle(list).getPropertyValue('--fmess-buttons')}"`,
);
assert(!list.hasAttribute('data-fmess-hover'), 'teams hover should clear when sidebar collapses');
moveMouse(list, teamsListRect.left + 12 + 22, teamsListRect.top + 90 + 22);
await waitFrames(2);
assert(!list.hasAttribute('data-fmess-hover'), 'teams hover should remain clear while sidebar collapsed');
rootEl.toggleAttribute('data-fmess-sidebar-collapsed', beforeCollapsed);
await waitFrames(2);
const sidebarCollapseToggled = true;

const teamsShot = await capture('teams');
if (teamsShot) screenshots.push(teamsShot);

// 3. Composer typing swaps trailing mark from `like` -> `send`, clearing reverts -> `like`.
const textbox = document.querySelector('[role="main"] [role="textbox"][contenteditable="true"]');
assert(textbox, 'composer textbox missing');
const tbRect = textbox.getBoundingClientRect();
await t.click(Math.round(tbRect.left + 16), Math.round(tbRect.top + tbRect.height / 2));
await t.type('hi');
await t.waitFor(() => byUi('send').length === 1, { timeout: 3000 });
assert(byUi('like').length === 0, 'like mark should clear once send icon renders');
await t.key('a', { modifiers: ['Control'] });
await t.key('Backspace');
await t.waitFor(() => byUi('like').length === 1, { timeout: 3000 });
assert(byUi('send').length === 0, 'send mark should revert to like when composer is emptied');

// 4. Reply bar marks and cleanup.
window.__fixture.startReply('Alice Synced', 'Quoted contract check');
await triggerMarkSync();
for (const mark of ['composer-bar', 'reply-text', 'reply-title', 'reply-quote']) {
  assert(byUi(mark).length === 1, `reply state missing data-fmess-ui="${mark}"`);
}
window.__fixture.stopReply();
await triggerMarkSync();
for (const mark of ['composer-bar', 'reply-text', 'reply-title', 'reply-quote']) {
  assert(byUi(mark).length === 0, `stale reply mark remained after stopReply: "${mark}"`);
}
assert(byUi('composer').length === 1, 'composer mark should remain after stopReply');

// 5. Voice-recording state stamps core `record-cancel` + theme `record-play` / `record-stop`.
window.__fixture.startRecording();
await triggerMarkSync();
for (const mark of ['record-cancel', 'record-play', 'record-stop']) {
  assert(byUi(mark).length === 1, `recording state missing data-fmess-ui="${mark}"`);
}
window.__fixture.stopRecording();
await triggerMarkSync();
for (const mark of ['record-cancel', 'record-play', 'record-stop']) {
  assert(byUi(mark).length === 0, `stale recording mark remained after stopRecording: "${mark}"`);
}
assert(byUi('more-actions').length === 1 && byUi('voice-clip').length === 1, 'composer tools did not restore after recording');

// 6. Edit-message mode marks and cleanup.
window.__fixture.startEdit('Draft being edited');
await triggerMarkSync();
const expectedEdit = [
  'edit-composer',
  'edit-bar',
  'edit-box',
  'edit-field',
  'edit-emoji',
  'edit-done',
  'edit-cancel',
];
for (const mark of expectedEdit) {
  assert(byUi(mark).length === 1, `edit state missing data-fmess-ui="${mark}"`);
}
assert(byUi('composer').length === 0, 'composer mark must clear during edit mode');
assert(uiOf(document.querySelector('.fx-chat-header')) === 'chat-header', 'chat-header mark must stay intact during edit mode');

window.__fixture.stopEdit();
await triggerMarkSync();
for (const mark of expectedEdit) {
  assert(byUi(mark).length === 0, `stale edit mark remained after stopEdit: "${mark}"`);
}
assert(byUi('composer').length === 1, 'composer mark did not restore after stopEdit');

// 7. Reaction picker menu stamps core `reactions` + theme `more-emojis`.
window.__fixture.openReactions();
await triggerMarkSync();
assert(byUi('reactions').length === 1, 'reaction menu missing data-fmess-ui="reactions"');
assert(byUi('more-emojis').length === 1, 'reaction menu missing data-fmess-ui="more-emojis"');
window.__fixture.closeReactions();
await triggerMarkSync();
assert(byUi('reactions').length === 0 && byUi('more-emojis').length === 0, 'reaction marks remained after close');

// 8. Search portal stamps `search-card` + `search-scroller` + `--fmess-search-top` and cleans up.
const sr = searchInput.getBoundingClientRect();
await t.click(Math.round(sr.left + sr.width / 2), Math.round(sr.top + sr.height / 2));
await t.type('a');
const card = await waitUi('search-card', 4000);
const scroller = await waitUi('search-scroller', 4000);
assert(card && scroller, 'search portal marks missing');
assert(Boolean(card.style.getPropertyValue('--fmess-search-top').trim()), '--fmess-search-top not set on search-card');
await t.key('Escape');
await t.waitFor(() => byUi('search-card').length === 0, { timeout: 3000 });
assert(byUi('search-scroller').length === 0, 'search-scroller remained after Escape');

// 9. Switch to `whatsapp` (negative bottom offset `account 12 -8 40`) and `zalo` (`settings 8 -16 48`).
const appliedThemes = ['teams'];

window.__fmessApplySettings({ ...baseSettings, theme: { css: themeCss.whatsapp, light: false } });
await t.waitFor(() => document.getElementById('fmess-theme')?.textContent.includes(themeCss.whatsapp.slice(0, 40)), { timeout: 3000 });
assert(!document.getElementById('fmess-search-box'), '#fmess-search-box should be removed under whatsapp');
const waRect = list.getBoundingClientRect();
moveMouse(list, waRect.left + 12 + 20, waRect.bottom - 8 - 20);
await t.waitFor(() => list.getAttribute('data-fmess-hover') === 'account', { timeout: 2000 });
const waShot = await capture('whatsapp');
if (waShot) screenshots.push(waShot);
appliedThemes.push('whatsapp');

window.__fmessApplySettings({ ...baseSettings, theme: { css: themeCss.zalo, light: false } });
await t.waitFor(() => document.getElementById('fmess-theme')?.textContent.includes(themeCss.zalo.slice(0, 40)), { timeout: 3000 });
const zaloRect = list.getBoundingClientRect();
moveMouse(list, zaloRect.left + 8 + 24, zaloRect.bottom - 16 - 24);
await t.waitFor(() => list.getAttribute('data-fmess-hover') === 'settings', { timeout: 2000 });
const zaloShot = await capture('zalo');
if (zaloShot) screenshots.push(zaloShot);
appliedThemes.push('zalo');

// 10. Return to default (no theme): clean teardown of marks, search box, hover vars/attrs, and stop style reads.
window.__fmessApplySettings({ ...baseSettings, theme: null });
await t.waitFor(() => !document.getElementById('fmess-theme'), { timeout: 3000 });
await t.waitFor(() => !document.getElementById('fmess-search-box'), { timeout: 2500 });
for (const themeMark of THEME_ONLY_MARKS) {
  assert(byUi(themeMark).length === 0, `theme mark remained after returning to default: "${themeMark}"`);
}
for (const coreMark of ['composer', 'chat-header', 'details']) {
  assert(byUi(coreMark).length >= 1, `core mark missing after returning to default: "${coreMark}"`);
}
assert(!list.hasAttribute('data-fmess-hover'), 'data-fmess-hover remained after returning to default');
assert(!rootEl.hasAttribute('data-fmess-window-hover'), 'data-fmess-window-hover remained after returning to default');
assert(!list.style.getPropertyValue('--fmess-hover-left').trim(), '--fmess-hover-left remained on list');
assert(!list.style.getPropertyValue('--fmess-hover-top').trim(), '--fmess-hover-top remained on list');
assert(!rootEl.style.getPropertyValue('--fmess-window-hover-left').trim(), '--fmess-window-hover-left remained on root');
assert(!rootEl.style.getPropertyValue('--fmess-window-hover-top').trim(), '--fmess-window-hover-top remained on root');

const readsAfterReset = window.__fmessPerfStats.themeHookStyleReads;
moveMouse(list, zaloRect.left + 12 + 22, zaloRect.top + 90 + 22);
moveMouse(list, zaloRect.left + 8 + 24, zaloRect.bottom - 16 - 24);
await waitFrames(3);
assert(
  window.__fmessPerfStats.themeHookStyleReads === readsAfterReset,
  `expected themeHookStyleReads to stop incrementing after reset (${readsAfterReset} -> ${window.__fmessPerfStats.themeHookStyleReads})`,
);

// Verify zero CSP violations across all states and themes.
const cspViolations = window.__fixture?.state?.cspViolations || [];
assert(cspViolations.length === 0, `unexpected CSP violations: ${JSON.stringify(cspViolations)}`);

return {
  baselineMarks: expectedBaseline.length,
  unthemedFastPathOk: true,
  sendSwapOk: true,
  replyLifecycleOk: true,
  recordingLifecycleOk: true,
  editLifecycleOk: true,
  reactionsLifecycleOk: true,
  searchPortalOk: true,
  appliedThemes,
  teamsSearchBoxSeen,
  sidebarCollapseToggled,
  cspViolationCount: cspViolations.length,
  screenshots,
  perfStats: window.__fmessPerfStats ?? null,
};
