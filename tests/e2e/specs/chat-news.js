const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};
const t = window.__messaTest;
const cn = window.__fixture?.chatNews;
assert(t && cn, 'test helpers or chatNews fixture driver missing');

// Wait until chat-news binds and initializes its sessionStorage ledger.
const ledgerRaw = await t.waitFor(() => sessionStorage.getItem('fmess.news'), { timeout: 10000 });
assert(ledgerRaw, 'fmess.news ledger did not initialize');
const initialLedger = JSON.parse(ledgerRaw);
assert(typeof initialLedger.since === 'number', `invalid ledger.since: ${ledgerRaw}`);

// Force unfocused state so notifications deliver deterministically.
cn.setFocused(false);
await t.sleep(100);

// 1. Duplicate message-ID suppression (ReQL add + MWDesktopNotifications race + re-emit)
const dupId = 'mid.e2e.dup1';
const now1 = Date.now() + 200;
cn.pushMessage({
  threadId: '200001',
  senderId: '300001',
  messageId: dupId,
  text: 'Duplicate check message',
  at: now1,
  triggerMessenger: true,
});
cn.pushMessage({
  threadId: '200001',
  senderId: '300001',
  messageId: dupId,
  text: 'Duplicate check message',
  at: now1,
  triggerMessenger: true,
});

// 2. E2EE same-second messages
const baseSec = Math.floor((Date.now() + 1000) / 1000) * 1000;
const e2ee1 = 'mid.e2e.e2ee1';
const e2ee2 = 'mid.e2e.e2ee2';
cn.pushMessage({
  threadId: '200001',
  senderId: '300001',
  messageId: e2ee1,
  text: 'Encrypted first',
  at: baseSec + 100,
  encrypted: true,
});
cn.pushMessage({
  threadId: '200001',
  senderId: '300001',
  messageId: e2ee2,
  text: 'Encrypted second',
  at: baseSec + 700,
  encrypted: true,
});

// 3. Muted thread suppression
cn.muteThread('200002', -1);
const mutedId = 'mid.e2e.muted1';
cn.pushMessage({
  threadId: '200002',
  senderId: '300002',
  messageId: mutedId,
  text: 'Muted thread ping',
  at: Date.now() + 300,
});

// 4. Vaulted reaction notification (OTHER_NEWS_MS = 3000 ms)
const reactionAt = Date.now() + 400;
const reaction = cn.pushReaction({
  threadId: '200004',
  senderId: '300004',
  snippet: 'vault:Reacted ❤ to your message',
  at: reactionAt,
});

// 5. Missed call notified vs Ended call suppressed
const missedAt = Date.now() + 500;
const missedCallKey = `200005:${Math.floor(missedAt / 1000)}`;
cn.pushMessage({
  threadId: '200005',
  senderId: '300005',
  messageId: 'mid.e2e.call.missed',
  text: 'You missed a call',
  at: missedAt,
  isAdminMessage: true,
  attachments: [
    {
      attachmentFbid: 'att-missed-1',
      xmaDataclass: JSON.stringify({
        content: { custom_template_data: { __typename: 'XMSGXmaCallingTemplateData', call_state: 'MISSED' } },
      }),
    },
  ],
});

cn.readThread('200003', Date.now() - 1000);
const endedAt = Date.now() + 600;
const endedCallKey = `200003:${Math.floor(endedAt / 1000)}`;
cn.pushMessage({
  threadId: '200003',
  senderId: '300003',
  messageId: 'mid.e2e.call.ended',
  text: 'Call ended',
  at: endedAt,
  isAdminMessage: true,
  attachments: [
    {
      attachmentFbid: 'att-ended-1',
      xmaDataclass: `vault:${JSON.stringify({
        content: { custom_template_data: { __typename: 'XMSGXmaCallingTemplateData', call_state: 'ENDED' } },
      })}`,
    },
  ],
});

// Wait past OTHER_NEWS_MS (3000 ms) + IPC settle
await t.sleep(4200);

const afterLedger = JSON.parse(sessionStorage.getItem('fmess.news') || '{}');
const decidedMap = new Map(afterLedger.decided || []);
assert(decidedMap.get(dupId) === true, `expected ${dupId} told in ledger`);
assert(decidedMap.get(e2ee1) === true, `expected ${e2ee1} told in ledger`);
assert(decidedMap.get(e2ee2) === true, `expected ${e2ee2} told in ledger`);
assert(decidedMap.get(mutedId) === false, `expected ${mutedId} quiet in ledger`);
assert(decidedMap.get(reaction.key) === true, `expected reaction ${reaction.key} told in ledger`);
assert(decidedMap.get(missedCallKey) === true, `expected missed call ${missedCallKey} told in ledger`);
assert(decidedMap.get(endedCallKey) === false, `expected ended call ${endedCallKey} quiet in ledger`);

return {
  dupId,
  e2ee1,
  e2ee2,
  mutedId,
  reactionKey: reaction.key,
  missedCallKey,
  endedCallKey,
  timeOrigin: performance.timeOrigin,
};
