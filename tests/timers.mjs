// Unit tests for timeout timer cleanup in runtime.within and prefs.ts createSoundController.
// `node tests/timers.mjs`
import assert from 'node:assert/strict';
import { createSoundController } from '../src-tauri/src/inject/facebook/prefs.ts';
import { createRuntime } from '../src-tauri/src/inject/runtime.ts';

function createFakeTimers() {
  let nextId = 1;
  const active = new Map();
  const cleared = [];
  const setTimeoutFn = (fn, ms = 0) => {
    const id = nextId++;
    active.set(id, { fn, ms });
    return id;
  };
  const clearTimeoutFn = (id) => {
    if (active.has(id)) {
      active.delete(id);
      cleared.push(id);
    }
  };
  const fireAll = () => {
    for (const [id, entry] of [...active.entries()]) {
      active.delete(id);
      entry.fn();
    }
  };
  return { active, cleared, setTimeoutFn, clearTimeoutFn, fireAll };
}

function createRtWithFakeTimers(timers) {
  const win = {
    setTimeout: timers.setTimeoutFn,
    clearTimeout: timers.clearTimeoutFn,
    setInterval: () => 0,
    clearInterval: () => {},
  };
  return createRuntime({
    win,
    doc: { documentElement: null },
    nav: { platform: 'Win32' },
    perf: { now: () => 0 },
    loc: { pathname: '/messages/', href: 'https://www.facebook.com/messages/' },
  });
}

function createSoundHarness(timers, { resumeImpl = () => Promise.resolve(), fetchImpl = null, nativeImpl = null } = {}) {
  class HTMLMediaElement {
    play() {
      return nativeImpl ? nativeImpl() : Promise.resolve();
    }
    pause() {}
  }
  class HTMLAudioElement extends HTMLMediaElement {
    constructor(url) {
      super();
      Object.assign(this, { src: url, currentSrc: url, loop: false, srcObject: null, muted: false, volume: 1 });
    }
  }
  class AudioContext {
    state = 'running';
    destination = {};
    resume() {
      return resumeImpl();
    }
    suspend() {
      return Promise.resolve();
    }
    decodeAudioData(data) {
      return Promise.resolve({ data });
    }
    createGain() {
      return { gain: { value: 1 }, connect: (next) => next };
    }
    createBufferSource() {
      return { connect: (next) => next, start() {}, stop() {}, onended: null };
    }
  }
  const controller = createSoundController({
    HTMLMediaElementCtor: HTMLMediaElement,
    HTMLAudioElementCtor: HTMLAudioElement,
    AudioContextCtor: AudioContext,
    fetchFn:
      fetchImpl ??
      (async () => ({
        ok: true,
        arrayBuffer: async () => 'bytes',
      })),
    navigatorObj: { platform: 'Win32' },
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    isMuted: () => false,
    getSoundsOn: () => true,
  });
  controller.installAudioOverrides();
  const soundPlayer = { play: (el) => el.play() };
  controller.wrapSoundPlayer(soundPlayer);
  return { controller, soundPlayer, makeAudio: (url = 'https://static.xx.fbcdn.net/rsrc.php/a.ogg') => new HTMLAudioElement(url) };
}

const unhandled = [];
const onUnhandled = (reason) => unhandled.push(reason);
process.on('unhandledRejection', onUnhandled);

const results = [];
const run = async (name, fn) => {
  try {
    await fn();
    results.push(`PASS ${name}`);
  } catch (err) {
    results.push(`FAIL ${name}: ${err?.stack || err}`);
  }
};

await run('runtime.within clears timer on fulfillment and preserves original value', async () => {
  const timers = createFakeTimers();
  const rt = createRtWithFakeTimers(timers);
  for (const expected of ['ok', 0, false, null, undefined]) {
    const before = timers.cleared.length;
    const result = await rt.within(Promise.resolve(expected), 1500);
    assert.equal(result, expected);
    assert.equal(timers.active.size, 0, 'no active timer should linger after fulfillment');
    assert.equal(timers.cleared.length, before + 1, 'clearTimeout must be called once');
  }
});

await run('runtime.within clears timer on rejection and preserves exact error', async () => {
  const timers = createFakeTimers();
  const rt = createRtWithFakeTimers(timers);
  const boom = new Error('boom');
  await assert.rejects(() => rt.within(Promise.reject(boom), 1500), (err) => err === boom);
  assert.equal(timers.active.size, 0, 'no active timer should linger after rejection');
  assert.equal(timers.cleared.length, 1, 'clearTimeout must be called on rejection');
});

await run('runtime.within resolves null on timeout with zero unhandledRejection on late settle', async () => {
  const timers = createFakeTimers();
  const rt = createRtWithFakeTimers(timers);

  let rejectLate;
  const lateReject = new Promise((_res, rej) => {
    rejectLate = rej;
  });
  const timedOutReject = rt.within(lateReject, 1500);
  assert.equal(timers.active.size, 1);
  timers.fireAll();
  assert.equal(await timedOutReject, null);
  assert.equal(timers.active.size, 0);
  rejectLate(new Error('late boom'));

  let resolveLate;
  const lateResolve = new Promise((res) => {
    resolveLate = res;
  });
  const timedOutResolve = rt.within(lateResolve, 1500);
  timers.fireAll();
  assert.equal(await timedOutResolve, null);
  resolveLate('late value');

  await new Promise((r) => setTimeout(r, 20));
  assert.equal(unhandled.length, 0, `unexpected unhandled rejections: ${unhandled}`);
});

await run('prefs.shouldRing clears timer when sound.played settles promptly', async () => {
  const timers = createFakeTimers();
  const { controller, soundPlayer, makeAudio } = createSoundHarness(timers);
  await soundPlayer.play(makeAudio());
  assert.equal(timers.active.size, 0, 'soundContext.resume timer must be cleared after fulfillment');
  assert.equal(timers.cleared.length, 1);

  const rings = await controller.shouldRing({ silent: false });
  assert.equal(rings, false);
  assert.equal(timers.active.size, 0, 'shouldRing timer must be cleared after fulfillment');
  assert.equal(timers.cleared.length, 2);
});

await run('prefs.play clears timer when soundContext.resume rejects promptly and propagates fallback', async () => {
  const timers = createFakeTimers();
  let nativeCalled = false;
  const { soundPlayer, makeAudio } = createSoundHarness(timers, {
    resumeImpl: () => Promise.reject(new Error('resume failed')),
    nativeImpl: () => {
      nativeCalled = true;
      return Promise.resolve();
    },
  });
  await soundPlayer.play(makeAudio());
  assert.equal(nativeCalled, true);
  assert.equal(timers.active.size, 0, 'resume timeout timer must be cleared on rejection');
  assert.equal(timers.cleared.length, 1);
});

await run('prefs.within timeout resolves cleanly with zero unhandledRejection on late resume rejection', async () => {
  const timers = createFakeTimers();
  let rejectResume;
  const { soundPlayer, makeAudio } = createSoundHarness(timers, {
    resumeImpl: () =>
      new Promise((_res, rej) => {
        rejectResume = rej;
      }),
  });
  const playing = soundPlayer.play(makeAudio('https://static.xx.fbcdn.net/rsrc.php/b.ogg'));
  // Allow fetch microtasks to reach soundContext.resume().
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(timers.active.size, 1, 'expected resume timeout timer while pending');
  timers.fireAll();
  await playing;
  assert.equal(timers.active.size, 0);
  rejectResume(new Error('late resume error'));

  await new Promise((r) => setTimeout(r, 20));
  assert.equal(unhandled.length, 0, `unexpected unhandled rejections: ${unhandled}`);
});

process.off('unhandledRejection', onUnhandled);
console.log(results.join('\n'));
if (results.some((line) => line.startsWith('FAIL'))) process.exit(1);
