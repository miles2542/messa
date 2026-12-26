// Unit tests for offscreen/hidden muted looping <video> pausing in features/layout.ts.
// `node tests/offscreen-media.mjs`
import assert from 'node:assert/strict';
import {
  installLayout,
  isOffscreenPausableVideo,
  isVideoRectVisible,
} from '../src-tauri/src/inject/features/layout.ts';

class FakeEventTarget {
  constructor() {
    this.listeners = new Map();
  }
  addEventListener(type, fn, capture = false) {
    const key = `${type}:${Boolean(capture)}`;
    const list = this.listeners.get(key) ?? [];
    list.push(fn);
    this.listeners.set(key, list);
  }
  dispatchEvent(event) {
    for (const capture of [true, false]) {
      const list = this.listeners.get(`${event.type}:${capture}`) ?? [];
      for (const fn of list) fn(event);
    }
  }
}

class FakeMediaElement {
  constructor() {
    this.paused = true;
    this.muted = false;
    this.loop = false;
    this.srcObject = null;
    this.isConnected = true;
    this.nativePlayCalls = 0;
    this.pauseCalls = 0;
    this.rect = { top: 10, right: 110, bottom: 110, left: 10, width: 100, height: 100 };
  }
  play() {
    this.nativePlayCalls += 1;
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.pauseCalls += 1;
    this.paused = true;
  }
  getBoundingClientRect() {
    return this.rect;
  }
}

class FakeVideoElement extends FakeMediaElement {}

function createHarness() {
  const observed = new Set();
  let ioCallback = null;
  class FakeIntersectionObserver {
    constructor(cb) {
      ioCallback = cb;
    }
    observe(el) {
      observed.add(el);
    }
    unobserve(el) {
      observed.delete(el);
    }
  }

  const videos = [];
  const docTarget = new FakeEventTarget();
  const winTarget = new FakeEventTarget();

  const doc = {
    hidden: false,
    documentElement: {
      toggleAttribute() {},
      append() {},
    },
    createElement() {
      return { textContent: '' };
    },
    querySelectorAll(selector) {
      if (selector === 'video') return videos.filter((v) => v.isConnected);
      return [];
    },
    addEventListener: docTarget.addEventListener.bind(docTarget),
    dispatchEvent: docTarget.dispatchEvent.bind(docTarget),
  };

  // Fresh subclass per harness so patching prototype.play stays isolated.
  class TestMediaElement extends FakeMediaElement {}
  class TestVideoElement extends TestMediaElement {}

  const win = {
    innerWidth: 1200,
    innerHeight: 800,
    HTMLMediaElement: TestMediaElement,
    HTMLVideoElement: TestVideoElement,
    IntersectionObserver: FakeIntersectionObserver,
    addEventListener: winTarget.addEventListener.bind(winTarget),
    dispatchEvent: winTarget.dispatchEvent.bind(winTarget),
  };

  const rt = {
    win,
    doc,
    currentUserId: () => '10001',
    onCurrentUserReady: () => () => {},
    withRoot: (fn) => fn(doc.documentElement),
  };

  const makeVideo = (opts = {}) => {
    const v = new TestVideoElement();
    Object.assign(v, opts);
    videos.push(v);
    return v;
  };

  const emitIntersect = (video, isIntersecting) => {
    ioCallback?.([{ target: video, isIntersecting }]);
  };

  return { win, doc, rt, videos, observed, makeVideo, emitIntersect };
}

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
}

// 1. Pure predicate tests
test('isOffscreenPausableVideo accepts only muted looping videos without srcObject', () => {
  assert.equal(isOffscreenPausableVideo({ muted: true, loop: true, srcObject: null }), true);
  assert.equal(isOffscreenPausableVideo({ muted: true, loop: true, srcObject: undefined }), true);
  assert.equal(isOffscreenPausableVideo({ muted: true, loop: true, srcObject: {} }), false);
  assert.equal(isOffscreenPausableVideo({ muted: false, loop: true, srcObject: null }), false);
  assert.equal(isOffscreenPausableVideo({ muted: true, loop: false, srcObject: null }), false);
});

test('isVideoRectVisible checks positive area intersecting viewport', () => {
  assert.equal(
    isVideoRectVisible({ top: 0, right: 100, bottom: 100, left: 0, width: 100, height: 100 }, 1200, 800),
    true,
  );
  assert.equal(
    isVideoRectVisible({ top: -100, right: 100, bottom: 0, left: 0, width: 100, height: 100 }, 1200, 800),
    false,
  );
  assert.equal(
    isVideoRectVisible({ top: 800, right: 100, bottom: 900, left: 0, width: 100, height: 100 }, 1200, 800),
    false,
  );
  assert.equal(
    isVideoRectVisible({ top: 10, right: 10, bottom: 10, left: 10, width: 0, height: 0 }, 1200, 800),
    false,
  );
});

// 2. Eligible muted looping video pauses offscreen and resumes on return
test('eligible muted looping video pauses offscreen and resumes when visible again', () => {
  const { rt, observed, makeVideo, emitIntersect } = createHarness();
  installLayout(rt);

  const gif = makeVideo({ muted: true, loop: true, srcObject: null });
  void gif.play();
  assert.equal(gif.paused, false);
  assert.equal(observed.has(gif), true);

  emitIntersect(gif, false);
  assert.equal(gif.paused, true);
  assert.equal(gif.pauseCalls, 1);

  emitIntersect(gif, true);
  assert.equal(gif.paused, false);
  assert.equal(gif.nativePlayCalls, 2);
});

// 3. User-paused eligible video is never auto-resumed
test('user-paused video stays paused across offscreen/onscreen transitions', () => {
  const { rt, makeVideo, emitIntersect } = createHarness();
  installLayout(rt);

  const gif = makeVideo({ muted: true, loop: true, srcObject: null });
  void gif.play();
  gif.pause();
  assert.equal(gif.paused, true);
  const playsBefore = gif.nativePlayCalls;

  emitIntersect(gif, false);
  emitIntersect(gif, true);
  assert.equal(gif.paused, true);
  assert.equal(gif.nativePlayCalls, playsBefore);
});

// 4. Call video (srcObject != null), unmuted video, and non-looping video remain untouched
test('call, unmuted, and non-looping videos are never paused or observed', () => {
  const { doc, rt, observed, makeVideo, emitIntersect } = createHarness();
  installLayout(rt);

  const callVideo = makeVideo({ muted: true, loop: true, srcObject: { id: 'stream-1' } });
  const unmuted = makeVideo({ muted: false, loop: true, srcObject: null });
  const nonLooping = makeVideo({ muted: true, loop: false, srcObject: null });

  for (const v of [callVideo, unmuted, nonLooping]) {
    void v.play();
    assert.equal(v.paused, false);
    assert.equal(observed.has(v), false);
    emitIntersect(v, false);
    assert.equal(v.paused, false);
  }

  doc.hidden = true;
  doc.dispatchEvent({ type: 'visibilitychange' });
  for (const v of [callVideo, unmuted, nonLooping]) {
    assert.equal(v.paused, false);
  }
});

// 5. play() while hidden or known-offscreen suppresses native play and marks autoPaused
test('play() while hidden or known-offscreen pauses immediately and resumes once visible', () => {
  const { doc, rt, makeVideo, emitIntersect } = createHarness();
  installLayout(rt);

  const gif = makeVideo({ muted: true, loop: true, srcObject: null });
  doc.hidden = true;
  void gif.play();
  assert.equal(gif.paused, true);
  assert.equal(gif.nativePlayCalls, 0);

  doc.hidden = false;
  doc.dispatchEvent({ type: 'visibilitychange' });
  assert.equal(gif.paused, false);
  assert.equal(gif.nativePlayCalls, 1);

  emitIntersect(gif, false);
  assert.equal(gif.paused, true);
  void gif.play();
  assert.equal(gif.paused, true);
  assert.equal(gif.nativePlayCalls, 1);

  emitIntersect(gif, true);
  assert.equal(gif.paused, false);
  assert.equal(gif.nativePlayCalls, 2);
});

// 6. Disconnected videos are pruned from IntersectionObserver
test('disconnected videos are pruned and unobserved', () => {
  const { doc, rt, observed, makeVideo } = createHarness();
  installLayout(rt);

  const gif = makeVideo({ muted: true, loop: true, srcObject: null });
  void gif.play();
  assert.equal(observed.has(gif), true);

  gif.isConnected = false;
  doc.dispatchEvent({ type: 'visibilitychange' });
  assert.equal(observed.has(gif), false);
});

// 7. visibilitychange hide/show respects bounding rect when intersection is unknown
test('visibilitychange pauses on hide and resumes only visible videos on show', () => {
  const { doc, rt, makeVideo } = createHarness();
  installLayout(rt);

  const visibleGif = makeVideo({
    muted: true,
    loop: true,
    srcObject: null,
    paused: false,
    rect: { top: 20, right: 120, bottom: 120, left: 20, width: 100, height: 100 },
  });
  const offscreenGif = makeVideo({
    muted: true,
    loop: true,
    srcObject: null,
    paused: false,
    rect: { top: 2000, right: 120, bottom: 2100, left: 20, width: 100, height: 100 },
  });

  doc.hidden = true;
  doc.dispatchEvent({ type: 'visibilitychange' });
  assert.equal(visibleGif.paused, true);
  assert.equal(offscreenGif.paused, true);

  doc.hidden = false;
  doc.dispatchEvent({ type: 'visibilitychange' });
  assert.equal(visibleGif.paused, false);
  assert.equal(offscreenGif.paused, true);
});

// 8. Initial scan observes already-playing videos on install
test('initial scan observes already-playing eligible videos and pauses if hidden', () => {
  const { doc, rt, observed, makeVideo } = createHarness();
  const preExisting = makeVideo({ muted: true, loop: true, srcObject: null, paused: false });
  doc.hidden = true;

  installLayout(rt);
  assert.equal(observed.has(preExisting), true);
  assert.equal(preExisting.paused, true);
});

console.log(`[offscreen-media] ${passed} tests passed`);
