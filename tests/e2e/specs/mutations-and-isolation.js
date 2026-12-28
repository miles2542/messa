const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};
const t = window.__messaTest;
assert(t && typeof t.waitFor === 'function', 'window.__messaTest prelude missing');

const textbox = await t.waitFor(() =>
  document.querySelector('[role="main"] [role="textbox"][contenteditable="true"]'),
);
assert(textbox, 'composer textbox missing');
const countBefore = document.querySelectorAll('[role="log"] .fx-msg').length;

// Verify fnv1a helper produces stable 8-hex-char fingerprint.
const hash1 = t.fnv1a('messa-test');
const hash2 = t.fnv1a('messa-test');
assert(/^[0-9a-f]{8}$/.test(hash1) && hash1 === hash2, `invalid fnv1a hash: ${hash1}`);

// Verify isReadRow helper on a synthetic row element (fails closed on bold, passes on normal).
const syntheticRead = document.querySelector('[role="grid"] [role="row"] a[href*="/t/"]') ||
  document.querySelector('[role="grid"] [role="row"]');
const readCheck = await t.isReadRow(syntheticRead);
assert(readCheck && typeof readCheck.read === 'boolean' && typeof readCheck.reason === 'string',
  `invalid isReadRow result: ${JSON.stringify(readCheck)}`);
const boldProbe = document.createElement('div');
const boldSpan = document.createElement('span');
boldSpan.style.fontWeight = '700';
boldSpan.textContent = 'Bold unread sample';
boldProbe.appendChild(boldSpan);
document.body.appendChild(boldProbe);
let boldCheck;
try {
  boldCheck = await t.isReadRow(boldProbe);
} finally {
  boldProbe.remove();
}
assert(boldCheck.read === false && boldCheck.reason === 'bold-text',
  `expected bold row to fail closed as unread, got ${JSON.stringify(boldCheck)}`);

const tbRect = textbox.getBoundingClientRect();
const markerText = `E2E synthetic msg ${Date.now()}`;
await t.click(Math.round(tbRect.left + 20), Math.round(tbRect.top + tbRect.height / 2));
await t.type(markerText);
await t.key('Enter');

const sent = await t.waitFor(() => {
  const s = window.__fixture?.state?.lastSentMessage;
  return s && s.text === markerText ? s : null;
});
const sentEl = document.querySelector(`[role="log"] [data-message-id="${sent.id}"]`);
assert(sentEl, 'sent message element not found in [role="log"]');
assert(document.querySelectorAll('[role="log"] .fx-msg').length === countBefore + 1, 'message count did not increase by 1');

// Delete the synthetic message and confirm removal.
const delBtn = sentEl.querySelector(`[data-fx-delete="${sent.id}"]`);
assert(delBtn, 'delete button missing on sent message');
const delRect = delBtn.getBoundingClientRect();
await t.click(Math.round(delRect.left + delRect.width / 2), Math.round(delRect.top + delRect.height / 2));
await t.waitFor(() => !document.querySelector(`[role="log"] [data-message-id="${sent.id}"]`));

assert(document.querySelectorAll('[role="log"] .fx-msg').length === countBefore, 'message count did not return to baseline');

// Trigger a synthetic notification (runner verifies [notify-captured] in Rust stderr log).
const notifTitle = 'E2E Synthetic Ping';
const notif = window.__fixture.triggerNotification({
  title: notifTitle,
  body: 'No OS toast should appear',
  tag: `e2e-notif-${Date.now()}`,
});
await t.sleep(300);

// Check CSP violations stayed empty.
const cspViolations = window.__fixture?.state?.cspViolations || [];
assert(cspViolations.length === 0, `unexpected CSP violations: ${JSON.stringify(cspViolations)}`);

// Verify inherited user-select behavior without universal body * rules.
const listRow = document.querySelector('[role="grid"] [role="row"]');
assert(listRow, 'chat list row missing');
const listRowLabel = listRow.querySelector('[dir="auto"]') || listRow;
const msgTextEl = document.querySelector('[role="log"] [dir="auto"]');
assert(msgTextEl, 'message bubble [dir="auto"] missing');
const userSelect = {
  body: getComputedStyle(document.body).userSelect,
  listRow: getComputedStyle(listRowLabel).userSelect,
  message: getComputedStyle(msgTextEl).userSelect,
  composer: getComputedStyle(textbox).userSelect,
};
assert(userSelect.body === 'none', `expected body user-select: none, got ${userSelect.body}`);
assert(userSelect.listRow === 'none', `expected chat list row user-select: none, got ${userSelect.listRow}`);
assert(userSelect.message === 'text', `expected message bubble user-select: text, got ${userSelect.message}`);
assert(userSelect.composer === 'text', `expected composer user-select: text, got ${userSelect.composer}`);

// Check CDP Performance.getMetrics via __messaTest helper.
const metrics = await t.perfMetrics('mutations-and-isolation');
assert(metrics && typeof metrics.Nodes === 'number' && metrics.Nodes > 0, `invalid CDP perf metrics: ${JSON.stringify(metrics)}`);

// Check CDP Profiler start/stop captures valid samples including messa-inject.js frames.
const profStart = await t.cpuProfileStart(200);
assert(profStart && profStart.started === true, `invalid cpuProfileStart result: ${JSON.stringify(profStart)}`);
const applySettings = window.__fmessApplySettings;
assert(typeof applySettings === 'function', '__fmessApplySettings missing');
const savedSettings = window.__fmessSettings || {};
const burstEnd = performance.now() + 150;
let burstIters = 0;
while (performance.now() < burstEnd) {
  applySettings(savedSettings);
  burstIters += 1;
}
const profile = await t.cpuProfileStop();
assert(
  profile &&
    Array.isArray(profile.nodes) &&
    Array.isArray(profile.samples) &&
    Array.isArray(profile.timeDeltas) &&
    profile.samples.length > 0 &&
    profile.samples.length === profile.timeDeltas.length,
  `invalid CPU profile: nodes=${profile?.nodes?.length}, samples=${profile?.samples?.length}, deltas=${profile?.timeDeltas?.length}`,
);
const messaNodes = profile.nodes.filter((n) => n?.callFrame?.url === 'messa-inject.js');
assert(
  messaNodes.length > 0,
  `expected messa-inject.js frames in CPU profile (burstIters=${burstIters}, nodes=${profile.nodes.length}, samples=${profile.samples.length})`,
);

return {
  sentId: sent.id,
  countBefore,
  countAfterDelete: document.querySelectorAll('[role="log"] .fx-msg').length,
  deletedCount: window.__fixture.state.deletedCount,
  notificationTitle: notifTitle,
  notificationTag: notif.tag,
  cspViolationCount: cspViolations.length,
  userSelect,
  perfNodes: metrics.Nodes,
  perfJsHeapBytes: metrics.JSHeapUsedSize ?? null,
  cpuProfileSamples: profile.samples.length,
  cpuProfileNodes: profile.nodes.length,
  cpuProfileMessaNodes: messaNodes.length,
  preludeHash: hash1,
  readCheck,
};
