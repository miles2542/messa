const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

let mode = null;
for (let i = 0; i < 30; i += 1) {
  mode = document.documentElement.getAttribute('data-fmess-sidebar-mode');
  if (mode === 'peek') break;
  await sleep(100);
}
assert(mode === 'peek', `expected main window data-fmess-sidebar-mode="peek", got ${mode}`);
assert(
  document.documentElement.hasAttribute('data-fmess-sidebar-collapsed'),
  'saving settings should preserve sidebar_collapsed=true',
);

return {
  mode,
  collapsed: true,
  ok: true,
};
