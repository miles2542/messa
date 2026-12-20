// Runs the page script's reply from a notification (createReplyController)
// against a fake Messenger. `node tests/notification-reply.mjs`
import { createReplyController } from '../src-tauri/src/inject/features/notification-reply.ts';

const waitFor = async (check, ms) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 100))) {
    const value = check();
    if (value) return value;
  }
  return null;
};

function world() {
  const w = { sent: [], notices: [], backs: 0, boxes: {}, focused: null, path: '/messages/t/X/' };
  const box = (chat) => (w.boxes[chat] ??= {
    chat,
    textContent: '',
    isConnected: true,
    focus() { w.focused = this; },
    dispatchEvent(event) {
      if (event.key !== 'Enter' || !this.textContent.trim()) return true;
      w.sent.push([this.chat, this.textContent]);
      setTimeout(() => (this.textContent = ''), 40);
      return true;
    },
  });
  w.open = (chat) => {
    if (w.current) w.current.isConnected = false;
    w.path = `/messages/t/${chat}/`;
    w.current = box(chat);
    w.current.isConnected = true;
    w.focused = w.current;
  };
  w.open('X');
  w.openSlowly = (chat, ms) => {
    w.path = `/messages/t/${chat}/`;
    setTimeout(() => w.open(chat), ms);
  };
  const controller = createReplyController({
    getPathname: () => w.path,
    historyBack: () => { w.backs += 1; },
    getComposer: () => w.current,
    openChat: (_id, thread) => setTimeout(() => w.open(thread), 150),
    execCommand(cmd, _, value) {
      const target = w.focused;
      if (cmd === 'delete') setTimeout(() => (target.textContent = ''), 120);
      if (cmd === 'insertText') setTimeout(() => (target.textContent += value), 120);
      return true;
    },
    createNotification(title, { body }) {
      w.notices.push(`${title}: ${body}`);
      return { onclick: null };
    },
    say: (en) => en,
    waitFor,
    KeyboardEventCtor: class {
      constructor(_type, init) { Object.assign(this, init); }
    },
  });
  w.reply = controller.reply;
  w.returnDraft = controller.returnDraft;
  return w;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail) => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(detail)}`}`);

{
  const w = world();
  const ok = await w.reply(1, 'A', 'hi A');
  check('replies in its chat, then goes back', ok && w.sent.length === 1 && w.sent[0][0] === 'A' && w.backs === 1, w);
}
{
  const w = world();
  const done = w.reply(1, 'A', 'for A');
  await sleep(220);
  w.open('B');
  const ok = await done;
  check('another chat opened meanwhile: nothing sent anywhere', !ok && w.sent.length === 0 && w.boxes.B.textContent === '' && w.notices.length === 1 && w.backs === 0, { ok, sent: w.sent, B: w.boxes.B.textContent, notices: w.notices });
}
{
  const w = world();
  const [a, b] = await Promise.all([w.reply(1, 'A', 'for A'), w.reply(2, 'B', 'for B')]);
  check('two replies at once: each in its own chat', a && b && JSON.stringify(w.sent) === JSON.stringify([['A', 'for A'], ['B', 'for B']]), w.sent);
}
{
  const w = world();
  w.open('A');
  w.boxes.A.textContent = 'my draft';
  const ok = await w.reply(1, 'A', 'quick');
  await sleep(200);
  check('a draft comes back after the reply', ok && w.sent[0]?.[1] === 'quick' && w.boxes.A.textContent === 'my draft', { sent: w.sent, A: w.boxes.A.textContent });
}
{
  const w = world();
  w.open('A');
  w.boxes.A.textContent = 'my draft';
  w.open('X');
  const done = w.reply(1, 'A', 'for A');
  await sleep(250);
  w.open('B');
  const ok = await done;
  await sleep(200);
  check('another chat opened while the draft goes out: nothing sent, draft kept in the notice', !ok && w.sent.length === 0 && w.boxes.B.textContent === '' && /my draft/.test(w.notices[0] ?? ''), { ok, sent: w.sent, B: w.boxes.B.textContent, notices: w.notices });
}
{
  const w = world();
  w.open('A');
  w.boxes.A.textContent = 'my draft';
  w.open('X');
  const done = w.reply(1, 'A', 'quick');
  while (!w.sent.length) await sleep(5);
  w.open('B');
  const ok = await done;
  const kept = w.notices.some((notice) => /my draft/.test(notice));
  w.open('A');
  await w.returnDraft();
  await sleep(200);
  check('another chat opened right after sending: the draft comes back to its chat', ok && w.sent.length === 1 && w.sent[0][0] === 'A' && w.boxes.B.textContent === '' && kept && w.boxes.A.textContent === 'my draft', { ok, sent: w.sent, A: w.boxes.A.textContent, B: w.boxes.B.textContent, notices: w.notices });
}
{
  const w = world();
  w.open('A');
  w.boxes.A.textContent = 'my draft';
  w.open('X');
  const done = w.reply(1, 'A', 'quick');
  while (!w.sent.length) await sleep(5);
  w.open('B');
  await done;
  w.boxes.B.textContent = '';
  const previousBox = w.current;
  w.openSlowly('A', 300);
  const returning = w.returnDraft(previousBox);
  await sleep(150);
  const inBWhileSlow = w.boxes.B.textContent;
  await returning;
  await sleep(200);
  check('address before message box: the draft waits for its own chat', inBWhileSlow === '' && w.boxes.B.textContent === '' && w.boxes.A.textContent === 'my draft', { inBWhileSlow, B: w.boxes.B.textContent, A: w.boxes.A.textContent });
}
{
  const w = world();
  w.open('A');
  w.boxes.A.textContent = 'my draft';
  w.open('X');
  const done = w.reply(1, 'A', 'quick');
  while (!w.sent.length) await sleep(5);
  w.open('B');
  await done;
  let visit = 0;
  const go = (chat, ms) => {
    const previousBox = w.current;
    const mine = ++visit;
    w.openSlowly(chat, ms);
    return w.returnDraft(previousBox, () => mine === visit);
  };
  const first = go('A', 400);
  await sleep(100);
  go('C', 50);
  await sleep(150);
  const second = go('A', 300);
  await Promise.all([first, second]);
  await sleep(300);
  check('A, C, then A again: the draft goes back to A once, never to C', (w.boxes.C?.textContent ?? '') === '' && w.boxes.A.textContent === 'my draft', { A: w.boxes.A.textContent, C: w.boxes.C?.textContent });
}

console.log(results.join('\n'));
if (results.some((line) => line.startsWith('FAIL'))) process.exit(1);
