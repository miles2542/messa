const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

let seg = null;
for (let i = 0; i < 40; i += 1) {
  seg = document.getElementById('sidebar-collapse-seg');
  if (seg && document.getElementById('version')?.textContent?.trim()) break;
  await sleep(100);
}
assert(seg, '#sidebar-collapse-seg not found in settings.html');

const select = document.querySelector('select[data-key="sidebarCollapseMode"]');
assert(select, 'select[data-key="sidebarCollapseMode"] not found');

const btnHide = seg.querySelector('button[data-seg-value=""]');
const btnRail = seg.querySelector('button[data-seg-value="rail"]');
const btnPeek = seg.querySelector('button[data-seg-value="peek"]');
assert(btnHide && btnRail && btnPeek, 'expected Hide/Avatars/Hover segmented buttons');

btnHide.click();
await sleep(200);
assert(btnHide.getAttribute('aria-checked') === 'true' && select.value === '', 'Hide button did not update segmented control');

btnRail.click();
await sleep(250);
assert(btnRail.getAttribute('aria-checked') === 'true' && select.value === 'rail', 'Avatars button did not update segmented control');

btnPeek.click();
await sleep(350);
assert(btnPeek.getAttribute('aria-checked') === 'true' && select.value === 'peek', 'Hover button did not update segmented control');

return {
  finalValue: select.value,
  ariaChecked: {
    hide: btnHide.getAttribute('aria-checked'),
    rail: btnRail.getAttribute('aria-checked'),
    peek: btnPeek.getAttribute('aria-checked'),
  },
  ok: true,
};
