// Verifies Settings initial-load / focus-refresh request ordering and dedup
// extracted directly from ui/settings.html.
// `node tests/settings-dropdowns.mjs`
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../ui/settings.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const match = html.match(
  /  let initialLoadInFlight = false;[\s\S]*?window\.addEventListener\('focus', refresh\);\n/,
);
if (!match) {
  console.error('FAIL could not locate loadSettings/refresh block in ui/settings.html');
  process.exit(1);
}
const block = match[0];

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const flush = () => new Promise((r) => setImmediate(r));

function makeWorld() {
  const calls = [];
  const rendered = [];
  const listeners = new Map();
  const win = {
    __fmessInitialSection: null,
    __messaRefreshSettings: null,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    emit(type, ev = { type }) {
      for (const fn of listeners.get(type) ?? []) fn(ev);
    },
  };
  const errorBox = { textContent: '' };
  const state = { renderSeq: 0, inFlightSaves: 0 };
  const invoke = (cmd) => {
    const d = deferred();
    calls.push({ cmd, d });
    return d.promise;
  };
  const render = (view) => rendered.push(view);

  const fn = new Function(
    'window',
    'errorBox',
    'invoke',
    'render',
    'focusSection',
    'requestAnimationFrame',
    'state',
    `
      let renderSeq = state.renderSeq;
      let inFlightSaves = state.inFlightSaves;
      const syncState = (nextSaves) => { inFlightSaves = nextSaves; };
      const bumpSeq = () => ++renderSeq;
      const getSeq = () => renderSeq;
      ${block}
      return { syncState, bumpSeq, getSeq };
    `,
  );
  const ctl = fn(win, errorBox, invoke, render, () => {}, (cb) => cb(), state);
  return { calls, rendered, win, errorBox, ctl };
}

const results = [];
const check = (name, ok, detail) => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(detail)}`}`);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// 1. Focus event while initial get_settings is in flight must not trigger a duplicate fetch.
{
  const w = makeWorld();
  check('starts one initial get_settings', w.calls.length === 1, w.calls.length);
  w.win.emit('focus', { type: 'focus' });
  check('focus during initial load does not duplicate get_settings', w.calls.length === 1, w.calls.length);
  w.calls[0].d.resolve({ rev: 'initial' });
  await flush();
  check('initial response renders when no newer request ran', same(w.rendered, [{ rev: 'initial' }]), w.rendered);

  // After initial load completes, focus refreshes normally.
  w.win.emit('focus', { type: 'focus' });
  check('focus after initial load fetches again', w.calls.length === 2, w.calls.length);
  w.calls[1].d.resolve({ rev: 'focus-after' });
  await flush();
  check('post-load focus response renders', same(w.rendered, [{ rev: 'initial' }, { rev: 'focus-after' }]), w.rendered);
}

// 2. Late initial get_settings response must not overwrite a newer explicit refresh response.
{
  const w = makeWorld();
  w.win.__messaRefreshSettings();
  check('explicit refresh issues a second get_settings', w.calls.length === 2, w.calls.length);
  w.calls[1].d.resolve({ rev: 'newer' });
  await flush();
  w.calls[0].d.resolve({ rev: 'stale-initial' });
  await flush();
  check('stale initial response is ignored after newer refresh', same(w.rendered, [{ rev: 'newer' }]), w.rendered);
}

// 3. Two overlapping refreshes: older response cannot clobber newer response.
{
  const w = makeWorld();
  w.calls[0].d.resolve({ rev: 'init' });
  await flush();
  w.win.__messaRefreshSettings();
  w.win.__messaRefreshSettings();
  w.calls[2].d.resolve({ rev: 'second' });
  await flush();
  w.calls[1].d.resolve({ rev: 'first-stale' });
  await flush();
  check('stale refresh cannot overwrite newer refresh', same(w.rendered, [{ rev: 'init' }, { rev: 'second' }]), w.rendered);
}

// 4. In-flight save supersedes slow initial load.
{
  const w = makeWorld();
  w.ctl.bumpSeq();
  w.ctl.syncState(1);
  w.calls[0].d.resolve({ rev: 'stale-initial' });
  await flush();
  check('initial load does not render while save supersedes it', w.rendered.length === 0, w.rendered);
  w.ctl.syncState(0);
  w.win.emit('focus', { type: 'focus' });
  check('focus works again after failed/completed initial load', w.calls.length === 2, w.calls.length);
}

// 5. Rejected initial load clears initialLoadInFlight so future focus refreshes recover.
{
  const w = makeWorld();
  w.calls[0].d.reject(new Error('boom'));
  await flush();
  check('rejected initial load surfaces error', w.errorBox.textContent.includes('boom'), w.errorBox.textContent);
  w.win.emit('focus', { type: 'focus' });
  check('focus after rejected initial load triggers recovery fetch', w.calls.length === 2, w.calls.length);
  w.calls[1].d.resolve({ rev: 'recovered' });
  await flush();
  check('recovery fetch renders', same(w.rendered, [{ rev: 'recovered' }]), w.rendered);
}

console.log(results.join('\n'));
if (results.some((r) => r.startsWith('FAIL'))) process.exit(1);
