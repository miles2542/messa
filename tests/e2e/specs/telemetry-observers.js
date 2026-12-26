// Verifies in real WebView2 that PerformanceResourceTiming stays capped at 50
// entries even after the page attempts to raise the buffer size (including -1).
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

// Attempt to raise the buffer far above the 50-entry cap.
performance.setResourceTimingBufferSize(5000);

let maxSeenAfterRaise = performance.getEntriesByType('resource').length;
for (let batch = 0; batch < 7; batch += 1) {
  await Promise.all(
    Array.from({ length: 10 }, (_, idx) =>
      fetch(`/__fixture/assets/avatar-alice.svg?rt=${batch * 10 + idx}`, { cache: 'no-store' }).then((r) => r.text()),
    ),
  );
  const count = performance.getEntriesByType('resource').length;
  if (count > maxSeenAfterRaise) maxSeenAfterRaise = count;
  await sleep(10);
}
await sleep(50);
const countAfterRaise = performance.getEntriesByType('resource').length;
assert(maxSeenAfterRaise <= 50, `expected resource timing peak <= 50 after raise, got ${maxSeenAfterRaise}`);
assert(countAfterRaise <= 50, `expected resource timing count <= 50 after raise, got ${countAfterRaise}`);

// Attempt WebIDL unsigned-long negative wrap (-1 -> 4294967295) and verify cap holds.
performance.setResourceTimingBufferSize(-1);
let maxSeenAfterNeg = performance.getEntriesByType('resource').length;
for (let batch = 0; batch < 6; batch += 1) {
  await Promise.all(
    Array.from({ length: 10 }, (_, idx) =>
      fetch(`/__fixture/assets/avatar-bob.svg?rt=${batch * 10 + idx}`, { cache: 'no-store' }).then((r) => r.text()),
    ),
  );
  const count = performance.getEntriesByType('resource').length;
  if (count > maxSeenAfterNeg) maxSeenAfterNeg = count;
  await sleep(10);
}
await sleep(50);
const countAfterNeg = performance.getEntriesByType('resource').length;
assert(maxSeenAfterNeg <= 50, `expected resource timing peak <= 50 after -1, got ${maxSeenAfterNeg}`);
assert(countAfterNeg <= 50, `expected resource timing count <= 50 after -1, got ${countAfterNeg}`);

return {
  ok: true,
  maxSeenAfterRaise,
  countAfterRaise,
  maxSeenAfterNeg,
  countAfterNeg,
};
