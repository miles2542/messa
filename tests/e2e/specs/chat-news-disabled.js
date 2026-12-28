const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};
const t = window.__messaTest;
const cn = window.__fixture?.chatNews;
assert(t && cn, 'test helpers or chatNews fixture driver missing');

cn.setFocused(false);
await t.sleep(200);

const disabledId = 'mid.e2e.disabled1';
cn.pushMessage({
  threadId: '200001',
  senderId: '300001',
  messageId: disabledId,
  text: 'Should be suppressed by notifications=false',
  at: Date.now() + 200,
});

await t.sleep(800);

return {
  disabledId,
  notificationsSetting: window.__fmessSettings?.notifications,
};
