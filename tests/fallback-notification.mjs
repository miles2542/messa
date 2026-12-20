// Runs Messa's own notification for new messages (createFallbackNotifier, used when
// Messenger stays quiet) against a fake chat list: it says each message once.
// `node tests/fallback-notification.mjs`
import { createFallbackNotifier } from '../src-tauri/src/inject/features/notifications.ts';

const ME = '1';
const NOW = 1_000_000_000;

function world(chats) {
  const w = { notices: [], now: NOW, chats, pageNotifiedUpTo: new Map(), fromMessenger: true };
  const row = (chat) => ({
    chat,
    getAttribute: (name) => (name === 'href' ? `/messages/t/${chat.id}/` : null),
    querySelector: () => null,
  });
  w.notify = createFallbackNotifier({
    chatLinks: () => w.chats.map(row),
    unreadChats: async (rows) => Object.assign(rows.filter((r) => r.chat.unread), { fromMessenger: w.fromMessenger }),
    chatSummary: (r) => ({ name: r.chat.name, preview: r.chat.preview }),
    currentUserId: () => ME,
    loadModules: async () => {},
    require: (name) =>
      ({
        ReQL: { firstAsync: async (r) => r, fromTableAscending: (table) => ({ getKeyRange: (key) => table[key] }) },
        LSDatabaseSingleton: {
          LSDatabaseSingleton: Promise.resolve({
            tables: {
              get threads() {
                return Object.fromEntries(
                  w.chats.map((c) => [
                    c.id,
                    {
                      snippetSenderContactId: c.from,
                      lastActivityTimestampMs: c.at,
                      lastReadWatermarkTimestampMs: c.readTo ?? 0,
                    },
                  ]),
                );
              },
            },
          }),
        },
      })[name],
    int64: (value) => BigInt(value ?? 0),
    int64Key: (id) => String(id),
    serverNow: () => w.now,
    lateMs: 2 * 60 * 1000,
    pageNotifiedUpTo: w.pageNotifiedUpTo,
    isMuted: () => false,
    getLastPageNotification: () => 0,
    withFallbackFlag: (fn) => fn(),
    createNotification(title, { body }) {
      w.notices.push(`${title}: ${body}`);
      return { onclick: null };
    },
    say: (en) => en,
  });
  return w;
}

const results = [];
const check = (name, ok, detail) => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(detail)}`}`);

{
  const w = world([{ id: '10', name: 'An', preview: 'hi', unread: true, from: '2', at: NOW - 1000 }]);
  await Promise.all([w.notify(), w.notify()]);
  await w.notify();
  check('one message, one notification', w.notices.length === 1, w.notices);
}
{
  const w = world([{ id: '10', name: 'Trung', preview: 'Reacted 😆 to your message', unread: true, from: '2', at: NOW - 1000 }]);
  await w.notify();
  w.now += 3 * 3600 * 1000;
  w.chats[0].at = w.now - 1000;
  await w.notify();
  check('the same row is not said again', w.notices.length === 1, w.notices);
  w.chats[0].preview = 'ok';
  w.chats[0].at = w.now;
  await w.notify();
  check('a new message in that chat is', w.notices.length === 2 && w.notices[1] === 'Trung: ok', w.notices);
}
{
  const w = world([{ id: '10', name: 'An', preview: 'hi', unread: true, from: '2', at: NOW - 1000 }]);
  w.pageNotifiedUpTo.set('10', NOW - 1000);
  await w.notify();
  check('nothing when Messenger said it already', w.notices.length === 0, w.notices);
  w.chats[0].preview = 'are you there?';
  w.chats[0].at = NOW;
  await w.notify();
  check('a newer message Messenger left out is said', w.notices.length === 1, w.notices);
}
{
  const w = world([
    { id: '10', name: 'Me', preview: 'You: hi', unread: true, from: ME, at: NOW },
    { id: '11', name: 'Old', preview: 'hey', unread: true, from: '2', at: NOW - 10 * 60 * 1000 },
  ]);
  await w.notify();
  check('own and late messages stay quiet', w.notices.length === 0, w.notices);
}
{
  const w = world([{ id: '10', name: 'An', preview: 'ok', unread: true, from: '2', at: NOW - 1000 }]);
  await w.notify();
  w.chats[0].readTo = NOW - 1000;
  w.now += 60 * 1000;
  w.chats[0].at = w.now - 1000;
  await w.notify();
  check('the same words after reading are a new message', w.notices.length === 2, w.notices);
}
{
  const w = world([{ id: '20', name: 'Muted group', preview: 'spam', unread: false, from: '2', at: NOW - 500 }]);
  await w.notify();
  check('no unread chat left: nothing, not the newest chat', w.notices.length === 0, w.notices);
  w.fromMessenger = false;
  await w.notify();
  check("without Messenger's copy, the newest chat is tried", w.notices.length === 1, w.notices);
}

console.log(results.join('\n'));
if (results.some((line) => line.startsWith('FAIL'))) process.exit(1);
