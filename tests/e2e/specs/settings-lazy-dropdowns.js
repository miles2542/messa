// Synthetic E2E spec (Settings window): verifies lazy dropdown rendering,
// zero closed-menu DOM churn during load and unrelated toggles, first/second
// open behavior, optgroups, disabled options, keyboard nav (including typeahead),
// live updates while open, and dirtying across locale switches.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

// Wait for Settings hydration and real font list load.
for (let i = 0; i < 100; i += 1) {
  const fontSelect = document.getElementById('font');
  if (
    document.getElementById('version')?.textContent?.trim() &&
    fontSelect &&
    fontSelect.options.length > 5
  ) {
    break;
  }
  await sleep(50);
}
await sleep(200);

const regWraps = [
  ...document.querySelectorAll('[data-for-select]'),
  ...document.querySelectorAll('[data-for-pref]'),
];
const allMenus = [...document.querySelectorAll('.dd-menu')];
const menuFor = (wrap) => allMenus[regWraps.indexOf(wrap)];

const fontSelect = document.getElementById('font');
const fontWrap = document.querySelector('[data-for-select="font"]');
const fontTrigger = fontWrap?.querySelector('.dd-trigger');
const fontMenu = menuFor(fontWrap);
const langSelect = document.querySelector('select[data-key="language"]');
const langWrap = document.querySelector('[data-for-select="language"]');
const langTrigger = langWrap?.querySelector('.dd-trigger');
const langMenu = menuFor(langWrap);
const zoomSelect = document.querySelector('select[data-key="zoom"]');
const zoomWrap = document.querySelector('[data-for-select="zoom"]');
const zoomTrigger = zoomWrap?.querySelector('.dd-trigger');
const zoomMenu = menuFor(zoomWrap);

assert(fontSelect && fontWrap && fontTrigger && fontMenu, 'font dropdown elements missing');
assert(langSelect && langWrap && langTrigger && langMenu, 'language dropdown elements missing');
assert(zoomSelect && zoomWrap && zoomTrigger && zoomMenu, 'zoom dropdown elements missing');

// 1. Zero .dd-opt buttons exist while all dropdowns are closed after initial load + font load.
const closedOptCountAfterLoad = document.querySelectorAll('.dd-menu .dd-opt').length;
assert(closedOptCountAfterLoad === 0, `expected 0 closed .dd-opt nodes after load, got ${closedOptCountAfterLoad}`);

// Observe all .dd-menu nodes for childList churn.
const countOptNodes = (list) => {
  let n = 0;
  for (const node of list) {
    if (node.nodeType !== 1) continue;
    if (node.classList?.contains('dd-opt')) n += 1;
    else if (node.querySelectorAll) n += node.querySelectorAll('.dd-opt').length;
  }
  return n;
};
let added = 0;
let removed = 0;
const mo = new MutationObserver((mutations) => {
  for (const m of mutations) {
    added += countOptNodes(m.addedNodes);
    removed += countOptNodes(m.removedNodes);
  }
});
for (const m of allMenus) mo.observe(m, { childList: true });
const drain = () => {
  for (const m of mo.takeRecords()) {
    added += countOptNodes(m.addedNodes);
    removed += countOptNodes(m.removedNodes);
  }
  const snap = { added, removed };
  added = 0;
  removed = 0;
  return snap;
};

// 2. Unrelated checkbox toggle must cause ZERO .dd-opt churn while menus are closed.
const spellCheck = document.querySelector('input[data-key="spellCheck"]');
assert(spellCheck, 'spellCheck checkbox missing');
spellCheck.click();
await sleep(200);
spellCheck.click();
await sleep(200);
const toggleChurn = drain();
assert(toggleChurn.added === 0 && toggleChurn.removed === 0, `unexpected dropdown churn on unrelated toggle: ${JSON.stringify(toggleChurn)}`);

// 3. First open of Font dropdown lazily builds all options and optgroup labels.
const nativeFontCount = fontSelect.options.length;
const nativeGroupCount = fontSelect.querySelectorAll('optgroup').length;
const tOpen = performance.now();
fontTrigger.click();
const firstOpenMs = Math.round((performance.now() - tOpen) * 100) / 100;
const openChurn = drain();
assert(fontTrigger.getAttribute('aria-expanded') === 'true', 'font dropdown did not open');
assert(openChurn.added === nativeFontCount, `expected ${nativeFontCount} options built on first open, got ${openChurn.added}`);
assert(fontMenu.querySelectorAll('.dd-opt').length === nativeFontCount, 'font menu option count mismatch');
assert(fontMenu.querySelectorAll('.dd-group-label').length === nativeGroupCount, 'font menu optgroup count mismatch');
const selectedFontBtns = fontMenu.querySelectorAll('.dd-opt[aria-selected="true"]');
assert(selectedFontBtns.length === 1, `expected 1 selected font option, got ${selectedFontBtns.length}`);
const fontPreviewNodes = [...fontMenu.querySelectorAll('.dd-opt-text')].filter((el) => Boolean(el.style.fontFamily));
assert(fontPreviewNodes.length === nativeFontCount - 1, `expected ${nativeFontCount - 1} font preview styles, got ${fontPreviewNodes.length}`);

// 4. Keyboard navigation: Home, ArrowDown, End, ArrowUp, printable typeahead, Escape restores focus.
fontTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
const firstText = fontMenu.querySelector('.dd-opt.focused')?.textContent?.trim();
fontTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
const secondText = fontMenu.querySelector('.dd-opt.focused')?.textContent?.trim();
assert(firstText && secondText && firstText !== secondText, 'ArrowDown did not move focus');
fontTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
const lastText = fontMenu.querySelector('.dd-opt.focused')?.textContent?.trim();
assert(lastText && lastText !== firstText, 'End did not move focus to last option');
fontTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
const prevText = fontMenu.querySelector('.dd-opt.focused')?.textContent?.trim();
assert(prevText && prevText !== lastText, 'ArrowUp did not move focus');

// Typeahead matches a known option starting character (use first char of secondText if ASCII letter).
const taChar = (secondText || 'a').trim()[0]?.toLowerCase() || 'a';
fontTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
fontTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: taChar, bubbles: true, cancelable: true }));
const taFocused = fontMenu.querySelector('.dd-opt.focused')?.textContent?.trim()?.toLowerCase() || '';
assert(taFocused.startsWith(taChar), `typeahead "${taChar}" focused "${taFocused}"`);

// Escape closes menu and restores focus to trigger.
fontTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
await sleep(30);
assert(fontTrigger.getAttribute('aria-expanded') === 'false', 'Escape did not close font dropdown');
assert(document.activeElement === fontTrigger, 'Escape did not restore focus to trigger');

// 5. Second open reuses cached DOM (0 added/removed nodes).
const tOpen2 = performance.now();
fontTrigger.click();
const secondOpenMs = Math.round((performance.now() - tOpen2) * 100) / 100;
const secondOpenChurn = drain();
assert(secondOpenChurn.added === 0 && secondOpenChurn.removed === 0, `expected 0 churn on cached second open, got ${JSON.stringify(secondOpenChurn)}`);
fontTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
await sleep(30);

// 6. Disabled option handling + live update while open.
const injected = new Option('Disabled Test Option', '__disabled_test__');
injected.disabled = true;
const injectedAfter = new Option('Live Added Option', '__live_added__');
zoomSelect.append(injected);
zoomTrigger.click();
const disabledBtn = zoomMenu.querySelector('.dd-opt[data-value="__disabled_test__"]');
assert(disabledBtn && disabledBtn.disabled === true, 'disabled option button missing or not disabled');
// End should skip the trailing disabled option and land on the previous enabled option.
zoomTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
const focusedSkipDisabled = zoomMenu.querySelector('.dd-opt.focused');
assert(focusedSkipDisabled && !focusedSkipDisabled.disabled, 'End landed on disabled option');

// Append another option while zoom menu is OPEN and trigger refresh -> must appear live.
zoomSelect.append(injectedAfter);
const origZoomText = zoomSelect.options[0].textContent;
zoomSelect.options[0].textContent = '50% LIVE';
window.__messaRefreshSettings?.();
await sleep(120);
assert(
  zoomMenu.querySelector('.dd-opt[data-value="__live_added__"]'),
  'open dropdown did not reflect live option addition',
);
assert(
  zoomMenu.querySelector('.dd-opt[data-value="0.5"] .dd-opt-text')?.textContent === '50% LIVE',
  'open dropdown did not reflect live option label change',
);
zoomSelect.options[0].textContent = origZoomText;
injected.remove();
injectedAfter.remove();
zoomTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
await sleep(30);

// 7. Locale switch marks closed menus dirty without rebuilding until next open.
langTrigger.click();
await sleep(20);
const enAutoLabel = langMenu.querySelector('.dd-opt[data-value=""] .dd-opt-text')?.textContent;
langTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
await sleep(30);
drain();

// Switch to Vietnamese (remember to switch back to original language afterward!).
const origLangVal = langSelect.value;
langSelect.value = 'vi';
langSelect.dispatchEvent(new Event('change', { bubbles: true }));
await sleep(250);
const viLocaleClosedChurn = drain();
assert(
  viLocaleClosedChurn.added === 0 && viLocaleClosedChurn.removed === 0,
  `locale switch rebuilt closed menus eagerly: ${JSON.stringify(viLocaleClosedChurn)}`,
);
langTrigger.click();
await sleep(20);
const viAutoLabel = langMenu.querySelector('.dd-opt[data-value=""] .dd-opt-text')?.textContent;
assert(viAutoLabel && viAutoLabel !== enAutoLabel, `expected Vietnamese label on next open, got "${viAutoLabel}" (was "${enAutoLabel}")`);
langTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
await sleep(30);

// Restore original language.
langSelect.value = origLangVal;
langSelect.dispatchEvent(new Event('change', { bubbles: true }));
await sleep(250);
mo.disconnect();

return {
  ok: true,
  closedOptCountAfterLoad,
  nativeFontCount,
  firstOpenMs,
  secondOpenMs,
  enAutoLabel,
  viAutoLabel,
};
