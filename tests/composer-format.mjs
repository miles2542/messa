// Unit tests for composer rich Markdown formatting transforms, bare-key symbol
// auto-wrapping, shortcut coexistence, and non-composer focus guards.
// `node tests/composer-format.mjs`
import assert from 'node:assert/strict';
import {
  DEFAULT_AUTO_WRAP_SYMBOLS,
  findActiveFormattingTextbox,
  handleAutoWrapKeyDown,
  normalizeAutoWrapSymbols,
  shouldAutoWrapSelection,
  transformFormatText,
} from '../src-tauri/src/inject/features/composer-format.ts';
import { createShortcutStore, eventToChord } from '../src-tauri/src/inject/features/shortcut-registry.ts';

const results = [];
const test = (name, fn) => {
  try {
    fn();
    results.push(`PASS ${name}`);
  } catch (err) {
    results.push(`FAIL ${name}: ${err?.message || err}`);
  }
};

// 1. Inline formats: wrap, unwrap (inside & surrounding), whitespace trimming
test('inline formats wrap and toggle-unwrap idempotently', () => {
  const cases = [
    ['bold', '*'],
    ['italic', '_'],
    ['strikethrough', '~'],
    ['code', '`'],
  ];
  for (const [kind, m] of cases) {
    // Wrap plain word
    const wrapped = transformFormatText('say hello world', 4, 9, kind);
    assert.equal(wrapped.changed, true);
    assert.equal(wrapped.text, `say ${m}hello${m} world`);
    assert.equal(wrapped.selectionStart, 5);
    assert.equal(wrapped.selectionEnd, 10);

    // Toggle off when surrounding delimiters exist (selection kept on inner text)
    const unwrappedOuter = transformFormatText(wrapped.text, wrapped.selectionStart, wrapped.selectionEnd, kind);
    assert.equal(unwrappedOuter.changed, true);
    assert.equal(unwrappedOuter.text, 'say hello world');
    assert.equal(unwrappedOuter.selectionStart, 4);
    assert.equal(unwrappedOuter.selectionEnd, 9);

    // Toggle off when delimiters are inside selection
    const unwrappedInner = transformFormatText(`say ${m}hello${m} world`, 4, 11, kind);
    assert.equal(unwrappedInner.changed, true);
    assert.equal(unwrappedInner.text, 'say hello world');
    assert.equal(unwrappedInner.selectionStart, 4);
    assert.equal(unwrappedInner.selectionEnd, 9);
  }
});

test('inline formats keep leading/trailing whitespace outside delimiters', () => {
  const res = transformFormatText('  hello world  ', 0, 15, 'bold');
  assert.equal(res.changed, true);
  assert.equal(res.text, '  *hello world*  ');
  assert.equal(res.selectionStart, 3);
  assert.equal(res.selectionEnd, 14);

  // Whitespace-only selection is a no-op
  const ws = transformFormatText('   ', 0, 3, 'italic');
  assert.equal(ws.changed, false);
  assert.equal(ws.text, '   ');
});

test('inline code does not confuse triple backtick fences with single backticks', () => {
  const fenced = '```\ncode\n```';
  const res = transformFormatText(fenced, 0, fenced.length, 'code');
  assert.equal(res.text, '` ```\ncode\n``` `'.replace(/ /g, ''));
});

test('multi-span selections do not corrupt inner delimiters when toggling', () => {
  const multiBold = '*foo* and *bar*';
  const resBold = transformFormatText(multiBold, 0, multiBold.length, 'bold');
  assert.equal(resBold.text, '**foo* and *bar**');

  const multiCode = '`a` + `b`';
  const resCode = transformFormatText(multiCode, 0, multiCode.length, 'code');
  assert.equal(resCode.text, '``a` + `b``');

  const multiFence = '```\na\n```\nmid\n```\nb\n```';
  const resFence = transformFormatText(multiFence, 0, multiFence.length, 'code-block');
  assert.equal(resFence.text, `\`\`\`\n${multiFence}\n\`\`\``);
});

// 2. Collapsed caret: word expand/unwrap, Unicode word support, empty-pair insert/unwrap
test('collapsed caret expands to word (mid-word & edges) and unwraps on repeat', () => {
  // Mid-word: hel|lo -> *hello*
  const mid = transformFormatText('say hello now', 7, 7, 'bold');
  assert.equal(mid.changed, true);
  assert.equal(mid.text, 'say *hello* now');
  assert.equal(mid.selectionStart, 8);
  assert.equal(mid.selectionEnd, 8);

  // Repeat press unwraps back to hello
  const undoMid = transformFormatText(mid.text, mid.selectionStart, mid.selectionEnd, 'bold');
  assert.equal(undoMid.changed, true);
  assert.equal(undoMid.text, 'say hello now');
  assert.equal(undoMid.selectionStart, 7);

  // Word start edge: |hello
  const leftEdge = transformFormatText('hello', 0, 0, 'italic');
  assert.equal(leftEdge.text, '_hello_');
  assert.equal(leftEdge.selectionStart, 1);

  // Word end edge: hello|
  const rightEdge = transformFormatText('hello', 5, 5, 'strikethrough');
  assert.equal(rightEdge.text, '~hello~');
  assert.equal(rightEdge.selectionStart, 6);

  // Unicode (Vietnamese) word
  const vi = transformFormatText('xin chào bạn', 6, 6, 'bold');
  assert.equal(vi.text, 'xin *chào* bạn');
});

test('collapsed caret on empty line inserts empty pair and deletes it on repeat', () => {
  const ins = transformFormatText('', 0, 0, 'bold');
  assert.equal(ins.changed, true);
  assert.equal(ins.text, '**');
  assert.equal(ins.selectionStart, 1);
  assert.equal(ins.selectionEnd, 1);

  const del = transformFormatText(ins.text, ins.selectionStart, ins.selectionEnd, 'bold');
  assert.equal(del.changed, true);
  assert.equal(del.text, '');
  assert.equal(del.selectionStart, 0);
  assert.equal(del.selectionEnd, 0);
});

// 3. Code block: multi-line wrap/unwrap & empty-line insert/unwrap
test('code block wraps multi-line selection, unwraps, and handles empty line', () => {
  const wrapped = transformFormatText('line 1\nline 2', 0, 13, 'code-block');
  assert.equal(wrapped.changed, true);
  assert.equal(wrapped.text, '```\nline 1\nline 2\n```');
  assert.equal(wrapped.selectionStart, 4);
  assert.equal(wrapped.selectionEnd, 17);

  // Unwrap via surrounding fences
  const unwrapped = transformFormatText(wrapped.text, wrapped.selectionStart, wrapped.selectionEnd, 'code-block');
  assert.equal(unwrapped.changed, true);
  assert.equal(unwrapped.text, 'line 1\nline 2');

  // Unwrap when fences are included in selection
  const unwrappedFull = transformFormatText(wrapped.text, 0, wrapped.text.length, 'code-block');
  assert.equal(unwrappedFull.text, 'line 1\nline 2');

  // Empty line insert & unwrap
  const emptyIns = transformFormatText('', 0, 0, 'code-block');
  assert.equal(emptyIns.text, '```\n\n```');
  assert.equal(emptyIns.selectionStart, 4);
  const emptyDel = transformFormatText(emptyIns.text, emptyIns.selectionStart, emptyIns.selectionEnd, 'code-block');
  assert.equal(emptyDel.text, '');
  assert.equal(emptyDel.selectionStart, 0);
});

// 4. Excerpt / Quote: single-line, multi-line with blank lines, empty-line toggle
test('excerpt prefixes/unprefixes multi-line blocks and toggles empty line', () => {
  const emptyIns = transformFormatText('', 0, 0, 'excerpt');
  assert.equal(emptyIns.text, '> ');
  assert.equal(emptyIns.selectionStart, 2);
  const emptyDel = transformFormatText(emptyIns.text, emptyIns.selectionStart, emptyIns.selectionEnd, 'excerpt');
  assert.equal(emptyDel.text, '');
  assert.equal(emptyDel.selectionStart, 0);

  // Multi-line with blank line in the middle
  const multi = transformFormatText('line 1\n\nline 2', 0, 14, 'excerpt');
  assert.equal(multi.text, '> line 1\n\n> line 2');
  const unquote = transformFormatText(multi.text, multi.selectionStart, multi.selectionEnd, 'excerpt');
  assert.equal(unquote.text, 'line 1\n\nline 2');

  // Collapsed caret on a non-empty line
  const singleLine = transformFormatText('alpha\nbeta', 8, 8, 'excerpt');
  assert.equal(singleLine.text, 'alpha\n> beta');
  assert.equal(singleLine.selectionStart, 10);
});

// 5. Bare-key auto-wrap guards (per-symbol, punctuation/whitespace, Dead/IME)
test('shouldAutoWrapSelection enforces per-symbol enablement and punctuation guard', () => {
  const all = new Set(DEFAULT_AUTO_WRAP_SYMBOLS);
  assert.equal(shouldAutoWrapSelection('hello', '*', all), true);
  assert.equal(shouldAutoWrapSelection('   ', '*', all), false);
  assert.equal(shouldAutoWrapSelection('', '`', all), false);

  // Single punctuation guard for *, _, ~ (prevents foo_-_bar / 2 *+* 3)
  assert.equal(shouldAutoWrapSelection('-', '_', all), false);
  assert.equal(shouldAutoWrapSelection('+', '*', all), false);
  assert.equal(shouldAutoWrapSelection('!', '~', all), false);
  // Single punctuation IS allowed for backtick inline code
  assert.equal(shouldAutoWrapSelection('-', '`', all), true);
  // Single word char IS allowed for *, _, ~
  assert.equal(shouldAutoWrapSelection('a', '*', all), true);

  // Respects disabled symbol subset (including empty set)
  const onlyTick = normalizeAutoWrapSymbols(['`']);
  assert.equal(shouldAutoWrapSelection('hello', '`', onlyTick), true);
  assert.equal(shouldAutoWrapSelection('hello', '*', onlyTick), false);
  const none = normalizeAutoWrapSymbols([]);
  assert.equal(shouldAutoWrapSelection('hello', '`', none), false);
});

test('handleAutoWrapKeyDown ignores Dead key, IME composing, and modifier combos', () => {
  const all = new Set(DEFAULT_AUTO_WRAP_SYMBOLS);
  const fakeRt = { win: { getSelection: () => null }, doc: { activeElement: null } };
  assert.equal(handleAutoWrapKeyDown(fakeRt, { key: '`', isComposing: true, keyCode: 192 }, all), false);
  assert.equal(handleAutoWrapKeyDown(fakeRt, { key: '*', isComposing: false, keyCode: 229 }, all), false);
  assert.equal(handleAutoWrapKeyDown(fakeRt, { key: 'Dead', isComposing: false, keyCode: 229 }, all), false);
  assert.equal(handleAutoWrapKeyDown(fakeRt, { key: '*', ctrlKey: true, isComposing: false, keyCode: 56 }, all), false);
});

// 6. Shortcut registry coexistence (Ctrl+B inside vs outside composer) and findConflict
test('shortcut registry resolves Ctrl+B to format-bold in composer and toggle-sidebar outside', () => {
  const store = createShortcutStore();
  const ctrlB = { code: 'KeyB', key: 'b', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false };
  assert.equal(store.resolveAction(ctrlB), 'toggle-sidebar');
  assert.equal(store.resolveAction(ctrlB, { inComposer: false }), 'toggle-sidebar');
  assert.equal(store.resolveAction(ctrlB, { inComposer: true, composerFormattingEnabled: true }), 'format-bold');
  assert.equal(store.resolveAction(ctrlB, { inComposer: true, composerFormattingEnabled: false }), 'toggle-sidebar');

  // Backquote & Period key fallback mapping
  assert.equal(
    eventToChord({ code: '', key: '`', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false }),
    'Ctrl+Backquote',
  );
  assert.equal(
    eventToChord({ code: '', key: '>', ctrlKey: true, altKey: false, shiftKey: true, metaKey: false }),
    'Ctrl+Shift+Period',
  );

  // format-bold coexists with toggle-sidebar's altDefaultChords (Ctrl+KeyB)
  assert.equal(store.findConflict('format-bold', 'Ctrl+KeyB'), null);
  // Still detects conflict with another composer action or a global primary chord
  assert.equal(store.findConflict('format-bold', 'Ctrl+KeyI')?.id, 'format-italic');
  assert.equal(store.findConflict('format-bold', 'Ctrl+KeyK')?.id, 'search');
});

// 7. Non-composer focus guard
test('findActiveFormattingTextbox accepts main/edit textboxes and rejects search inputs & dialogs', () => {
  const makeEl = ({ matchesTextbox = false, inMain = false, inDialog = false, visible = true }) => {
    const el = {
      closest(sel) {
        if (sel === '[role="textbox"][contenteditable="true"]') return matchesTextbox ? el : null;
        if (sel === '[role="main"]') return inMain ? {} : null;
        if (sel === '[role="dialog"]') return inDialog ? {} : null;
        return null;
      },
      getBoundingClientRect() {
        return visible ? { width: 200, height: 32 } : { width: 0, height: 0 };
      },
    };
    return el;
  };

  // Search <input>
  const searchInput = makeEl({ matchesTextbox: false, inMain: true });
  assert.equal(findActiveFormattingTextbox({ activeElement: searchInput }), null);

  // Textbox outside [role="main"]
  const outsideMain = makeEl({ matchesTextbox: true, inMain: false });
  assert.equal(findActiveFormattingTextbox({ activeElement: outsideMain }), null);

  // Textbox inside [role="dialog"]
  const insideDialog = makeEl({ matchesTextbox: true, inMain: true, inDialog: true });
  assert.equal(findActiveFormattingTextbox({ activeElement: insideDialog }), null);

  // Valid main composer or inline message-edit textbox inside [role="main"]
  const validComposer = makeEl({ matchesTextbox: true, inMain: true, inDialog: false, visible: true });
  assert.equal(findActiveFormattingTextbox({ activeElement: validComposer }), validComposer);
});

console.log(results.join('\n'));
if (results.some((r) => r.startsWith('FAIL'))) process.exit(1);
