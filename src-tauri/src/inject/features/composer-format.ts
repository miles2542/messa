// Rich Markdown formatting shortcuts and bare-key symbol auto-wrapping for
// Messenger's Lexical composer and inline message-edit textboxes.
import { isVisible } from '../dom/queries.ts';
import type { Runtime } from '../runtime.ts';

export type ComposerFormatKind = 'bold' | 'italic' | 'strikethrough' | 'code' | 'code-block' | 'excerpt';

export type AutoWrapSymbol = '`' | '*' | '_' | '~';

export const DEFAULT_AUTO_WRAP_SYMBOLS: readonly AutoWrapSymbol[] = ['`', '*', '_', '~'];

export interface FormatTransformResult {
  text: string;
  selectionStart: number;
  selectionEnd: number;
  changed: boolean;
}

const INLINE_MARKER: Partial<Record<ComposerFormatKind, string>> = {
  bold: '*',
  italic: '_',
  strikethrough: '~',
  code: '`',
};

const SYMBOL_TO_FORMAT: Readonly<Record<AutoWrapSymbol, ComposerFormatKind>> = {
  '`': 'code',
  '*': 'bold',
  _: 'italic',
  '~': 'strikethrough',
};

const WORD_CHAR_RE = /[\p{L}\p{N}]/u;

export function normalizeAutoWrapSymbols(raw?: readonly string[] | null): Set<AutoWrapSymbol> {
  if (!Array.isArray(raw)) return new Set(DEFAULT_AUTO_WRAP_SYMBOLS);
  const allowed = new Set<string>(DEFAULT_AUTO_WRAP_SYMBOLS);
  const out = new Set<AutoWrapSymbol>();
  for (const item of raw) {
    if (typeof item === 'string' && allowed.has(item)) {
      out.add(item as AutoWrapSymbol);
    }
  }
  return out;
}

function isPartOfTripleBacktick(text: string, index: number): boolean {
  if (index < 0 || index >= text.length || text[index] !== '`') return false;
  let runStart = index;
  while (runStart > 0 && text[runStart - 1] === '`') runStart -= 1;
  let runEnd = index + 1;
  while (runEnd < text.length && text[runEnd] === '`') runEnd += 1;
  return runEnd - runStart >= 3;
}

function isInlineMarkerAt(text: string, index: number, marker: string): boolean {
  if (index < 0 || index >= text.length || text[index] !== marker) return false;
  if (marker === '`' && isPartOfTripleBacktick(text, index)) return false;
  return true;
}

function splitOuterWhitespace(str: string): { lead: string; inner: string; trail: string } {
  const match = str.match(/^([ \t\r\n]*)([\s\S]*?)([ \t\r\n]*)$/);
  if (!match) return { lead: '', inner: str, trail: '' };
  return { lead: match[1] ?? '', inner: match[2] ?? '', trail: match[3] ?? '' };
}

function transformInline(
  fullText: string,
  start: number,
  end: number,
  marker: string,
): FormatTransformResult {
  if (start < end) {
    const selected = fullText.slice(start, end);
    const { lead, inner, trail } = splitOuterWhitespace(selected);
    if (!inner) {
      return { text: fullText, selectionStart: start, selectionEnd: end, changed: false };
    }
    const tStart = start + lead.length;
    const tEnd = end - trail.length;

    // Unwrap (a): trimmed selection itself is a single span wrapped by the exact marker.
    const innerContent = inner.slice(1, -1);
    const innerWrapped =
      inner.length >= 2 &&
      inner.startsWith(marker) &&
      inner.endsWith(marker) &&
      !innerContent.includes(marker) &&
      (marker !== '`' || (!inner.startsWith('``') && !inner.endsWith('``')));
    if (innerWrapped) {
      const unwrapped = innerContent;
      const nextText = fullText.slice(0, tStart) + unwrapped + fullText.slice(tEnd);
      return {
        text: nextText,
        selectionStart: tStart,
        selectionEnd: tStart + unwrapped.length,
        changed: true,
      };
    }

    // Unwrap (b): characters immediately surrounding the trimmed selection match the marker.
    if (isInlineMarkerAt(fullText, tStart - 1, marker) && isInlineMarkerAt(fullText, tEnd, marker)) {
      const nextText = fullText.slice(0, tStart - 1) + inner + fullText.slice(tEnd + 1);
      return {
        text: nextText,
        selectionStart: tStart - 1,
        selectionEnd: tStart - 1 + inner.length,
        changed: true,
      };
    }

    // Wrap trimmed selection, keeping outer whitespace outside the delimiters.
    const nextText = fullText.slice(0, tStart) + marker + inner + marker + fullText.slice(tEnd);
    return {
      text: nextText,
      selectionStart: tStart + 1,
      selectionEnd: tStart + 1 + inner.length,
      changed: true,
    };
  }

  // Collapsed caret (start === end)
  // 1. Empty delimiter pair (*|*): delete the empty pair.
  if (isInlineMarkerAt(fullText, start - 1, marker) && isInlineMarkerAt(fullText, start, marker)) {
    const nextText = fullText.slice(0, start - 1) + fullText.slice(start + 1);
    return {
      text: nextText,
      selectionStart: start - 1,
      selectionEnd: start - 1,
      changed: true,
    };
  }

  // 2. Caret inside or immediately touching a word: expand to the word and wrap/unwrap.
  const leftIsWord = start > 0 && WORD_CHAR_RE.test(fullText[start - 1]!);
  const rightIsWord = start < fullText.length && WORD_CHAR_RE.test(fullText[start]!);
  if (leftIsWord || rightIsWord) {
    let wStart = start;
    while (wStart > 0 && WORD_CHAR_RE.test(fullText[wStart - 1]!)) wStart -= 1;
    let wEnd = start;
    while (wEnd < fullText.length && WORD_CHAR_RE.test(fullText[wEnd]!)) wEnd += 1;

    if (isInlineMarkerAt(fullText, wStart - 1, marker) && isInlineMarkerAt(fullText, wEnd, marker)) {
      const word = fullText.slice(wStart, wEnd);
      const nextText = fullText.slice(0, wStart - 1) + word + fullText.slice(wEnd + 1);
      return {
        text: nextText,
        selectionStart: Math.max(wStart - 1, start - 1),
        selectionEnd: Math.max(wStart - 1, start - 1),
        changed: true,
      };
    }

    const word = fullText.slice(wStart, wEnd);
    const nextText = fullText.slice(0, wStart) + marker + word + marker + fullText.slice(wEnd);
    return {
      text: nextText,
      selectionStart: start + 1,
      selectionEnd: start + 1,
      changed: true,
    };
  }

  // 3. Empty line or surrounded by whitespace: insert empty pair with caret centered.
  const nextText = fullText.slice(0, start) + marker + marker + fullText.slice(start);
  return {
    text: nextText,
    selectionStart: start + 1,
    selectionEnd: start + 1,
    changed: true,
  };
}

function transformCodeBlock(fullText: string, start: number, end: number): FormatTransformResult {
  if (start < end) {
    const selected = fullText.slice(start, end);
    const { lead, inner, trail } = splitOuterWhitespace(selected);
    if (!inner) {
      return { text: fullText, selectionStart: start, selectionEnd: end, changed: false };
    }
    const tStart = start + lead.length;
    const tEnd = end - trail.length;

    // Unwrap (a): selection is a single ```\n...\n``` or ```...``` block.
    if (
      inner.startsWith('```\n') &&
      inner.endsWith('\n```') &&
      inner.length >= 8 &&
      !inner.slice(4, -4).includes('```')
    ) {
      const unwrapped = inner.slice(4, -4);
      const nextText = fullText.slice(0, tStart) + unwrapped + fullText.slice(tEnd);
      return {
        text: nextText,
        selectionStart: tStart,
        selectionEnd: tStart + unwrapped.length,
        changed: true,
      };
    }
    if (
      inner.startsWith('```') &&
      inner.endsWith('```') &&
      inner.length >= 6 &&
      !inner.slice(3, -3).includes('```')
    ) {
      const unwrapped = inner.slice(3, -3);
      const nextText = fullText.slice(0, tStart) + unwrapped + fullText.slice(tEnd);
      return {
        text: nextText,
        selectionStart: tStart,
        selectionEnd: tStart + unwrapped.length,
        changed: true,
      };
    }

    // Unwrap (b): selection is surrounded by ```\n ... \n``` or ``` ... ```
    if (
      tStart >= 4 &&
      fullText.slice(tStart - 4, tStart) === '```\n' &&
      fullText.slice(tEnd, tEnd + 4) === '\n```'
    ) {
      const nextText = fullText.slice(0, tStart - 4) + inner + fullText.slice(tEnd + 4);
      return {
        text: nextText,
        selectionStart: tStart - 4,
        selectionEnd: tStart - 4 + inner.length,
        changed: true,
      };
    }
    if (
      tStart >= 3 &&
      fullText.slice(tStart - 3, tStart) === '```' &&
      fullText.slice(tEnd, tEnd + 3) === '```'
    ) {
      const nextText = fullText.slice(0, tStart - 3) + inner + fullText.slice(tEnd + 3);
      return {
        text: nextText,
        selectionStart: tStart - 3,
        selectionEnd: tStart - 3 + inner.length,
        changed: true,
      };
    }

    // Wrap in canonical multi-line code block fences.
    const nextText = `${fullText.slice(0, tStart)}\`\`\`\n${inner}\n\`\`\`${fullText.slice(tEnd)}`;
    return {
      text: nextText,
      selectionStart: tStart + 4,
      selectionEnd: tStart + 4 + inner.length,
      changed: true,
    };
  }

  // Collapsed caret: unwrap empty fence ```\n|\n``` or insert empty fence with caret on middle line.
  if (
    start >= 4 &&
    fullText.slice(start - 4, start) === '```\n' &&
    fullText.slice(start, start + 4) === '\n```'
  ) {
    const nextText = fullText.slice(0, start - 4) + fullText.slice(start + 4);
    return {
      text: nextText,
      selectionStart: start - 4,
      selectionEnd: start - 4,
      changed: true,
    };
  }

  const nextText = `${fullText.slice(0, start)}\`\`\`\n\n\`\`\`${fullText.slice(start)}`;
  return {
    text: nextText,
    selectionStart: start + 4,
    selectionEnd: start + 4,
    changed: true,
  };
}

function transformExcerpt(fullText: string, start: number, end: number): FormatTransformResult {
  const lineStart = fullText.lastIndexOf('\n', start - 1) + 1;
  const endProbe = end > start && fullText[end - 1] === '\n' ? end - 1 : end;
  const nextNewline = fullText.indexOf('\n', endProbe);
  const lineEnd = nextNewline === -1 ? fullText.length : nextNewline;

  const block = fullText.slice(lineStart, lineEnd);
  const lines = block.split('\n');

  // Single empty line: insert `> ` with caret after space.
  if (lines.length === 1 && lines[0] === '') {
    const nextText = `${fullText.slice(0, lineStart)}> ${fullText.slice(lineEnd)}`;
    return {
      text: nextText,
      selectionStart: lineStart + 2,
      selectionEnd: lineStart + 2,
      changed: true,
    };
  }

  // Single line containing only `> `: strip it cleanly on repeat press.
  if (lines.length === 1 && lines[0] === '> ') {
    const nextText = fullText.slice(0, lineStart) + fullText.slice(lineEnd);
    return {
      text: nextText,
      selectionStart: lineStart,
      selectionEnd: lineStart,
      changed: true,
    };
  }

  const nonEmpty = lines.filter((line) => line.trim().length > 0);
  const allQuoted = nonEmpty.length > 0 && nonEmpty.every((line) => line.startsWith('> '));

  let firstDelta = 0;
  let totalDelta = 0;
  let caretDelta = 0;
  let cursorOffset = lineStart;

  const transformedLines = lines.map((line, idx) => {
    const lineEndOffset = cursorOffset + line.length;
    const caretOnThisLine = start === end && start >= cursorOffset && start <= lineEndOffset;
    let nextLine = line;
    let delta = 0;

    if (allQuoted) {
      if (line.startsWith('> ')) {
        nextLine = line.slice(2);
        delta = -2;
      }
    } else if (line.trim().length > 0 && !line.startsWith('> ')) {
      nextLine = `> ${line}`;
      delta = 2;
    }

    if (idx === 0) firstDelta = delta;
    totalDelta += delta;
    if (caretOnThisLine) {
      if (delta < 0 && start - cursorOffset < 2) {
        caretDelta = -(start - cursorOffset);
      } else {
        caretDelta = delta;
      }
    }
    cursorOffset = lineEndOffset + 1;
    return nextLine;
  });

  const nextBlock = transformedLines.join('\n');
  if (nextBlock === block) {
    return { text: fullText, selectionStart: start, selectionEnd: end, changed: false };
  }

  const nextText = fullText.slice(0, lineStart) + nextBlock + fullText.slice(lineEnd);
  if (start === end) {
    const nextCaret = Math.max(lineStart, start + caretDelta);
    return { text: nextText, selectionStart: nextCaret, selectionEnd: nextCaret, changed: true };
  }

  const nextSelStart = Math.max(lineStart, start + firstDelta);
  const nextSelEnd = Math.max(nextSelStart, end + totalDelta);
  return {
    text: nextText,
    selectionStart: nextSelStart,
    selectionEnd: nextSelEnd,
    changed: true,
  };
}

export function transformFormatText(
  fullText: string,
  selStart: number,
  selEnd: number,
  kind: ComposerFormatKind,
): FormatTransformResult {
  const len = fullText.length;
  const start = Math.max(0, Math.min(len, Math.min(selStart, selEnd)));
  const end = Math.max(0, Math.min(len, Math.max(selStart, selEnd)));

  const inlineMarker = INLINE_MARKER[kind];
  if (inlineMarker) {
    return transformInline(fullText, start, end, inlineMarker);
  }
  if (kind === 'code-block') {
    return transformCodeBlock(fullText, start, end);
  }
  return transformExcerpt(fullText, start, end);
}

export function shouldAutoWrapSelection(
  selectedText: string,
  symbol: AutoWrapSymbol,
  enabledSymbols: ReadonlySet<AutoWrapSymbol>,
): boolean {
  if (!enabledSymbols.has(symbol) || selectedText.length === 0) return false;
  const trimmed = selectedText.trim();
  if (trimmed.length === 0) return false;
  if (symbol !== '`') {
    const chars = [...trimmed];
    if (chars.length === 1 && !WORD_CHAR_RE.test(chars[0]!)) return false;
  }
  return true;
}

export function findActiveFormattingTextbox(doc: Document): HTMLElement | null {
  const active = doc.activeElement;
  const box = active?.closest?.('[role="textbox"][contenteditable="true"]') as HTMLElement | null;
  if (!box || !isVisible(box)) return null;
  if (!box.closest?.('[role="main"]')) return null;
  if (box.closest?.('[role="dialog"]')) return null;
  return box;
}

interface TextSegment {
  kind: 'text' | 'newline' | 'empty-block';
  node: Node;
  offsetInParent?: number;
  start: number;
  end: number;
  text: string;
}

const BLOCK_TAGS = new Set(['P', 'DIV', 'LI', 'BLOCKQUOTE', 'PRE']);

function isSentinelBr(br: Node): boolean {
  const parent = br.parentNode;
  if (!parent || parent.nodeType !== 1) return false;
  const parentTag = (parent as Element).tagName;
  if (!BLOCK_TAGS.has(parentTag)) return false;
  // A lone <br> inside an empty block element is a browser/Lexical placeholder;
  // the block boundary itself already represents the newline.
  const meaningfulChildren = [...parent.childNodes].filter(
    (c) => c.nodeType !== 3 || (c.nodeValue ?? '').replace(/\u200B/g, '').length > 0,
  );
  return meaningfulChildren.length === 1 && meaningfulChildren[0] === br;
}

function collectEditableSegments(root: HTMLElement): { text: string; segments: TextSegment[] } {
  const segments: TextSegment[] = [];
  let text = '';
  let seenBlock = false;

  const walk = (node: Node): void => {
    if (node.nodeType === 3) {
      const value = (node.nodeValue ?? '').replace(/\u200B/g, '');
      if (value.length > 0) {
        const start = text.length;
        text += value;
        segments.push({ kind: 'text', node, start, end: text.length, text: value });
      }
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    const tag = el.tagName;
    if (tag === 'BR') {
      if (isSentinelBr(el)) {
        const parent = el.parentNode;
        if (parent) {
          segments.push({ kind: 'empty-block', node: parent, offsetInParent: 0, start: text.length, end: text.length, text: '' });
        }
      } else {
        const parent = el.parentNode;
        const idx = parent ? [...parent.childNodes].indexOf(el) : 0;
        const start = text.length;
        text += '\n';
        segments.push({ kind: 'newline', node: parent ?? el, offsetInParent: idx, start, end: text.length, text: '\n' });
      }
      return;
    }
    const isBlock = el !== root && BLOCK_TAGS.has(tag);
    if (isBlock && (seenBlock || text.length > 0)) {
      const parent = el.parentNode;
      const idx = parent ? [...parent.childNodes].indexOf(el) : 0;
      const start = text.length;
      text += '\n';
      segments.push({ kind: 'newline', node: parent ?? el, offsetInParent: idx, start, end: text.length, text: '\n' });
    }
    if (isBlock) seenBlock = true;
    for (const child of el.childNodes) walk(child);
  };

  walk(root);
  return { text, segments };
}

function domPointToLinearOffset(
  root: HTMLElement,
  segments: readonly TextSegment[],
  container: Node,
  offset: number,
  totalLen: number,
): number {
  if (container.nodeType === 3) {
    const seg = segments.find((s) => s.kind === 'text' && s.node === container);
    if (seg) {
      const raw = (container.nodeValue ?? '').slice(0, offset).replace(/\u200B/g, '');
      return seg.start + Math.min(raw.length, seg.text.length);
    }
  }
  const range = root.ownerDocument.createRange();
  try {
    range.setStart(root, 0);
    range.setEnd(container, offset);
  } catch {
    return totalLen;
  }
  for (const seg of segments) {
    if (seg.kind === 'text') {
      const pos = range.comparePoint(seg.node, 0);
      if (pos > 0) return seg.start;
    } else if (seg.offsetInParent !== undefined) {
      const pos = range.comparePoint(seg.node, seg.offsetInParent);
      if (pos > 0) return seg.start;
    }
  }
  return totalLen;
}

function linearOffsetToDomPoint(
  root: HTMLElement,
  segments: readonly TextSegment[],
  linear: number,
): { node: Node; offset: number } {
  const clamped = Math.max(0, linear);
  for (const seg of segments) {
    if (seg.kind === 'empty-block' && clamped === seg.start) {
      return { node: seg.node, offset: 0 };
    }
    if (seg.kind === 'text' && clamped >= seg.start && clamped <= seg.end) {
      const raw = seg.node.nodeValue ?? '';
      let target = clamped - seg.start;
      let domOffset = 0;
      while (domOffset < raw.length && target > 0) {
        if (raw[domOffset] !== '\u200B') target -= 1;
        domOffset += 1;
      }
      return { node: seg.node, offset: domOffset };
    }
    if (seg.kind === 'newline' && clamped === seg.start && seg.offsetInParent !== undefined) {
      return { node: seg.node, offset: seg.offsetInParent };
    }
  }
  const lastText = [...segments].reverse().find((s) => s.kind === 'text');
  if (lastText) {
    return { node: lastText.node, offset: (lastText.node.nodeValue ?? '').length };
  }
  return { node: root, offset: root.childNodes.length };
}

function setDomSelectionOffsets(
  win: Window,
  root: HTMLElement,
  segments: readonly TextSegment[],
  start: number,
  end: number,
): boolean {
  const sel = win.getSelection();
  if (!sel) return false;
  const p1 = linearOffsetToDomPoint(root, segments, start);
  const p2 = linearOffsetToDomPoint(root, segments, end);
  const range = root.ownerDocument.createRange();
  try {
    range.setStart(p1.node, p1.offset);
    range.setEnd(p2.node, p2.offset);
    sel.removeAllRanges();
    sel.addRange(range);
    return true;
  } catch {
    return false;
  }
}

function replaceTextInEditable(
  rt: Runtime,
  box: HTMLElement,
  beforeText: string,
  afterText: string,
  segments: readonly TextSegment[],
): boolean {
  const { win, doc } = rt;
  // Select only the minimal differing span so Lexical applies one minimal undoable edit.
  let prefix = 0;
  const minLen = Math.min(beforeText.length, afterText.length);
  while (prefix < minLen && beforeText[prefix] === afterText[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    beforeText[beforeText.length - 1 - suffix] === afterText[afterText.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const replaceStart = prefix;
  const replaceEnd = beforeText.length - suffix;
  const insertion = afterText.slice(prefix, afterText.length - suffix);

  const currentSel = win.getSelection();
  const prevRange = currentSel && currentSel.rangeCount > 0 ? currentSel.getRangeAt(0) : null;
  const prevStart = prevRange
    ? domPointToLinearOffset(box, segments, prevRange.startContainer, prevRange.startOffset, beforeText.length)
    : -1;
  const prevEnd = prevRange
    ? domPointToLinearOffset(box, segments, prevRange.endContainer, prevRange.endOffset, beforeText.length)
    : -1;

  if (prevStart !== replaceStart || prevEnd !== replaceEnd) {
    if (!setDomSelectionOffsets(win, box, segments, replaceStart, replaceEnd)) return false;
    // Notify Lexical synchronously so its internal selection matches the DOM range
    // before dispatching paste/delete (e.g. collapsed-caret word expansion or unwrap).
    try {
      doc.dispatchEvent(new Event('selectionchange'));
    } catch {}
  }

  if (insertion.length === 0) {
    if (typeof doc.execCommand === 'function') {
      doc.execCommand('delete', false);
    }
    return true;
  }

  // Primary path (verified in live Messenger Lexical): synthetic ClipboardEvent('paste')
  // preserves multi-line breaks, syncs Lexical state, and supports single-step Ctrl+Z Undo.
  // Lexical handles paste asynchronously after calling preventDefault(), so check
  // `ev.defaultPrevented` to avoid double-inserting via execCommand.
  let handledByPaste = false;
  if (typeof DataTransfer === 'function' && typeof ClipboardEvent === 'function') {
    try {
      const dt = new DataTransfer();
      dt.setData('text/plain', insertion);
      const ev = new ClipboardEvent('paste', {
        clipboardData: dt,
        bubbles: true,
        cancelable: true,
      });
      box.dispatchEvent(ev);
      handledByPaste = ev.defaultPrevented || collectEditableSegments(box).text === afterText;
    } catch {
      handledByPaste = false;
    }
  }

  // Fallback for plain contenteditable textboxes without a Lexical paste handler.
  if (!handledByPaste && typeof doc.execCommand === 'function') {
    const fresh = collectEditableSegments(box);
    setDomSelectionOffsets(win, box, fresh.segments, replaceStart, replaceEnd);
    doc.execCommand('insertText', false, insertion);
  }
  return true;
}

export function applyComposerFormat(rt: Runtime, kind: ComposerFormatKind): boolean {
  const { win, doc } = rt;
  const box = findActiveFormattingTextbox(doc);
  if (!box) return false;

  const sel = win.getSelection();
  if (!sel || sel.rangeCount === 0) return false;
  const range = sel.getRangeAt(0);
  if (!box.contains(range.startContainer) || !box.contains(range.endContainer)) return false;

  const { text, segments } = collectEditableSegments(box);
  const selStart = domPointToLinearOffset(box, segments, range.startContainer, range.startOffset, text.length);
  const selEnd = domPointToLinearOffset(box, segments, range.endContainer, range.endOffset, text.length);

  const result = transformFormatText(text, selStart, selEnd, kind);
  if (!result.changed) return false;

  if (!replaceTextInEditable(rt, box, text, result.text, segments)) return false;

  const restoreSelection = (): boolean => {
    if (!box.isConnected) return true;
    const updated = collectEditableSegments(box);
    if (updated.text !== result.text) return false;
    setDomSelectionOffsets(win, box, updated.segments, result.selectionStart, result.selectionEnd);
    try {
      doc.dispatchEvent(new Event('selectionchange'));
    } catch {}
    return true;
  };

  if (!restoreSelection()) {
    const retry = () => {
      if (!restoreSelection() && typeof rt.requestAnimationFrame === 'function') {
        rt.requestAnimationFrame(() => {
          restoreSelection();
        });
      }
    };
    if (typeof queueMicrotask === 'function') queueMicrotask(retry);
    else rt.setTimeout(retry, 0);
  }
  return true;
}

export function handleAutoWrapKeyDown(
  rt: Runtime,
  event: KeyboardEvent,
  enabledSymbols: ReadonlySet<AutoWrapSymbol>,
): boolean {
  if (event.isComposing || event.keyCode === 229 || event.key === 'Dead') return false;
  if (event.ctrlKey || event.altKey || event.metaKey) return false;
  const key = event.key;
  if (key !== '`' && key !== '*' && key !== '_' && key !== '~') return false;
  const symbol = key as AutoWrapSymbol;
  if (!enabledSymbols.has(symbol)) return false;

  const { win, doc } = rt;
  const box = findActiveFormattingTextbox(doc);
  if (!box) return false;

  const sel = win.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return false;
  const range = sel.getRangeAt(0);
  if (!box.contains(range.startContainer) || !box.contains(range.endContainer)) return false;

  const { text, segments } = collectEditableSegments(box);
  const selStart = domPointToLinearOffset(box, segments, range.startContainer, range.startOffset, text.length);
  const selEnd = domPointToLinearOffset(box, segments, range.endContainer, range.endOffset, text.length);
  const selectedText = text.slice(Math.min(selStart, selEnd), Math.max(selStart, selEnd));

  if (!shouldAutoWrapSelection(selectedText, symbol, enabledSymbols)) return false;
  return applyComposerFormat(rt, SYMBOL_TO_FORMAT[symbol]);
}
