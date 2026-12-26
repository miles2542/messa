// Verifies dead-chrome React root stubbing, deferred Media WASM worker prewarm,
// and idle FTS/media restore loop coordination. `node tests/chrome-and-wasm.mjs`
import assert from 'node:assert/strict';
import {
  assignMethod,
  createNullComponentFactory,
  createTimedWake,
  FacebookFTSIdleCoordinator,
  FULL_NULL_COMPONENT_MODULES,
  HASTE_ES_MODULE_EXPORTS,
  installRestoreSyncWakeListeners,
  isConversationSearchInput,
  isHasteESModule,
  isMediaRestoreTrigger,
  nullComponent,
  opensConversationInfo,
  RESTORE_SYNC_RENEW_THROTTLE_MS,
  RESTORE_SYNC_WAKE_MS,
} from '../src-tauri/src/inject/facebook/chrome-wasm.ts';
import { installFacebookModules } from '../src-tauri/src/inject/facebook/modules.ts';
import { createRuntime } from '../src-tauri/src/inject/runtime.ts';

function makeRuntimeEnv({ debug = false, withDocListeners = false } = {}) {
  const loc = { pathname: '/messages/', href: 'https://www.facebook.com/messages/' };
  const docListeners = new Map();
  let detailsOpen = false;
  let now = 1_000;
  let nextTimerId = 1;
  const timers = new Map();

  const perf = {
    now: () => now,
  };
  const win = {
    __fmessDebug: debug,
    location: loc,
    setTimeout(fn, ms = 0) {
      const id = nextTimerId++;
      timers.set(id, { fn, runAt: now + ms });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    requestAnimationFrame: (fn) => globalThis.setTimeout(fn, 0),
    cancelAnimationFrame: (id) => globalThis.clearTimeout(id),
    require: () => ({ modulesMap: {} }),
  };
  const doc = {
    documentElement: {},
    head: { append() {} },
    createElement: () => ({ remove() {} }),
    ...(withDocListeners
      ? {
          querySelector(sel) {
            if (sel.includes('details') && detailsOpen) return {};
            return null;
          },
          addEventListener(type, fn) {
            const list = docListeners.get(type) ?? [];
            list.push(fn);
            docListeners.set(type, list);
          },
        }
      : {}),
  };

  const rt = createRuntime({ win, doc, nav: { userAgent: '' }, perf, loc });
  installFacebookModules(rt, {
    showPinnedChats: false,
    wrapSoundPlayer: () => false,
    onRecover: () => {},
    isOldNews: async () => false,
    pageMessages: new Map(),
    int64: (v) => BigInt(v ?? 0),
    wrapPinnedThreadListFactory: (f) => f,
  });

  const registered = new Map();
  win.__d = (name, deps, factory, flags, ...rest) => {
    registered.set(name, { deps, factory, flags, rest });
  };

  const dispatchDoc = (type, event) => {
    for (const fn of docListeners.get(type) ?? []) fn(event);
  };
  const advanceTime = (ms) => {
    now += ms;
    for (const [id, entry] of [...timers.entries()]) {
      if (entry.runAt <= now) {
        timers.delete(id);
        entry.fn();
      }
    }
  };

  return {
    win,
    doc,
    rt,
    registered,
    dispatchDoc,
    advanceTime,
    setDetailsOpen: (open) => {
      detailsOpen = open;
    },
    getTimerCount: () => timers.size,
  };
}

function makeFakeElement({
  tagName = 'DIV',
  attrs = {},
  closestMatches = {},
  regionContainsTextbox = false,
  regionContainsLog = false,
} = {}) {
  return {
    tagName,
    type: attrs.type ?? '',
    placeholder: attrs.placeholder ?? '',
    getAttribute(name) {
      return Object.hasOwn(attrs, name) ? attrs[name] : null;
    },
    closest(selector) {
      if (Object.hasOwn(closestMatches, selector)) return closestMatches[selector];
      for (const [key, val] of Object.entries(closestMatches)) {
        if (val && selector.split(',').some((part) => part.trim() === key)) return val;
      }
      if (selector === '[role="region"]' && (regionContainsTextbox || regionContainsLog)) {
        return {
          querySelector(q) {
            if (q === '[role="log"]') return regionContainsLog ? {} : null;
            if (q.includes('contenteditable')) return regionContainsTextbox ? {} : null;
            return null;
          },
        };
      }
      return null;
    },
  };
}

function makeFakeRestore(label) {
  const calls = [];
  let keepWhileLoop = true;
  let isStarted = true;
  let startCount = 0;
  const restore = {
    label,
    setKeepWhileLoop_FOR_TESTING_ONLY(val) {
      keepWhileLoop = val;
      calls.push(['keep', val]);
    },
    setIsStarted(val) {
      isStarted = val;
      calls.push(['started', val]);
    },
    startSyncingLoop() {
      startCount += 1;
      calls.push(['loop']);
      return Promise.resolve(`started:${label}:${startCount}`);
    },
    getState() {
      return { keepWhileLoop, isStarted, startCount, calls: [...calls] };
    },
  };
  return restore;
}

// 1. ESM (flags = 98 / 106 / 234) vs CJS (flags = 0 / 42) detection and null component stubbing
{
  assert.equal(HASTE_ES_MODULE_EXPORTS, 64);
  assert.equal(isHasteESModule(98), true);
  assert.equal(isHasteESModule(106), true);
  assert.equal(isHasteESModule(234), true);
  assert.equal(isHasteESModule(0), false);
  assert.equal(isHasteESModule(42), false);
  assert.equal(isHasteESModule(undefined), false);

  const { win, registered } = makeRuntimeEnv({ debug: true });
  let originalInvocations = 0;

  const esmModules = [
    ['CometAppLoggedInNavigation.react', 106],
    ['CometBaseAppNavigation.react', 98],
    ['MWMessageSearchEBRestoreUpsell.react', 234],
  ];
  for (const [modName, flags] of esmModules) {
    assert.equal(FULL_NULL_COMPONENT_MODULES.has(modName), true);
    win.__d(
      modName,
      ['HeavyDepA', 'HeavyDepB'],
      function (_a, _b, _c, _d, _e, _m, _exp) {
        originalInvocations += 1;
        return { shouldNeverRun: true };
      },
      flags,
    );
    const reg = registered.get(modName);
    assert.deepEqual(reg.deps, [], `${modName}: dependency array cleared`);
    assert.equal(reg.factory.length, 7, `${modName}: factory arity preserved`);

    const mod = { exports: {} };
    const ret = reg.factory(null, null, null, null, null, mod, mod.exports);
    assert.equal(ret, undefined, `${modName}: ESM stub must return undefined`);
    assert.equal(mod.exports.default, nullComponent, `${modName}: exports.default is nullComponent`);
    assert.equal(mod.exports.default(), null, `${modName}: renders null`);
  }

  // CJS (flags = 0 and 42) sets module.exports = nullComponent (with .default fallback)
  for (const [modName, flags] of [
    ['CometBrowserPushRoot.react', 0],
    ['CometCastingMiniplayerRoot.react', 42],
  ]) {
    win.__d(
      modName,
      ['DepC'],
      function (_a, _b, _c, _d, _m, _exp) {
        originalInvocations += 1;
      },
      flags,
    );
    const reg = registered.get(modName);
    assert.deepEqual(reg.deps, [], `${modName}: dependency array cleared`);
    assert.equal(reg.factory.length, 6, `${modName}: CJS arity preserved`);
    const mod = { exports: {} };
    const ret = reg.factory(null, null, null, null, mod, mod.exports);
    assert.equal(ret, undefined);
    assert.equal(mod.exports, nullComponent, `${modName}: CJS module.exports is nullComponent`);
    assert.equal(mod.exports.default, nullComponent, `${modName}: CJS default interop preserved`);
    assert.equal(mod.exports(), null);
  }

  assert.equal(originalInvocations, 0, 'original factories of full-stub chrome modules never execute');
  assert.ok(win.__fmessChromeWasmStats.stubbedChrome.includes('CometAppLoggedInNavigation.react'));
  assert.ok(win.__fmessChromeWasmStats.stubbedChrome.includes('MWMessageSearchEBRestoreUpsell.react'));
}

// 2. Non-array depsList is not mutated; frozen module/exports fail open without throwing
{
  const { win, registered } = makeRuntimeEnv();
  const nonArrayDeps = { custom: true };
  win.__d(
    'MWInboxQuickPromotionWrapper.react',
    nonArrayDeps,
    function (_a, _b, _c, _d, _m, _e) {
      throw new Error('should not run');
    },
    106,
  );
  const reg = registered.get('MWInboxQuickPromotionWrapper.react');
  assert.equal(reg.deps, nonArrayDeps, 'non-array depsList preserved untouched');

  const frozenMod = Object.freeze({ exports: Object.freeze({}) });
  assert.doesNotThrow(() => {
    const ret = reg.factory(null, null, null, null, frozenMod, frozenMod.exports);
    assert.equal(ret, undefined);
  });

  // Also test createNullComponentFactory with namedExports on CJS and ESM
  const cjsNamedStub = createNullComponentFactory(function (_a, _b, _m, _e) {}, false, ['NamedRoot']);
  const cjsMod = { exports: {} };
  cjsNamedStub(null, null, cjsMod, cjsMod.exports);
  assert.equal(cjsMod.exports(), null);
  assert.equal(cjsMod.exports.default, nullComponent);
  assert.equal(cjsMod.exports.NamedRoot, nullComponent);
}

// 3. MWThreadListQP.react wraps factory: preserves MWThreadListQPQuery while stubbing MWThreadListQP
{
  const { win, registered } = makeRuntimeEnv({ debug: true });
  const sentinelQuery = { params: { name: 'MWThreadListQPQuery' } };
  let qpRendered = 0;

  win.__d(
    'MWThreadListQP.react',
    ['CometRelay', 'MWThreadListQPQuery.graphql'],
    function (_g, _r, _id, _in, _rl, _m, exports) {
      exports.MWThreadListQPQuery = sentinelQuery;
      exports.MWThreadListQP = function RealQP() {
        qpRendered += 1;
        return 'promo-banner';
      };
    },
    106,
  );

  const reg = registered.get('MWThreadListQP.react');
  assert.deepEqual(reg.deps, ['CometRelay', 'MWThreadListQPQuery.graphql'], 'MWThreadListQP.react keeps deps');
  assert.equal(reg.factory.length, 7, 'MWThreadListQP.react factory arity preserved');

  const mod = { exports: {} };
  reg.factory(null, null, null, null, null, mod, mod.exports);
  assert.equal(mod.exports.MWThreadListQPQuery, sentinelQuery, 'MWThreadListQPQuery preserved verbatim');
  assert.equal(mod.exports.MWThreadListQP, nullComponent, 'MWThreadListQP stubbed to nullComponent');
  assert.equal(mod.exports.MWThreadListQP(), null);
  assert.equal(qpRendered, 0);
  assert.ok(win.__fmessChromeWasmStats.wrappedChrome.includes('MWThreadListQP.react'));
}

// 4. WAMediaWasmWorkerClient: prewarmMediaWasmWorker deferred (writable AND getter-only) while real methods stay intact
{
  const { win, registered } = makeRuntimeEnv({ debug: true });
  let prewarmCalls = 0;
  let thumbCalls = 0;
  let transcodeCalls = 0;

  win.__d(
    'WAMediaWasmWorkerClient',
    ['WorkerPool'],
    function (_g, _r, _id, _in, _rl, _m, exports) {
      exports.prewarmMediaWasmWorker = () => {
        prewarmCalls += 1;
        return Promise.resolve('spawned');
      };
      exports.generateImageThumbnailInWorker = (buf) => {
        thumbCalls += 1;
        return `thumb:${buf}`;
      };
      exports.transcodeToMp4InWorker = (buf) => {
        transcodeCalls += 1;
        return `mp4:${buf}`;
      };
    },
    106,
  );

  const reg = registered.get('WAMediaWasmWorkerClient');
  assert.equal(reg.factory.length, 7);
  const mod = { exports: {} };
  reg.factory(null, null, null, null, null, mod, mod.exports);

  const prewarmRes = await mod.exports.prewarmMediaWasmWorker();
  assert.equal(prewarmRes, undefined, 'deferred prewarm resolves to undefined');
  assert.equal(prewarmCalls, 0, 'original prewarm never executed');
  assert.equal(mod.exports.generateImageThumbnailInWorker('img'), 'thumb:img');
  assert.equal(mod.exports.transcodeToMp4InWorker('vid'), 'mp4:vid');
  assert.equal(thumbCalls, 1);
  assert.equal(transcodeCalls, 1);
  assert.ok(win.__fmessChromeWasmStats.prewarmDeferred.includes('WAMediaWasmWorkerClient'));

  // Configurable getter-only ESM export shape
  const getterExports = {};
  let getterPrewarmCalls = 0;
  Object.defineProperty(getterExports, 'prewarmMediaWasmWorker', {
    configurable: true,
    enumerable: true,
    get: () => () => {
      getterPrewarmCalls += 1;
      return Promise.resolve('getter-spawned');
    },
  });
  Object.defineProperty(getterExports, 'generateImageThumbnailInWorker', {
    configurable: true,
    enumerable: true,
    get: () => () => 'getter-thumb',
  });
  win.__d(
    'WAMediaWasmWorkerClient',
    [],
    function (_g, _r, _id, _in, _rl, _m, exports) {
      Object.defineProperties(exports, Object.getOwnPropertyDescriptors(getterExports));
    },
    106,
  );
  const reg2 = registered.get('WAMediaWasmWorkerClient');
  const mod2 = { exports: {} };
  reg2.factory(null, null, null, null, null, mod2, mod2.exports);
  await mod2.exports.prewarmMediaWasmWorker();
  assert.equal(getterPrewarmCalls, 0, 'getter-only prewarmMediaWasmWorker deferred');
  assert.equal(mod2.exports.generateImageThumbnailInWorker(), 'getter-thumb');

  // assignMethod direct unit check: fails open on non-configurable getter
  const locked = {};
  Object.defineProperty(locked, 'fn', { configurable: false, get: () => () => 'locked' });
  assert.equal(assignMethod(locked, 'fn', () => 'new', true), false);
}

// 5. FacebookFTSIdleCoordinator: eager + lazy getter registration, independent fts/media pause, singleton replacement
{
  const fts1 = makeFakeRestore('fts1');
  const fts2 = makeFakeRestore('fts2');
  const media1 = makeFakeRestore('media1');

  const ftsCoord = new FacebookFTSIdleCoordinator();
  const mediaCoord = new FacebookFTSIdleCoordinator();

  ftsCoord.register(fts1);
  mediaCoord.register(media1);

  assert.equal(fts1.getState().keepWhileLoop, false, 'fts paused on registration');
  assert.equal(fts1.getState().isStarted, false);
  assert.equal(media1.getState().keepWhileLoop, false, 'media paused on registration');

  // Calling startSyncingLoop while paused returns resolved Promise without running original
  await fts1.startSyncingLoop();
  assert.equal(fts1.getState().startCount, 0);

  // Waking fts does not wake media
  ftsCoord.wake();
  assert.equal(fts1.getState().keepWhileLoop, true);
  assert.equal(fts1.getState().startCount, 1);
  assert.equal(media1.getState().keepWhileLoop, false);
  assert.equal(media1.getState().startCount, 0);

  // Worker replacement supersedes fts1 with fts2: stops fts1, starts fts2 (since active), never restarts fts1
  ftsCoord.register(fts2);
  assert.equal(fts1.getState().keepWhileLoop, false, 'stale singleton stopped on replacement');
  assert.equal(fts2.getState().keepWhileLoop, true, 'replacement singleton started while active');
  assert.equal(fts2.getState().startCount, 1);

  ftsCoord.pause();
  assert.equal(fts2.getState().keepWhileLoop, false);
  ftsCoord.wake();
  assert.equal(fts1.getState().startCount, 1, 'stale singleton never restarted on subsequent wake');
  assert.equal(fts2.getState().startCount, 2, 'current singleton restarted on wake');
}

// 6. MAWFTSRestoreSync lazy + getter-only registration via __d and DOM wake listeners
{
  const { win, registered, dispatchDoc, advanceTime, setDetailsOpen } = makeRuntimeEnv({
    debug: true,
    withDocListeners: true,
  });
  let currentFts = null;
  const mediaRestore = makeFakeRestore('media-eager');

  win.__d(
    'MAWFTSRestoreSync',
    [],
    function (_g, _r, _id, _in, _rl, _m, exports) {
      // Getter-only configurable export for lazy FTS instance
      Object.defineProperty(exports, 'getFTSRestoreSync', {
        configurable: true,
        enumerable: true,
        get: () => () => currentFts,
      });
      exports.getMediaRestoreSync = () => mediaRestore;
    },
    106,
  );

  const reg = registered.get('MAWFTSRestoreSync');
  const mod = { exports: {} };
  reg.factory(null, null, null, null, null, mod, mod.exports);

  // Eager media instance was immediately captured and paused
  assert.equal(mediaRestore.getState().keepWhileLoop, false);
  assert.equal(win.__fmessChromeWasmStats.mediaRegistered, 1);
  assert.equal(win.__fmessChromeWasmStats.ftsRegistered, 0);

  // Lazy FTS instance created later is immediately registered and paused on getter call
  currentFts = makeFakeRestore('fts-lazy');
  const returnedFts = mod.exports.getFTSRestoreSync();
  assert.equal(returnedFts, currentFts);
  assert.equal(currentFts.getState().keepWhileLoop, false);
  assert.equal(win.__fmessChromeWasmStats.ftsRegistered, 1);

  // Untrusted click on info button does NOT wake media
  const infoBtn = makeFakeElement({
    tagName: 'DIV',
    attrs: { 'aria-expanded': 'false' },
    closestMatches: { '[data-fmess-ui="info"]': { getAttribute: (k) => (k === 'aria-expanded' ? 'false' : null) } },
  });
  dispatchDoc('click', { isTrusted: false, target: infoBtn });
  assert.equal(mediaRestore.getState().startCount, 0, 'untrusted click ignored');

  // Trusted click on info button wakes media (not fts)
  setDetailsOpen(false);
  dispatchDoc('click', { isTrusted: true, target: infoBtn });
  assert.equal(mediaRestore.getState().startCount, 1, 'trusted info click wakes media');
  assert.equal(currentFts.getState().startCount, 0, 'media wake does not wake fts');

  // Trusted focusin on conversation search input wakes fts
  const searchInput = makeFakeElement({
    tagName: 'INPUT',
    attrs: { type: 'search', 'aria-label': 'Search in conversation' },
  });
  dispatchDoc('focusin', { isTrusted: true, target: searchInput });
  assert.equal(currentFts.getState().startCount, 1, 'trusted search focus wakes fts');

  // After 5-minute idle timeout, both auto-pause
  advanceTime(RESTORE_SYNC_WAKE_MS);
  assert.equal(currentFts.getState().keepWhileLoop, false, 'fts auto-pauses after 5 minutes');
  assert.equal(mediaRestore.getState().keepWhileLoop, false, 'media auto-pauses after 5 minutes');
}

// 7. Timed wake renewal throttle (10s) and predicate helpers
{
  let now = 0;
  let nextId = 1;
  let scheduled = 0;
  let cancelled = 0;
  const timers = new Map();
  let wakes = 0;
  let pauses = 0;

  const wake = createTimedWake(
    {
      wake() {
        wakes += 1;
      },
      pause() {
        pauses += 1;
      },
    },
    (fn, ms) => {
      scheduled += 1;
      const id = nextId++;
      timers.set(id, { fn, runAt: now + ms });
      return id;
    },
    (id) => {
      if (timers.delete(id)) cancelled += 1;
    },
    () => now,
  );

  wake(true);
  assert.equal(wakes, 1);
  assert.equal(scheduled, 1);

  // Within 10s throttle window, scroll renewal is suppressed
  now += RESTORE_SYNC_RENEW_THROTTLE_MS - 1;
  wake(true);
  assert.equal(wakes, 1);
  assert.equal(scheduled, 1);

  // At 10s, renewal extends the 5-minute timer
  now += 1;
  wake(true);
  assert.equal(wakes, 2);
  assert.equal(scheduled, 2);
  assert.equal(cancelled, 1);

  // Fire timer at now + 5m
  now += RESTORE_SYNC_WAKE_MS;
  for (const [id, t] of [...timers.entries()]) {
    if (t.runAt <= now) {
      timers.delete(id);
      t.fn();
    }
  }
  assert.equal(pauses, 1);

  // Predicate checks
  assert.equal(
    isConversationSearchInput({ hasAccessibleName: true, insideForm: false, role: 'searchbox', type: 'text' }),
    true,
  );
  assert.equal(
    isConversationSearchInput({ hasAccessibleName: true, insideForm: true, role: 'searchbox', type: 'search' }),
    false,
  );
  assert.equal(
    isConversationSearchInput({ hasAccessibleName: false, insideForm: false, role: null, type: 'search' }),
    false,
  );

  assert.equal(
    isMediaRestoreTrigger({
      ariaExpanded: null,
      insideComposer: false,
      insideDetails: true,
      insideLog: false,
      insideMain: false,
      isInteractive: true,
      isTextInput: false,
    }),
    true,
  );
  assert.equal(
    isMediaRestoreTrigger({
      ariaExpanded: 'false',
      insideComposer: false,
      insideDetails: false,
      insideLog: false,
      insideMain: true,
      isInteractive: true,
      isTextInput: false,
    }),
    true,
  );
  assert.equal(
    isMediaRestoreTrigger({
      ariaExpanded: 'false',
      insideComposer: true,
      insideDetails: false,
      insideLog: false,
      insideMain: true,
      isInteractive: true,
      isTextInput: false,
    }),
    false,
  );
  assert.equal(
    isMediaRestoreTrigger({
      ariaExpanded: null,
      insideComposer: false,
      insideDetails: true,
      insideLog: false,
      insideMain: false,
      isInteractive: true,
      isTextInput: true,
    }),
    false,
  );
  assert.equal(opensConversationInfo('false', false), true);
  assert.equal(opensConversationInfo('true', true), false);
  assert.equal(opensConversationInfo(null, false), true);
  assert.equal(opensConversationInfo(null, true), false);

  // Minimal DOM stub safety (no addEventListener)
  assert.doesNotThrow(() => installRestoreSyncWakeListeners({}, () => {}, () => {}));
}

console.log('chrome-and-wasm tests: 7/7 passed');
