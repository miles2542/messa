const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

await sleep(100);
const collapsed = document.documentElement.hasAttribute('data-fmess-sidebar-collapsed');
assert(collapsed, 'sidebar_collapsed should survive a full reload from settings.json');
assert(window.__fmessSettings?.sidebarCollapsed === true, 'window.__fmessSettings.sidebarCollapsed should be true after reload');

return {
  collapsed,
  timeOrigin: performance.timeOrigin,
  ok: true,
};
