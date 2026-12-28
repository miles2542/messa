const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};
const t = window.__messaTest;
const cn = window.__fixture?.chatNews;
assert(t && cn, 'test helpers or chatNews fixture driver missing');

const ledgerRaw = await t.waitFor(() => sessionStorage.getItem('fmess.news'), 10000);
assert(ledgerRaw, 'fmess.news ledger missing after reload');
const ledger = JSON.parse(ledgerRaw);
const decided = new Map(ledger.decided || []);
assert(decided.get('mid.e2e.dup1') === true, 'dup1 missing from persisted ledger after reload');

cn.setFocused(false);
await t.sleep(100);

// Re-emit dup1 after real page reload — must stay suppressed by ledger & notify.rs
cn.pushMessage({
  threadId: '200001',
  senderId: '300001',
  messageId: 'mid.e2e.dup1',
  text: 'Duplicate check message',
  at: Date.now() + 200,
  triggerMessenger: true,
});

// Emit a fresh message after reload — must notify once
const postReloadId = 'mid.e2e.postreload1';
cn.pushMessage({
  threadId: '200001',
  senderId: '300001',
  messageId: postReloadId,
  text: 'After reload ping',
  at: Date.now() + 300,
});

await t.sleep(800);

const updated = new Map(JSON.parse(sessionStorage.getItem('fmess.news') || '{}').decided || []);
assert(updated.get(postReloadId) === true, `expected ${postReloadId} told after reload`);

return {
  postReloadId,
  timeOrigin: performance.timeOrigin,
};
