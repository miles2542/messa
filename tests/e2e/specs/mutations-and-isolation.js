const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};
const sendInput = async (steps) => {
  const prev = window.__fmessInputDone || 0;
  window.__fmessInputError = null;
  window.__fmessInputRequest = steps;
  const deadline = Date.now() + 8000;
  while ((window.__fmessInputDone || 0) === prev) {
    if (Date.now() > deadline) throw new Error('CDP input timed out');
    await sleep(40);
  }
  if (window.__fmessInputError) throw new Error(String(window.__fmessInputError));
};

const textbox = document.querySelector('[role="main"] [role="textbox"][contenteditable="true"]');
assert(textbox, 'composer textbox missing');
const countBefore = document.querySelectorAll('[role="log"] .fx-msg').length;

const tbRect = textbox.getBoundingClientRect();
const markerText = `E2E synthetic msg ${Date.now()}`;
await sendInput([
  { click: [Math.round(tbRect.left + 20), Math.round(tbRect.top + tbRect.height / 2)] },
  { type: markerText },
  { key: 'Enter' },
]);
await sleep(200);

const sent = window.__fixture?.state?.lastSentMessage;
assert(sent && sent.text === markerText, `message was not sent into fixture state: ${JSON.stringify(sent)}`);
const sentEl = document.querySelector(`[role="log"] [data-message-id="${sent.id}"]`);
assert(sentEl, 'sent message element not found in [role="log"]');
assert(document.querySelectorAll('[role="log"] .fx-msg').length === countBefore + 1, 'message count did not increase by 1');

// Delete the synthetic message and confirm removal.
const delBtn = sentEl.querySelector(`[data-fx-delete="${sent.id}"]`);
assert(delBtn, 'delete button missing on sent message');
const delRect = delBtn.getBoundingClientRect();
await sendInput([{ click: [Math.round(delRect.left + delRect.width / 2), Math.round(delRect.top + delRect.height / 2)] }]);
await sleep(200);

assert(!document.querySelector(`[role="log"] [data-message-id="${sent.id}"]`), 'deleted message remained in [role="log"]');
assert(document.querySelectorAll('[role="log"] .fx-msg').length === countBefore, 'message count did not return to baseline');

// Trigger a synthetic notification (runner verifies [notify-captured] in Rust stderr log).
const notifTitle = 'E2E Synthetic Ping';
const notif = window.__fixture.triggerNotification({
  title: notifTitle,
  body: 'No OS toast should appear',
  tag: `e2e-notif-${Date.now()}`,
});
await sleep(300);

// Check CSP violations stayed empty.
const cspViolations = window.__fixture?.state?.cspViolations || [];
assert(cspViolations.length === 0, `unexpected CSP violations: ${JSON.stringify(cspViolations)}`);

// Check CDP Performance.getMetrics via bridge.
const prevPerf = window.__messaPerfMetricsDone || 0;
window.__messaPerfMetricsError = null;
window.__messaPerfMetricsRequest = true;
const perfDeadline = Date.now() + 8000;
while ((window.__messaPerfMetricsDone || 0) === prevPerf) {
  if (Date.now() > perfDeadline) throw new Error('Performance.getMetrics timed out');
  await sleep(40);
}
assert(!window.__messaPerfMetricsError, `perf metrics error: ${window.__messaPerfMetricsError}`);
const metrics = window.__messaPerfMetricsResult;
assert(metrics && typeof metrics.Nodes === 'number' && metrics.Nodes > 0, `invalid CDP perf metrics: ${JSON.stringify(metrics)}`);

return {
  sentId: sent.id,
  countBefore,
  countAfterDelete: document.querySelectorAll('[role="log"] .fx-msg').length,
  deletedCount: window.__fixture.state.deletedCount,
  notificationTitle: notifTitle,
  notificationTag: notif.tag,
  cspViolationCount: cspViolations.length,
  perfNodes: metrics.Nodes,
  perfJsHeapBytes: metrics.JSHeapUsedSize ?? null,
};
