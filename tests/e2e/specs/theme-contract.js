// Synthetic WebView2 E2E contract check for DOM recognizers and built-in themes.
// Drives un-stamped fixture DOM states through real production recognizers and
// applies teams / whatsapp / zalo CSS served from the loopback fixture server.
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};
const t = window.__messaTest;
assert(t && typeof t.waitFor === 'function', 'window.__messaTest prelude missing');

const uiOf = (el) => el?.getAttribute?.('data-fmess-ui') ?? null;
const byUi = (name, root = document) => [...root.querySelectorAll(`[data-fmess-ui="${name}"]`)];
const waitUi = (name, timeout = 5000) =>
  t.waitFor(() => document.querySelector(`[data-fmess-ui="${name}"]`), { timeout });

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
// runs production listeners, and clicking an inert spot triggers the fast 50ms sync).
const triggerMarkSync = async () => {
  const header = document.querySelector('.fx-chat-header');
  if (header) {
    header.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  }
  await t.sleep(160);
};

// 1. Default baseline marks stamped by production recognizers (NOT pre-stamped in fixture).
await waitUi('composer');
await waitUi('chat-header');
await waitUi('details');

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
  assert(byUi(mark).length >= 1, `expected baseline data-fmess-ui="${mark}" to be stamped`);
}
assert(byUi('record-cancel').length === 0, 'more-actions must not be mis-marked as record-cancel');

// Capture default screenshot before state transitions.
const screenshots = [];
const defaultShot = await capture('default');
if (defaultShot) screenshots.push(defaultShot);

// 2. Composer typing swaps trailing mark from `like` -> `send`, clearing reverts -> `like`.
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

// 3. Reply bar marks and cleanup.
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

// 4. Voice-recording state stamps core `record-cancel` + theme `record-play` / `record-stop`.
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

// 5. Edit-message mode marks and cleanup.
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

// 6. Reaction picker menu stamps core `reactions` + theme `more-emojis`.
window.__fixture.openReactions();
await triggerMarkSync();
assert(byUi('reactions').length === 1, 'reaction menu missing data-fmess-ui="reactions"');
assert(byUi('more-emojis').length === 1, 'reaction menu missing data-fmess-ui="more-emojis"');
window.__fixture.closeReactions();
await triggerMarkSync();
assert(byUi('reactions').length === 0 && byUi('more-emojis').length === 0, 'reaction marks remained after close');

// 7. Search portal stamps `search-card` + `search-scroller` + `--fmess-search-top` and cleans up.
const searchInput = document.querySelector('[role="navigation"] input[type="search"]');
assert(searchInput, 'sidebar search input missing');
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

// 8. Built-in theme switching (`teams`, `whatsapp`, `zalo`, back to default).
assert(typeof window.__fmessApplySettings === 'function', '__fmessApplySettings missing');
const baseSettings = { ...(window.__fmessSettings || {}) };
const appliedThemes = [];

let teamsSearchBoxSeen = false;
let sidebarCollapseToggled = false;

for (const id of ['teams', 'whatsapp', 'zalo']) {
  const res = await fetch(`/__fixture/themes/${id}.css`);
  assert(res.ok, `failed to fetch fixture theme ${id}: ${res.status}`);
  const css = await res.text();
  window.__fmessApplySettings({ ...baseSettings, theme: { css, light: false } });
  const styleEl = await t.waitFor(() => document.getElementById('fmess-theme'), { timeout: 3000 });
  assert(styleEl && styleEl.textContent.includes(css.slice(0, 40)), `#fmess-theme did not install ${id}`);
  if (id === 'teams') {
    const searchBox = await t.waitFor(() => document.getElementById('fmess-search-box'), { timeout: 2500 });
    assert(searchBox, 'teams theme did not spawn #fmess-search-box');
    teamsSearchBoxSeen = true;

    // Verify data-fmess-sidebar-collapsed toggles cleanly without throwing.
    const rootEl = document.documentElement;
    const beforeCollapsed = rootEl.hasAttribute('data-fmess-sidebar-collapsed');
    rootEl.toggleAttribute('data-fmess-sidebar-collapsed', !beforeCollapsed);
    sidebarCollapseToggled = rootEl.hasAttribute('data-fmess-sidebar-collapsed') !== beforeCollapsed;
    rootEl.toggleAttribute('data-fmess-sidebar-collapsed', beforeCollapsed);
    assert(sidebarCollapseToggled, 'data-fmess-sidebar-collapsed failed to toggle');
  }
  const shot = await capture(id);
  if (shot) screenshots.push(shot);
  appliedThemes.push(id);
}

// Return to default (no theme).
window.__fmessApplySettings({ ...baseSettings, theme: null });
await t.waitFor(() => !document.getElementById('fmess-theme'), { timeout: 3000 });
await t.waitFor(() => !document.getElementById('fmess-search-box'), { timeout: 2500 });
assert(!document.getElementById('fmess-theme'), '#fmess-theme remained after clearing theme');
assert(!document.getElementById('fmess-search-box'), '#fmess-search-box remained after clearing teams theme');

// Verify zero CSP violations across all states and themes.
const cspViolations = window.__fixture?.state?.cspViolations || [];
assert(cspViolations.length === 0, `unexpected CSP violations: ${JSON.stringify(cspViolations)}`);

return {
  baselineMarks: expectedBaseline.length,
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
