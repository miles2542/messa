// Tests editTypingFrame fast-path in src-tauri/src/inject/features/privacy.ts:
// non-typing Lightspeed WebSocket frames must bypass JSON parse/stringify, while
// typing indicator frames are rewritten to is_typing: 0.
// `node tests/privacy-typing.mjs`
import { createInitialPictureCache, editTypingFrame } from '../src-tauri/src/inject/features/privacy.ts';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function makeDataPart(jsonText) {
  const payload = encoder.encode(jsonText);
  const length = payload.length + 2;
  const out = new Uint8Array(8 + payload.length);
  out[0] = 0x0d; // PART_DATA
  out[1] = 0x00;
  out[2] = 0x00;
  out[3] = length & 0xff;
  out[4] = (length >> 8) & 0xff;
  out[5] = length >> 16;
  out[6] = 0x01;
  out[7] = 0x02;
  out.set(payload, 8);
  return out;
}

function makeClosePart() {
  return new Uint8Array([0x0e, 0x00, 0x00]);
}

function concatParts(...parts) {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function readFirstDataJson(frame) {
  const len = frame[3] | (frame[4] << 8) | (frame[5] << 16);
  return decoder.decode(frame.subarray(8, 6 + len));
}

const results = [];
const check = (name, ok, detail) =>
  results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(detail)}`}`);

const origParse = JSON.parse;
const origStringify = JSON.stringify;
let parseCalls = 0;
let stringifyCalls = 0;
JSON.parse = (...args) => {
  parseCalls += 1;
  return origParse(...args);
};
JSON.stringify = (...args) => {
  stringifyCalls += 1;
  return origStringify(...args);
};

try {
  // 1. Non-typing JSON frame skips JSON.parse / JSON.stringify completely.
  parseCalls = 0;
  stringifyCalls = 0;
  const normalFrame = makeDataPart(JSON.stringify({ type: 4, payload: { label: '46', payload: '{"text":"hi"}' } }));
  parseCalls = 0;
  stringifyCalls = 0;
  const normalRes = editTypingFrame(normalFrame);
  check(
    'non-typing frame returns null without JSON roundtrip',
    normalRes === null && parseCalls === 0 && stringifyCalls === 0,
    { normalRes, parseCalls, stringifyCalls },
  );

  // 2. Typing frame with is_typing: 1 is rewritten to is_typing: 0.
  const typingJson = origStringify({
    type: 4,
    payload: origStringify({
      label: '3',
      payload: origStringify({ thread_key: 123, is_typing: 1 }),
    }),
  });
  const typingFrame = makeDataPart(typingJson);
  const edited = editTypingFrame(typingFrame);
  const editedJson = edited ? readFirstDataJson(edited) : null;
  const editedInner = editedJson ? origParse(origParse(origParse(editedJson).payload).payload) : null;
  check('typing frame strips is_typing to 0', edited !== null && editedInner?.is_typing === 0, editedJson);

  // 3. Multi-part frame with close + non-typing + typing preserves non-typing and edits typing only.
  parseCalls = 0;
  const nonTypingPart = makeDataPart(origStringify({ type: 3, payload: '{"ping":1}' }));
  const closePart = makeClosePart();
  const multi = concatParts(closePart, nonTypingPart, typingFrame);
  const multiEdited = editTypingFrame(multi);
  const editedTail = multiEdited
    ? decoder.decode(multiEdited.subarray(closePart.length + nonTypingPart.length + 8))
    : '';
  const tailInner = editedTail ? origParse(origParse(origParse(editedTail).payload).payload) : null;
  check(
    'multi-part frame only parses typing part and rewrites it',
    multiEdited !== null && parseCalls === 3 && tailInner?.is_typing === 0,
    { parseCalls, editedTail },
  );

  // 4. Typing frame already idle (is_typing: 0) returns null.
  const idleJson = origStringify({
    type: 4,
    payload: origStringify({
      label: '3',
      payload: origStringify({ thread_key: 123, is_typing: 0 }),
    }),
  });
  check('already-idle typing frame returns null', editTypingFrame(makeDataPart(idleJson)) === null);

  // 5. Truncated frame returns null safely.
  check('truncated frame returns null', editTypingFrame(new Uint8Array([0x0d, 0x00])) === null);

  // 6. Initial picture SVG cache caps at 200 entries with FIFO eviction across Unicode/CJK initials.
  const cache = createInitialPictureCache();
  let lastUrl = '';
  for (let i = 0; i < 250; i += 1) {
    lastUrl = cache.get(String.fromCodePoint(0x4e00 + i));
  }
  check(
    'initialPictures cache caps at 200 entries across diverse Unicode/CJK names',
    cache.size === 200 && lastUrl.startsWith('data:image/svg+xml,'),
    { size: cache.size, prefix: lastUrl.slice(0, 24) },
  );
} finally {
  JSON.parse = origParse;
  JSON.stringify = origStringify;
}

console.log(results.join('\n'));
if (results.some((line) => line.startsWith('FAIL'))) process.exit(1);
