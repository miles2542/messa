// Synthetic E2E spec: verifies splash teardown, __fmessCustomIcon, in-DOM
// Account Popup (3 zones, Quick Toggles, Customize, keyboard nav, focus return,
// outside-click dismiss), and three-dot menu Messa settings injection + teardown
// on reused [role="menu"] nodes.
const t = window.__messaTest;
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

// 1. Splash already tore down cleanly on chats ready; custom-icon flag is false.
await t.waitFor(() => !document.getElementById('fmess-splash'), 3000, 'splash teardown');
assert(window.__fmessCustomIcon === false, `expected __fmessCustomIcon=false, got ${window.__fmessCustomIcon}`);

// 2. Mount the new-message link in the fixture's Chats header so account.ts
//    places #fmess-account, then verify the in-DOM Account Popup.
const sidebarHead = document.querySelector('.fx-sidebar-head');
assert(sidebarHead, 'fixture .fx-sidebar-head not found');
if (!sidebarHead.querySelector('a[href="/messages/new/"]')) {
  const newMsg = document.createElement('a');
  newMsg.href = '/messages/new/';
  newMsg.textContent = '+';
  sidebarHead.append(newMsg);
}
const accountBtn = await t.waitFor(() => document.getElementById('fmess-account'), 4000, 'account button');
accountBtn.click();
const menu = await t.waitFor(
  () => {
    const el = document.getElementById('fmess-account-menu');
    return el && el.dataset.open === '1' ? el : null;
  },
  2000,
  'account popup open',
);

const togglesBefore = [...menu.querySelectorAll('[role="menuitemcheckbox"]')];
assert(togglesBefore.length === 3, `expected 3 default quick toggles, got ${togglesBefore.length}`);
assert(
  togglesBefore.every((row) => Boolean(row.querySelector('svg.mm-ico'))),
  'quick toggle rows must render flush monochrome icons',
);
assert(
  Boolean(menu.querySelector('svg[viewBox="0 0 1024 1024"]')),
  'account popup must render the real 1024x1024 Messa crystal SVG',
);
const redactRow = togglesBefore[0];
const redactBefore = redactRow.getAttribute('aria-checked');
redactRow.click();
await t.sleep(80);
assert(
  redactRow.getAttribute('aria-checked') !== redactBefore &&
    document.documentElement.hasAttribute('data-fmess-redact') === (redactBefore !== 'true'),
  'clicking Redact Mode quick toggle did not toggle live redact state',
);
const headName = menu.querySelector('.mm-zone-head-name');
assert(headName, 'account popup header name missing');
if (document.documentElement.hasAttribute('data-fmess-redact')) {
  const c = getComputedStyle(headName).color;
  assert(c === 'rgba(0, 0, 0, 0)' || c === 'transparent', `account header name was not redacted (color=${c})`);
}
// Restore Redact Mode back to off.
redactRow.click();
await t.sleep(80);

// Customize mode retains keyboard focus on the toggled checkbox row.
const custBtn = menu.querySelector('.mm-cust-btn');
assert(custBtn, 'Customize button missing in account popup');
custBtn.click();
await t.sleep(60);
const custCheck = menu.querySelector('[role="menuitemcheckbox"][data-toggle-id]');
assert(custCheck, 'Customize toggle checkbox missing data-toggle-id');
const toggleId = custCheck.getAttribute('data-toggle-id');
custCheck.focus();
custCheck.click();
await t.sleep(60);
assert(
  document.activeElement?.getAttribute?.('data-toggle-id') === toggleId,
  `Customize toggle lost keyboard focus (active=${document.activeElement?.tagName})`,
);
// Restore toggle and exit Customize mode.
document.activeElement.click();
await t.sleep(60);
menu.querySelector('.mm-cust-btn')?.click();
await t.sleep(60);

// Escape closes menu and returns focus to #fmess-account.
menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
await t.sleep(80);
assert(menu.dataset.open === '0', 'Escape did not close account popup');
assert(document.activeElement === accountBtn, 'Escape did not return focus to #fmess-account');

// 3. Left-sidebar chat-row `...` menu (separator after item 2, NOT item 0) must NOT get Messa settings.
const chatRowMenu = document.createElement('div');
chatRowMenu.setAttribute('role', 'menu');
Object.assign(chatRowMenu.style, {
  position: 'fixed',
  left: '40px',
  top: '200px',
  width: '240px',
  height: '220px',
  background: '#fff',
});
for (let i = 0; i < 5; i += 1) {
  const item = document.createElement('div');
  item.setAttribute('role', 'menuitem');
  item.textContent = `Chat action ${i}`;
  chatRowMenu.append(item);
  if (i === 2) {
    const sep = document.createElement('div');
    sep.setAttribute('role', 'separator');
    chatRowMenu.append(sep);
  }
}
document.body.append(chatRowMenu);
await t.sleep(160);
assert(
  !chatRowMenu.querySelector('[data-fmess-messa-entry="1"]'),
  'chat-row context menu falsely received Messa settings injection',
);
chatRowMenu.remove();

// 4. Top-left Chats three-dot menu injection + clean teardown on reused [role="menu"] node.
const mockMenu = document.createElement('div');
mockMenu.setAttribute('role', 'menu');
Object.assign(mockMenu.style, {
  position: 'fixed',
  left: '40px',
  top: '60px',
  width: '240px',
  height: '240px',
  background: '#fff',
});
for (let i = 0; i < 5; i += 1) {
  const item = document.createElement('div');
  item.setAttribute('role', 'menuitem');
  item.textContent = i === 0 ? 'Preferences' : `Item ${i}`;
  mockMenu.append(item);
  if (i === 0) {
    const sep = document.createElement('div');
    sep.setAttribute('role', 'separator');
    mockMenu.append(sep);
  }
}
document.body.append(mockMenu);

const injected = await t.waitFor(
  () => mockMenu.querySelector('[data-fmess-messa-entry="1"]'),
  1500,
  'three-dot Messa settings injection',
);
assert(
  injected.previousElementSibling?.textContent === 'Preferences',
  'Messa settings entry was not injected directly below Preferences',
);
assert(
  Boolean(injected.querySelector('svg[viewBox="0 0 1024 1024"]')),
  'three-dot Messa settings entry must render the real 1024x1024 Messa crystal SVG',
);

// Simulate React reusing the same [role="menu"] node for a right-side context menu.
mockMenu.style.left = '900px';
mockMenu.replaceChildren(
  (() => {
    const a = document.createElement('div');
    a.setAttribute('role', 'menuitem');
    a.textContent = 'Reply';
    return a;
  })(),
  injected,
);
await t.waitFor(
  () => !mockMenu.querySelector('[data-fmess-messa-entry="1"]'),
  1500,
  'three-dot Messa settings teardown on reused menu',
);
mockMenu.remove();

return {
  splashGone: !document.getElementById('fmess-splash'),
  customIcon: window.__fmessCustomIcon,
  quickToggleCount: togglesBefore.length,
  threeDotInjectedAndTornDown: true,
};
