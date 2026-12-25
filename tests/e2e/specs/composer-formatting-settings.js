const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

// Wait for Settings UI to hydrate
let toggle = null;
for (let i = 0; i < 40; i += 1) {
  toggle = document.querySelector('input[data-key="composerFormatting"]');
  if (toggle && toggle.checked) break;
  await sleep(50);
}
assert(toggle && toggle.checked, 'composerFormatting toggle should default to checked');

const chips = [...document.querySelectorAll('#auto-wrap-chips .symbol-chip')];
assert(chips.length === 4, `expected 4 auto-wrap chips, got ${chips.length}`);
assert(chips.every((c) => c.getAttribute('aria-pressed') === 'true'), 'all 4 chips should default to pressed');

// Uncheck '*' chip and verify aria-pressed flips & persists
const starChip = chips.find((c) => c.dataset.wrapSymbol === '*');
assert(starChip, 'star chip missing');
starChip.click();
await sleep(250);
assert(starChip.getAttribute('aria-pressed') === 'false', 'star chip did not toggle off');

// Toggle composerFormatting OFF and verify nested chip row disables
toggle.click();
await sleep(300);
assert(!toggle.checked, 'composerFormatting did not toggle off');
const nestedRow = document.querySelector('[data-needs="composerFormatting"]');
assert(nestedRow && nestedRow.classList.contains('disabled'), 'nested auto-wrap row did not become disabled');
assert(chips.every((c) => c.disabled), 'chips did not become disabled when composerFormatting is off');

return { ok: true, starDisabled: true, formattingDisabled: true };
