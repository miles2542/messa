// Verifies dead-chrome stubbing, Media WASM prewarm deferral, and idle
// FTS/media restore coordination inside real WebView2.
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

// 1. Dead-chrome full stub (ESM flags 106 & 234): deps cleared, original never runs, renders null
let navOriginalRan = 0;
window.__d(
  'CometAppLoggedInNavigation.react',
  ['UnusedNavDepA', 'UnusedNavDepB'],
  function (_g, _r, _rd, _rl, _m, exports) {
    navOriginalRan += 1;
    exports.default = () => 'real-nav';
  },
  106,
);
const navMod = window.require('CometAppLoggedInNavigation.react');
assert(navOriginalRan === 0, 'CometAppLoggedInNavigation original factory should not run');
assert(typeof navMod?.default === 'function' && navMod.default() === null, 'nav default stub should return null');

let upsellOriginalRan = 0;
window.__d(
  'MWMessageSearchEBRestoreUpsell.react',
  ['UnusedUpsellDep'],
  function (_g, _r, _rd, _rl, _m, exports) {
    upsellOriginalRan += 1;
    exports.default = () => 'real-upsell';
  },
  234,
);
const upsellMod = window.require('MWMessageSearchEBRestoreUpsell.react');
assert(upsellOriginalRan === 0, 'MWMessageSearchEBRestoreUpsell original factory should not run');
assert(typeof upsellMod?.default === 'function' && upsellMod.default() === null, 'upsell default stub should return null');

// 2. MWThreadListQP.react wrapped: MWThreadListQPQuery preserved, MWThreadListQP returns null
const sentinelQuery = { operationName: 'MWThreadListQPQuery' };
let qpOriginalRan = 0;
window.__d(
  'MWThreadListQP.react',
  [],
  function (_g, _r, _rd, _rl, _m, exports) {
    exports.MWThreadListQPQuery = sentinelQuery;
    exports.MWThreadListQP = () => {
      qpOriginalRan += 1;
      return 'real-qp';
    };
  },
  106,
);
const qpMod = window.require('MWThreadListQP.react');
assert(qpMod?.MWThreadListQPQuery === sentinelQuery, 'MWThreadListQPQuery must be preserved');
assert(typeof qpMod?.MWThreadListQP === 'function' && qpMod.MWThreadListQP() === null, 'MWThreadListQP must render null');
assert(qpOriginalRan === 0, 'MWThreadListQP component body should not run');

// 3. WAMediaWasmWorkerClient: prewarm deferred, real worker methods intact
let prewarmRan = 0;
let thumbRan = 0;
window.__d(
  'WAMediaWasmWorkerClient',
  [],
  function (_g, _r, _rd, _rl, _m, exports) {
    exports.prewarmMediaWasmWorker = () => {
      prewarmRan += 1;
      return Promise.resolve('warmed');
    };
    exports.generateImageThumbnailInWorker = (id) => {
      thumbRan += 1;
      return `thumb:${id}`;
    };
  },
  106,
);
const wasmMod = window.require('WAMediaWasmWorkerClient');
await wasmMod.prewarmMediaWasmWorker();
const thumbOut = wasmMod.generateImageThumbnailInWorker('a1');
assert(prewarmRan === 0, 'prewarmMediaWasmWorker must be deferred');
assert(thumbRan === 1 && thumbOut === 'thumb:a1', 'generateImageThumbnailInWorker must stay intact');

// 4. MAWFTSRestoreSync: paused at idle, wakes media on trusted click of [data-fmess-ui="info"]
const makeRestore = () => {
  const state = { keep: true, started: true, loopCount: 0 };
  return {
    state,
    obj: {
      setKeepWhileLoop_FOR_TESTING_ONLY(v) {
        state.keep = v;
      },
      setIsStarted(v) {
        state.started = v;
      },
      startSyncingLoop() {
        state.loopCount += 1;
        return Promise.resolve();
      },
    },
  };
};
const fts = makeRestore();
const media = makeRestore();
window.__d(
  'MAWFTSRestoreSync',
  [],
  function (_g, _r, _rd, _rl, _m, exports) {
    exports.getFTSRestoreSync = () => fts.obj;
    exports.getMediaRestoreSync = () => media.obj;
  },
  106,
);
const restoreMod = window.require('MAWFTSRestoreSync');
await restoreMod.getFTSRestoreSync().startSyncingLoop();
await restoreMod.getMediaRestoreSync().startSyncingLoop();
assert(fts.state.keep === false && fts.state.loopCount === 0, 'FTS restore must stay paused at idle');
assert(media.state.keep === false && media.state.loopCount === 0, 'media restore must stay paused at idle');

// Click an interactive non-text control inside the details pane with real trusted CDP input to wake media restore
const detailsPane = document.querySelector('[data-fmess-ui="details"], [role="complementary"]');
assert(Boolean(detailsPane), 'fixture should expose details pane');
const detailsBtn = [...detailsPane.querySelectorAll('button, [role="button"]')].find(
  (el) => !el.closest('[data-fmess-ui="details-search"]') && el.getBoundingClientRect().width > 0,
);
assert(Boolean(detailsBtn), 'fixture details pane should have a visible interactive button');
const r = detailsBtn.getBoundingClientRect();
await window.__messaTest.click(r.left + r.width / 2, r.top + r.height / 2);
await window.__messaTest.sleep(100);
assert(media.state.keep === true && media.state.loopCount >= 1, 'trusted details click must wake media restore');
assert(fts.state.keep === false && fts.state.loopCount === 0, 'media wake must not wake FTS restore');

// Click [data-fmess-ui="details-search"] with real trusted CDP input to wake FTS restore
const detailsSearchBtn = detailsPane.querySelector('[data-fmess-ui="details-search"]');
if (detailsSearchBtn && detailsSearchBtn.getBoundingClientRect().width > 0) {
  const rs = detailsSearchBtn.getBoundingClientRect();
  await window.__messaTest.click(rs.left + rs.width / 2, rs.top + rs.height / 2);
  await window.__messaTest.sleep(100);
  assert(fts.state.keep === true && fts.state.loopCount >= 1, 'trusted details-search click must wake FTS restore');
}

return {
  ok: true,
  navStubbed: true,
  upsellStubbed: true,
  qpQueryPreserved: true,
  prewarmDeferred: prewarmRan === 0,
  mediaWokeCount: media.state.loopCount,
  ftsLoopCount: fts.state.loopCount,
};
