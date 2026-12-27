// Synthetic E2E (640x800): verifies narrow single-pane compact mode (<= 780px),
// inline back-arrow placement, Ctrl+K search-to-list routing, Escape back to list,
// and clean coexistence with collapsed sidebar modes (hidden/rail/peek).
const t = window.__messaTest;
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

const root = document.documentElement;
for (let i = 0; i < 30; i += 1) {
  if (root.getAttribute('data-fmess-compact')) break;
  await t.sleep(100);
}
const initialMode = root.getAttribute('data-fmess-compact');
assert(initialMode === 'chat' || initialMode === 'list', `expected compact mode at 640px, got ${initialMode}`);

// Verify :where() positioning rule is present.
const hasWhereRule = [...document.querySelectorAll('style')].some((s) =>
  s.textContent.includes(':where([data-fmess-list], [data-fmess-chat-row] > :nth-child(2))'),
);
assert(hasWhereRule, ':where() sidebar positioning rule missing');

// Ensure we are on a chat view first.
if (root.getAttribute('data-fmess-compact') === 'list') {
  const firstRow = document.querySelector('[data-fmess-list] [role="row"] a[href*="/messages/"]');
  assert(firstRow, 'no chat row found');
  firstRow.click();
  await t.sleep(200);
}
assert(root.getAttribute('data-fmess-compact') === 'chat', `expected chat view, got ${root.getAttribute('data-fmess-compact')}`);

const main = document.querySelector('[role="main"]');
const list = document.querySelector('[data-fmess-list]');
assert(main && list, 'main or list missing');
assert(getComputedStyle(list).display === 'none', 'list should be hidden in compact chat view');
const mainWidth = Math.round(main.getBoundingClientRect().width);
assert(mainWidth >= 560, `compact chat main width clipped: ${mainWidth}px`);

const backBtn = document.querySelector('.fmess-compact-back');
assert(backBtn && !backBtn.hidden, 'compact back button missing or hidden');
const header = document.querySelector('[data-fmess-ui="chat-header"]');
assert(header && header.contains(backBtn), 'compact back button not inside chat-header');
const sidebarToggle = document.getElementById('fmess-sidebar-toggle');
assert(!sidebarToggle || sidebarToggle.hidden, 'sidebar toggle should be hidden in compact mode');

// Click back arrow -> list view (even when desktop sidebar is collapsed in hidden mode).
window.__fmessApplySettings?.({ sidebarCollapsed: true, sidebarCollapseMode: 'hidden' });
backBtn.click();
await t.sleep(150);
assert(root.getAttribute('data-fmess-compact') === 'list', `expected list view after back click, got ${root.getAttribute('data-fmess-compact')}`);
assert(getComputedStyle(main).display === 'none', 'main should be hidden in compact list view');
const listWidth = Math.round(list.getBoundingClientRect().width);
assert(listWidth >= 560, `compact list width collapsed while sidebarCollapsed=true: ${listWidth}px`);
assert(!list.inert, 'compact list must not be inert when sidebarCollapsed=true');

// Open chat again, then test Ctrl+K routing back to list.
const rowLink = document.querySelector('[data-fmess-list] [role="row"] a[href*="/messages/"]');
rowLink.click();
await t.sleep(200);
assert(root.getAttribute('data-fmess-compact') === 'chat', 'row click did not return to compact chat view');

window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true, cancelable: true }));
await t.sleep(200);
assert(root.getAttribute('data-fmess-compact') === 'list', `Ctrl+K did not route back to list, got ${root.getAttribute('data-fmess-compact')}`);

// Open chat again, then press Escape: closes details first if open, then returns to list.
const activeSearch = document.activeElement;
if (activeSearch && typeof activeSearch.blur === 'function') activeSearch.blur();
const nextRow =
  document.querySelector('[data-fmess-list] [role="row"] a[href*="/messages/"]') ??
  document.querySelector('[data-fmess-list] [role="option"]');
assert(nextRow, 'no chat row or search option found after Ctrl+K');
nextRow.click();
await t.sleep(200);
assert(root.getAttribute('data-fmess-compact') === 'chat', `expected chat view before Escape, got ${root.getAttribute('data-fmess-compact')}`);
if (root.hasAttribute('data-fmess-compact-details')) {
  const detailsBack = document.querySelector('.fmess-compact-details-back');
  assert(Boolean(detailsBack), 'compact details back button missing when details pane is open');
  await t.key('Escape');
  await t.sleep(200);
  assert(!root.hasAttribute('data-fmess-compact-details'), 'first Escape did not close compact details pane');
  assert(root.getAttribute('data-fmess-compact') === 'chat', 'first Escape should stay in chat after closing details');
}
await t.key('Escape');
await t.sleep(200);
assert(root.getAttribute('data-fmess-compact') === 'list', `Escape did not return to list, got ${root.getAttribute('data-fmess-compact')}`);

return {
  ok: true,
  mainWidth,
  listWidth,
  backVisible: !backBtn.hidden,
  ctrlKRouted: true,
  escapeRouted: true,
};
