// Verifies Facebook __d module interception for CurrentUserInitialData across
// plain-object data modules, factory functions, logged-out/empty IDs, and
// require()-only test environments. `node tests/facebook-modules.mjs`
import assert from 'node:assert/strict';
import { installFacebookModules } from '../src-tauri/src/inject/facebook/modules.ts';
import { createRuntime } from '../src-tauri/src/inject/runtime.ts';

function makeRuntimeEnv(requireImpl) {
  let requireCalls = 0;
  const loc = { pathname: '/messages/', href: 'https://www.facebook.com/messages/' };
  const win = {
    location: loc,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    requestAnimationFrame: (fn) => globalThis.setTimeout(fn, 0),
    cancelAnimationFrame: (id) => globalThis.clearTimeout(id),
    require(name) {
      if (name === '__debug') return { modulesMap: {} };
      requireCalls += 1;
      return requireImpl(name);
    },
  };
  const doc = {
    documentElement: {},
    head: { append() {} },
    createElement: () => ({ remove() {} }),
  };
  const rt = createRuntime({
    win,
    doc,
    nav: { userAgent: '' },
    perf: { now: () => Date.now() },
    loc,
  });
  return { win, doc, rt, getRequireCalls: () => requireCalls };
}

function install(rt, onCurrentUserReady) {
  installFacebookModules(rt, {
    showPinnedChats: false,
    wrapSoundPlayer: () => false,
    onRecover: () => {},
    onCurrentUserReady,
    onDesktopNotificationsModule: () => {},
    letMessengerTell: async () => true,
    noteSender: async () => {},
    wrapPinnedThreadListFactory: (f) => f,
  });
}

// 1. Plain-object CurrentUserInitialData fires onCurrentUserReady without calling require()
{
  const ready = [];
  const rtReady = [];
  const { win, rt, getRequireCalls } = makeRuntimeEnv(() => {
    throw new Error('require should not be called before or after plain-object __d');
  });
  rt.onCurrentUserReady((userId, name) => rtReady.push({ userId, name }));
  install(rt, (userId, name) => ready.push({ userId, name }));
  win.__d = (_name, _deps, factory) => factory;

  assert.equal(rt.currentUserId(), null, 'before registration: skips require() when __d is live');
  assert.equal(getRequireCalls(), 0, 'before registration: zero require() calls');

  win.__d('CurrentUserInitialData', [], { USER_ID: '12345', NAME: 'Ada' });
  assert.deepEqual(ready, [{ userId: '12345', name: 'Ada' }]);
  assert.deepEqual(rtReady, [{ userId: '12345', name: 'Ada' }]);
  assert.equal(rt.currentUserId(), '12345');
  assert.equal(getRequireCalls(), 0, 'after plain-object registration: still zero require() calls');
}

// 2. Factory-function CurrentUserInitialData fires onCurrentUserReady when invoked
{
  const ready = [];
  const { win, rt, getRequireCalls } = makeRuntimeEnv(() => {
    throw new Error('require should not be called when factory provides exports');
  });
  install(rt, (userId, name) => ready.push({ userId, name }));
  let capturedFactory = null;
  win.__d = (_name, _deps, factory) => {
    capturedFactory = factory;
  };

  win.__d('CurrentUserInitialData', [], function (_a, _b, _c, _d, mod, exports) {
    exports.USER_ID = '67890';
    exports.NAME = 'Grace';
    mod.exports = exports;
  });
  assert.equal(typeof capturedFactory, 'function');
  assert.equal(capturedFactory.length, 6, 'factory arity is preserved');

  const mod = { exports: {} };
  capturedFactory(null, null, null, null, mod, mod.exports);
  assert.deepEqual(ready, [{ userId: '67890', name: 'Grace' }]);
  assert.equal(rt.currentUserId(), '67890');
  assert.equal(getRequireCalls(), 0);
}

// 3. Logged-out USER_ID === "0" notifies listeners; empty USER_ID === "" is ignored
{
  const ready = [];
  const { win, rt } = makeRuntimeEnv(() => null);
  install(rt, (userId, name) => ready.push({ userId, name }));
  win.__d = () => {};

  win.__d('CurrentUserInitialData', [], { USER_ID: '', NAME: 'Blank' });
  assert.deepEqual(ready, [], 'empty USER_ID does not fire onCurrentUserReady');
  assert.equal(rt.currentUserId(), null, 'empty USER_ID normalizes to null');

  win.__d('CurrentUserInitialData', [], { USER_ID: '0', NAME: '' });
  assert.deepEqual(ready, [{ userId: '0', name: '' }]);
  assert.equal(rt.currentUserId(), '0');
}

// 4. Without Facebook __d loader, runtime falls back to win.require("CurrentUserInitialData")
{
  const { rt, getRequireCalls } = makeRuntimeEnv((name) =>
    name === 'CurrentUserInitialData' ? { USER_ID: '42', NAME: 'Fallback' } : null,
  );
  assert.equal(rt.currentUserId(), '42');
  assert.equal(getRequireCalls(), 1);
}

// 5. Meta ServerJS/BigPipe path via window.requireLazy fires onCurrentUserReady without calling require()
{
  const ready = [];
  const { win, rt, getRequireCalls } = makeRuntimeEnv(() => {
    throw new Error('require should not be called when requireLazy supplies CurrentUserInitialData');
  });
  install(rt, (userId, name) => ready.push({ userId, name }));
  let queued = null;
  win.requireLazy = (names, cb) => {
    if (names.includes('CurrentUserInitialData')) queued = cb;
  };
  assert.equal(typeof queued, 'function', 'subscribes to CurrentUserInitialData as soon as requireLazy is assigned');
  assert.equal(rt.currentUserId(), null, 'returns null before requireLazy resolves without calling require()');
  assert.equal(getRequireCalls(), 0);

  queued({ USER_ID: '99999', NAME: 'ServerJS User' });
  assert.deepEqual(ready, [{ userId: '99999', name: 'ServerJS User' }]);
  assert.equal(rt.currentUserId(), '99999');
  assert.equal(getRequireCalls(), 0);
}

console.log('PASS facebook-modules (5/5)');
