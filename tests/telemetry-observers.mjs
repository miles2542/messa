// Verifies Facebook telemetry/observer no-op interception and the
// PerformanceResourceTiming 50-entry buffer cap. `node tests/telemetry-observers.mjs`
import assert from 'node:assert/strict';
import { installFacebookModules } from '../src-tauri/src/inject/facebook/modules.ts';
import {
  installResourceTimingBufferCap,
  patchTelemetryExports,
  RESOURCE_TIMING_BUFFER_CAP,
  TELEMETRY_MODULE_NAMES,
} from '../src-tauri/src/inject/facebook/telemetry.ts';
import { createRuntime } from '../src-tauri/src/inject/runtime.ts';

function makeRuntimeEnv(debug = false) {
  const loc = { pathname: '/messages/', href: 'https://www.facebook.com/messages/' };
  const recordedSizes = [];
  let clearCalls = 0;
  const listeners = new Map();
  const perf = {
    now: () => Date.now(),
    setResourceTimingBufferSize(size) {
      recordedSizes.push(size);
    },
    clearResourceTimings() {
      clearCalls += 1;
    },
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
  };
  const win = {
    __fmessDebug: debug,
    location: loc,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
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
  };
  const rt = createRuntime({ win, doc, nav: { userAgent: '' }, perf, loc });
  installFacebookModules(rt, {
    showPinnedChats: false,
    wrapSoundPlayer: () => false,
    onRecover: () => {},
    onDesktopNotificationsModule: () => {},
    letMessengerTell: async () => true,
    noteSender: async () => {},
    wrapPinnedThreadListFactory: (f) => f,
  });
  const factories = new Map();
  win.__d = (name, _deps, factory) => {
    factories.set(name, factory);
  };
  return { win, rt, perf, factories, recordedSizes, getClearCalls: () => clearCalls, listeners };
}

// 1. ESM default exports (Banzai, TimeSpentImmediateActiveSecondsLogger) + arity preservation
{
  const { win, factories } = makeRuntimeEnv(true);
  let postCalls = 0;
  win.__d('Banzai', [], function (_g, _r, _id, _in, _rl, _m, _e) {
    _e.default = {
      post: () => {
        postCalls += 1;
        return 'sent';
      },
      isEnabled: () => true,
    };
  });
  const factory = factories.get('Banzai');
  assert.equal(factory.length, 7, 'Banzai factory arity preserved');
  const mod = { exports: {} };
  factory(null, null, null, null, null, mod, mod.exports);
  assert.equal(mod.exports.default.post('route', {}), undefined);
  assert.equal(postCalls, 0);
  assert.equal(mod.exports.default.isEnabled(), true, 'sibling non-telemetry method preserved');
  assert.ok(win.__fmessTelemetryPatched.includes('Banzai'));

  let activeCalls = 0;
  win.__d('TimeSpentImmediateActiveSecondsLogger', [], function (_g, _r, _id, _in, _m, _e) {
    _e.default = {
      maybeReportActiveSecond: () => {
        activeCalls += 1;
      },
    };
  });
  const tsMod = { exports: {} };
  factories.get('TimeSpentImmediateActiveSecondsLogger')(null, null, null, null, tsMod, tsMod.exports);
  assert.equal(tsMod.exports.default.maybeReportActiveSecond(), undefined);
  assert.equal(activeCalls, 0);
}

// 2. ESM named exports (ODS, TimeSpentImmediateActiveSecondsLoggerComet, trackers)
{
  const { win, factories } = makeRuntimeEnv(false);
  let calls = 0;
  win.__d('ODS', [], function (_a, _b, _c, _d, mod, exp) {
    exp.bumpEntityKey = () => {
      calls += 1;
    };
    exp.bumpFraction = () => {
      calls += 1;
    };
    exp.flush = () => {
      calls += 1;
    };
    exp.setEntitySample = () => {
      calls += 1;
    };
    mod.exports = exp;
  });
  const mod = { exports: {} };
  factories.get('ODS')(null, null, null, null, mod, mod.exports);
  assert.equal(mod.exports.bumpEntityKey(1, 'k', 'v'), undefined);
  assert.equal(mod.exports.bumpFraction(1, 'k', 'v', 1, 2), undefined);
  assert.equal(mod.exports.flush(), undefined);
  assert.equal(mod.exports.setEntitySample(1, 'k', 1), undefined);
  assert.equal(calls, 0);
  assert.equal(win.__fmessTelemetryPatched, undefined, 'no debug bag when __fmessDebug is false');

  for (const name of ['DOMMutationTracker', 'ImageMutationTracker', 'ScrollPerfTracker']) {
    let initCalls = 0;
    win.__d(name, [], function (_a, _b, _c, _d, m, e) {
      e.init = () => {
        initCalls += 1;
      };
      m.exports = e;
    });
    const m = { exports: {} };
    factories.get(name)(null, null, null, null, m, m.exports);
    assert.equal(m.exports.init(), undefined);
    assert.equal(initCalls, 0);
  }
}

// 3. CJS module (BanzaiLazyQueue): queuePost -> undefined, flushQueue -> fresh []
{
  const { win, factories } = makeRuntimeEnv();
  let queueCalls = 0;
  win.__d('BanzaiLazyQueue', [], function (_a, _b, _c, _d, mod, exp) {
    mod.exports = {
      queuePost: () => {
        queueCalls += 1;
      },
      flushQueue: () => {
        queueCalls += 1;
        return ['real'];
      },
    };
    return exp;
  });
  const mod = { exports: {} };
  factories.get('BanzaiLazyQueue')(null, null, null, null, mod, mod.exports);
  assert.equal(mod.exports.queuePost('r', {}), undefined);
  const a = mod.exports.flushQueue();
  const b = mod.exports.flushQueue();
  assert.deepEqual(a, []);
  assert.deepEqual(b, []);
  assert.notEqual(a, b, 'flushQueue returns a fresh array per call');
  assert.equal(queueCalls, 0);
}

// 4. FalcoLoggerInternal.create wraps every returned logger's log* methods
{
  const { win, factories } = makeRuntimeEnv();
  let logCalls = 0;
  win.__d('FalcoLoggerInternal', [], function (_a, _b, _c, _d, mod, exp) {
    exp.create = (name) => ({
      name,
      log: () => {
        logCalls += 1;
      },
      logAsync: () => {
        logCalls += 1;
      },
      logCritical: () => {
        logCalls += 1;
      },
      logImmediately: () => {
        logCalls += 1;
      },
    });
    mod.exports = exp;
  });
  const mod = { exports: {} };
  factories.get('FalcoLoggerInternal')(null, null, null, null, mod, mod.exports);
  const logger = mod.exports.create('test_event');
  assert.equal(logger.name, 'test_event');
  assert.equal(logger.log(() => ({})), undefined);
  assert.equal(logger.logAsync(() => ({})), undefined);
  assert.equal(logger.logCritical(() => ({})), undefined);
  assert.equal(logger.logImmediately(() => ({})), undefined);
  assert.equal(logCalls, 0);
}

// 5. Class prototype (RSTWebWorkerClientMainThreadImpl) covers subclasses & instances
{
  const { win, factories } = makeRuntimeEnv();
  let starts = 0;
  win.__d('RSTWebWorkerClientMainThreadImpl', [], function (_a, _b, _c, _d, mod, exp) {
    class RSTClient {
      startRSTFromMainThread() {
        starts += 1;
        return 'worker';
      }
      startRSTAfterPageLoadFromMainThread() {
        starts += 1;
        return 'worker-after-load';
      }
    }
    exp.default = RSTClient;
    mod.exports = exp;
  });
  const mod = { exports: {} };
  factories.get('RSTWebWorkerClientMainThreadImpl')(null, null, null, null, mod, mod.exports);
  const inst = new mod.exports.default();
  assert.equal(inst.startRSTFromMainThread(), undefined);
  assert.equal(inst.startRSTAfterPageLoadFromMainThread(), undefined);
  assert.equal(starts, 0);
}

// 6. Class instance singleton (ResponsiveTrackerMainThread) preserves state and sibling methods
{
  const { win, factories } = makeRuntimeEnv();
  let calls = 0;
  win.__d('ResponsiveTrackerMainThread', [], function (_a, _b, _c, _d, mod, exp) {
    class Tracker {
      constructor() {
        this.$1 = { active: true };
      }
      init() {
        calls += 1;
      }
      postEvent() {
        calls += 1;
      }
      postEventLightweight() {
        calls += 1;
      }
      start() {
        calls += 1;
      }
      getState() {
        return this.$1;
      }
    }
    exp.default = new Tracker();
    mod.exports = exp;
  });
  const mod = { exports: {} };
  factories.get('ResponsiveTrackerMainThread')(null, null, null, null, mod, mod.exports);
  assert.equal(mod.exports.default.init(), undefined);
  assert.equal(mod.exports.default.postEvent('e'), undefined);
  assert.equal(mod.exports.default.postEventLightweight('e'), undefined);
  assert.equal(mod.exports.default.start(), undefined);
  assert.equal(calls, 0);
  assert.deepEqual(mod.exports.default.getState(), { active: true });
}

// 7. Frozen hyperionAutoLogging.AutoLogging preserves original receiver & survives Object.freeze
{
  const { win, factories } = makeRuntimeEnv();
  let initCalls = 0;
  let observedReceiver = null;
  let originalAutoLogging = null;

  win.__d('hyperionAutoLogging', [], function (_a, _b, _c, _d, mod, exp) {
    const opts = { surface: 'inbox' };
    originalAutoLogging = Object.freeze({
      init() {
        initCalls += 1;
        return true;
      },
      initSurfaces() {
        initCalls += 1;
        return true;
      },
      getInitOptions() {
        observedReceiver = this;
        return opts;
      },
    });
    exp.AutoLogging = originalAutoLogging;
    mod.exports = exp;
  });

  const mod = { exports: {} };
  factories.get('hyperionAutoLogging')(null, null, null, null, mod, mod.exports);
  const patched = mod.exports.AutoLogging;
  assert.notEqual(patched, originalAutoLogging, 'frozen AutoLogging replaced with receiver-preserving proxy');
  assert.equal(patched.init(), false);
  assert.equal(patched.initSurfaces(), false);
  assert.equal(initCalls, 0);
  assert.deepEqual(patched.getInitOptions(), { surface: 'inbox' });
  assert.equal(observedReceiver, originalAutoLogging, 'sibling method runs with original target receiver');
  assert.equal(Object.isExtensible(patched), false, 'non-extensible shadow preserved');
  assert.doesNotThrow(() => Object.freeze(patched), 'loader freezing shadow proxy succeeds');
}

// 8. TypingPerfMetric object/class vs raw function export + TypingPerfTracker
{
  const { win, factories } = makeRuntimeEnv();
  let metricCalls = 0;
  win.__d('TypingPerfMetric', [], function (_a, _b, _c, _d, mod, exp) {
    exp.init = () => {
      metricCalls += 1;
    };
    exp.track = () => {
      metricCalls += 1;
    };
    exp.start = () => {
      metricCalls += 1;
    };
    exp.measure = () => {
      metricCalls += 1;
    };
    mod.exports = exp;
  });
  const objMod = { exports: {} };
  factories.get('TypingPerfMetric')(null, null, null, null, objMod, objMod.exports);
  for (const method of ['init', 'track', 'start', 'measure']) {
    const cleanup = objMod.exports[method]();
    assert.equal(typeof cleanup, 'function', `TypingPerfMetric.${method} returns noop cleanup`);
    assert.doesNotThrow(() => cleanup());
  }
  assert.equal(metricCalls, 0);

  // Raw function export must remain untouched
  const rawFn = function typingPerfRaw(el) {
    return el;
  };
  const rawMod = { exports: { default: rawFn } };
  patchTelemetryExports('TypingPerfMetric', undefined, [rawMod, rawMod.exports]);
  assert.equal(rawMod.exports.default, rawFn, 'raw function export left intact');
  assert.equal(rawMod.exports.default('ok'), 'ok');

  // TypingPerfTracker
  let trackerCalls = 0;
  win.__d('TypingPerfTracker', [], function (_a, _b, _c, _d, mod, exp) {
    exp.init = () => {
      trackerCalls += 1;
    };
    exp.trackTypingPerf = () => {
      trackerCalls += 1;
      return () => {};
    };
    exp.unregisterTypingPerf = () => {
      trackerCalls += 1;
    };
    mod.exports = exp;
  });
  const tMod = { exports: {} };
  factories.get('TypingPerfTracker')(null, null, null, null, tMod, tMod.exports);
  assert.equal(tMod.exports.init(), undefined);
  const stop = tMod.exports.trackTypingPerf();
  assert.equal(typeof stop, 'function');
  assert.doesNotThrow(() => stop());
  assert.equal(tMod.exports.unregisterTypingPerf(), undefined);
  assert.equal(trackerCalls, 0);
}

// 9. ZenonLSLogsUploader async methods resolve cleanly
{
  const { win, factories } = makeRuntimeEnv();
  let uploadCalls = 0;
  const methods = [
    'logCallStartEvents',
    'uploadLogs',
    'uploadLSLogs',
    'uploadPendingLogs',
    'maybeUploadLogs',
    'upload',
    'startUploadingLogs',
  ];
  win.__d('ZenonLSLogsUploader', [], function (_a, _b, _c, _d, mod, exp) {
    for (const m of methods) {
      exp[m] = async () => {
        uploadCalls += 1;
        return 'uploaded';
      };
    }
    mod.exports = exp;
  });
  const mod = { exports: {} };
  factories.get('ZenonLSLogsUploader')(null, null, null, null, mod, mod.exports);
  for (const m of methods) {
    const p = mod.exports[m]();
    assert.ok(p instanceof Promise, `ZenonLSLogsUploader.${m} returns a Promise`);
    assert.equal(await p, undefined);
  }
  assert.equal(uploadCalls, 0);
}

// 10. Fail-open on throwing getters, frozen exports, untouched dependency arguments, and safety boundary
{
  const dep = { post: () => 'dep-post', init: () => 'dep-init' };
  const throwingExports = {};
  Object.defineProperty(throwingExports, 'post', {
    get() {
      throw new Error('getter exploded');
    },
  });
  Object.defineProperty(throwingExports, 'default', {
    get() {
      throw new Error('default exploded');
    },
  });
  assert.doesNotThrow(() => {
    patchTelemetryExports('Banzai', undefined, [dep, null, null, { exports: throwingExports }, throwingExports]);
  });
  assert.equal(dep.post(), 'dep-post', 'dependency arg in factoryArgs.slice(0, -2) untouched');

  const frozenExports = Object.freeze({ post: () => 'frozen' });
  assert.doesNotThrow(() => {
    patchTelemetryExports('Banzai', undefined, [{ exports: frozenExports }, frozenExports]);
  });
  assert.equal(frozenExports.post(), 'frozen');

  for (const protectedMod of [
    'MAWExternalLinkUtil',
    'LSDatabaseSingleton',
    'ReStoreVaulting',
    'RTWebCallController',
    'ZenonMediaStream',
    'CurrentUserInitialData',
    'SoundPlayer',
    'MWDesktopNotifications',
  ]) {
    assert.equal(TELEMETRY_MODULE_NAMES.has(protectedMod), false, `${protectedMod} must never be in telemetry list`);
  }
}

// 11. installResourceTimingBufferCap: initial cap + clear, clamping, WebIDL -1, deferred full clear, fail-open
{
  const recorded = [];
  let clearCount = 0;
  const listeners = new Map();
  const scheduled = [];

  class FakePerformance {
    setResourceTimingBufferSize(size) {
      recorded.push({ receiver: this, size });
    }
    clearResourceTimings() {
      clearCount += 1;
    }
    addEventListener(type, listener) {
      listeners.set(type, listener);
    }
  }

  const perf = new FakePerformance();
  installResourceTimingBufferCap(perf, (fn) => {
    scheduled.push(fn);
  });

  assert.deepEqual(recorded, [{ receiver: perf, size: RESOURCE_TIMING_BUFFER_CAP }]);
  assert.equal(clearCount, 1, 'clears existing entries on install');

  // Clamp large raise
  perf.setResourceTimingBufferSize(5000);
  assert.deepEqual(recorded.at(-1), { receiver: perf, size: RESOURCE_TIMING_BUFFER_CAP });

  // Preserve smaller size
  perf.setResourceTimingBufferSize(20);
  assert.deepEqual(recorded.at(-1), { receiver: perf, size: 20 });

  // Negative -1 wraps via WebIDL unsigned long (>>> 0 -> 4294967295) and clamps to 50
  perf.setResourceTimingBufferSize(-1);
  assert.deepEqual(recorded.at(-1), { receiver: perf, size: RESOURCE_TIMING_BUFFER_CAP });

  // Other receiver passes through unclamped
  const other = new FakePerformance();
  other.setResourceTimingBufferSize(999);
  assert.deepEqual(recorded.at(-1), { receiver: other, size: 999 });

  // Trusted resourcetimingbufferfull deduplicates deferred clears; untrusted is ignored
  const onFull = listeners.get('resourcetimingbufferfull');
  assert.equal(typeof onFull, 'function');
  onFull({ isTrusted: false });
  assert.equal(scheduled.length, 0, 'untrusted event ignored');

  onFull({ isTrusted: true });
  onFull({ isTrusted: true });
  assert.equal(scheduled.length, 1, 'duplicate full events deduplicated');
  assert.equal(clearCount, 1, 'clear is deferred, not synchronous');
  scheduled.shift()();
  assert.equal(clearCount, 2, 'deferred clear executed');

  // Explicit size 0 suppresses pointless clearing
  perf.setResourceTimingBufferSize(0);
  assert.deepEqual(recorded.at(-1), { receiver: perf, size: 0 });
  onFull({ isTrusted: true });
  assert.equal(scheduled.length, 0);

  // Own setter patched even when prototype also defines one
  const ownSizes = [];
  const protoSizes = [];
  class ProtoPerf {
    setResourceTimingBufferSize(size) {
      protoSizes.push(size);
    }
  }
  const ownPerf = new ProtoPerf();
  ownPerf.setResourceTimingBufferSize = (size) => {
    ownSizes.push(size);
  };
  installResourceTimingBufferCap(ownPerf);
  assert.deepEqual(ownSizes, [RESOURCE_TIMING_BUFFER_CAP]);
  ownPerf.setResourceTimingBufferSize(10_000);
  assert.deepEqual(ownSizes, [RESOURCE_TIMING_BUFFER_CAP, RESOURCE_TIMING_BUFFER_CAP]);
  assert.deepEqual(protoSizes, []);

  // Fail-open on null/undefined and throwing APIs
  assert.doesNotThrow(() => installResourceTimingBufferCap(null));
  assert.doesNotThrow(() => installResourceTimingBufferCap(undefined));
  assert.doesNotThrow(() =>
    installResourceTimingBufferCap({
      setResourceTimingBufferSize() {
        throw new Error('unsupported');
      },
      clearResourceTimings() {
        throw new Error('unsupported');
      },
      addEventListener() {
        throw new Error('unsupported');
      },
    }),
  );
}

console.log('PASS telemetry-observers (11/11)');
