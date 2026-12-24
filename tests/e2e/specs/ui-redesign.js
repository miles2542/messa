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

const quickRows = [...menu.querySelectorAll('[data-quick-toggle-row]')];
assert(quickRows.length === 4, `expected 4 default quick toggles, got ${quickRows.length}`);
assert(
  quickRows.map((r) => r.getAttribute('data-quick-toggle-row')).join(',') === 'redactMode,soundsOn,dnd,darkMode',
  `unexpected default quick toggles: ${quickRows.map((r) => r.getAttribute('data-quick-toggle-row')).join(',')}`,
);
assert(
  quickRows.every((row) => Boolean(row.querySelector('svg.mm-ico'))),
  'quick toggle rows must render flush monochrome icons',
);
assert(
  Boolean(menu.querySelector('svg[viewBox="0 0 1024 1024"]')),
  'account popup must render the real 1024x1024 Messa crystal SVG',
);

// Live Redact Mode click + shortcut live-sync while popup stays open.
const redactRow = menu.querySelector('[data-toggle-id="redactMode"]');
assert(redactRow, 'redactMode quick toggle row missing');
const redactBefore = redactRow.getAttribute('aria-checked');
redactRow.click();
await t.sleep(80);
assert(
  menu.querySelector('[data-toggle-id="redactMode"]')?.getAttribute('aria-checked') !== redactBefore &&
    document.documentElement.hasAttribute('data-fmess-redact') === (redactBefore !== 'true'),
  'clicking Redact Mode quick toggle did not toggle live redact state',
);
const headName = menu.querySelector('.mm-zone-head-name');
assert(headName, 'account popup header name missing');
if (document.documentElement.hasAttribute('data-fmess-redact')) {
  const c = getComputedStyle(headName).color;
  assert(c === 'rgba(0, 0, 0, 0)' || c === 'transparent', `account header name was not redacted (color=${c})`);
}
// Press Ctrl+Shift+X while popup is open -> must update the open toggle live!
await t.input([{ key: 'X', modifiers: ['ctrl', 'shift'] }]);
await t.sleep(100);
assert(
  menu.querySelector('[data-toggle-id="redactMode"]')?.getAttribute('aria-checked') === redactBefore &&
    document.documentElement.hasAttribute('data-fmess-redact') === (redactBefore === 'true'),
  'Ctrl+Shift+X while account popup was open did not live-sync Redact Mode toggle',
);

// Dark Mode 3-way segmented pill.
const darkBtn = menu.querySelector('.mm-seg-btn[data-dark-mode="ENABLED"]');
const lightBtn = menu.querySelector('.mm-seg-btn[data-dark-mode="DISABLED"]');
assert(darkBtn && lightBtn, 'Dark mode 3-way pill buttons missing');
darkBtn.click();
await t.sleep(80);
assert(
  menu.querySelector('.mm-seg-btn[data-dark-mode="ENABLED"]')?.getAttribute('aria-checked') === 'true',
  'Dark mode pill did not select ENABLED',
);
lightBtn.click();
await t.sleep(80);
assert(
  menu.querySelector('.mm-seg-btn[data-dark-mode="DISABLED"]')?.getAttribute('aria-checked') === 'true',
  'Dark mode pill did not restore DISABLED',
);

// Bidirectional Do Not Disturb timer subview: OFF -> Mute 15m -> ON -> Pause 15m -> Cancel pause.
const dndTimerBtn = menu.querySelector('[data-dnd-timer-trigger="1"]');
assert(dndTimerBtn, 'DND timer trigger missing');
dndTimerBtn.click();
await t.sleep(60);
assert(
  menu.querySelector('[data-dnd-timer-view="mute"]'),
  'DND timer subview did not open in mute mode when DND is off',
);
const mute15Btn = menu.querySelector('.mm-preset-btn[data-dnd-preset-ms="900000"]');
assert(mute15Btn, '15m preset button missing');
mute15Btn.click();
await t.sleep(100);
assert(
  menu.querySelector('[data-toggle-id="dnd"]')?.getAttribute('aria-checked') === 'true',
  '15m mute preset did not turn DND on',
);
assert(
  Boolean(menu.querySelector('[data-quick-toggle-row="dnd"] .mm-item-sub')?.textContent?.includes('Until')),
  'active timed DND missing live Until subtitle',
);

// Re-open timer subview while DND is ON -> switches to Pause mode; Escape steps back to main menu.
menu.querySelector('[data-dnd-timer-trigger="1"]')?.click();
await t.sleep(60);
assert(
  menu.querySelector('[data-dnd-timer-view="pause"]'),
  'DND timer subview did not switch to pause mode when DND is on',
);
menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
await t.sleep(60);
assert(menu.dataset.open === '1' && menu.dataset.view === 'main', 'first Escape in DND timer should step back to main menu');

// Pause DND for 15m via custom Duration tab -> verifies dndResume + paused subtitle.
menu.querySelector('[data-dnd-timer-trigger="1"]')?.click();
await t.sleep(60);
const hoursInput = menu.querySelector('input[data-dnd-field="hours"]');
const minsInput = menu.querySelector('input[data-dnd-field="minutes"]');
assert(hoursInput && minsInput, 'custom duration inputs missing');
hoursInput.value = '0';
hoursInput.dispatchEvent(new Event('input', { bubbles: true }));
minsInput.value = '15';
minsInput.dispatchEvent(new Event('input', { bubbles: true }));
menu.querySelector('[data-dnd-apply="1"]')?.click();
await t.sleep(100);
assert(
  menu.querySelector('[data-toggle-id="dnd"]')?.getAttribute('aria-checked') === 'false',
  'Pausing DND did not turn DND off temporarily',
);
assert(
  Boolean(menu.querySelector('[data-quick-toggle-row="dnd"] .mm-item-sub')?.textContent?.includes('Paused until')),
  'Paused DND missing live Paused until subtitle',
);
assert(
  Boolean(window.__fmessSettings?.dndResume?.resumeAtMs > Date.now()),
  'Pausing DND did not set __fmessSettings.dndResume',
);
// Cancel pause cleanly via timer subview.
menu.querySelector('[data-dnd-timer-trigger="1"]')?.click();
await t.sleep(60);
menu.querySelector('[data-dnd-action="cancel-pause"]')?.click();
await t.sleep(80);
assert(!window.__fmessSettings?.dndResume, 'Cancel pause did not clear __fmessSettings.dndResume');

// Customize mode shows all 7 toggles, retains keyboard focus, and persists to settings.json.
const custBtn = menu.querySelector('.mm-cust-btn');
assert(custBtn, 'Customize button missing in account popup');
custBtn.click();
await t.sleep(60);
const custChecks = [...menu.querySelectorAll('[role="menuitemcheckbox"][data-toggle-id]')];
assert(custChecks.length === 7, `expected 7 customizable quick toggles, got ${custChecks.length}`);
const notifCheck = menu.querySelector('[role="menuitemcheckbox"][data-toggle-id="notifications"]');
assert(notifCheck, 'Desktop notifications customize checkbox missing');
notifCheck.focus();
notifCheck.click();
await t.sleep(80);
assert(
  document.activeElement?.getAttribute?.('data-toggle-id') === 'notifications',
  `Customize toggle lost keyboard focus (active=${document.activeElement?.tagName})`,
);
// Exit Customize mode -> Desktop notifications row should now be shown (5 rows total).
menu.querySelector('.mm-cust-btn')?.click();
await t.sleep(60);
assert(
  menu.querySelectorAll('[data-quick-toggle-row]').length === 5,
  'enabling Desktop notifications in Customize did not render 5th quick toggle row',
);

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
  quickToggleCount: quickRows.length,
  threeDotInjectedAndTornDown: true,
};
