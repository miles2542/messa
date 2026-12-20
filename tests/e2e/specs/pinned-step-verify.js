const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

const flag = sessionStorage.getItem('fmess.showPinnedChats');
assert(flag === '1', `expected sessionStorage['fmess.showPinnedChats'] === '1', got ${JSON.stringify(flag)}`);

// Wait for pinned rows and splash dismissal to settle.
let trace = window.__messaPaintTrace || null;
for (let i = 0; i < 60; i += 1) {
  trace = window.__messaPaintTrace || null;
  const pinnedCount = document.querySelectorAll('[data-fmess-pinned-row]').length;
  if (pinnedCount >= 3 && trace && trace.firstPinnedRow !== null && trace.splashDone !== null) break;
  await sleep(100);
}

const pinnedRows = [...document.querySelectorAll('[data-fmess-ui="pinned-chats"] [data-fmess-pinned-row]')];
const pinnedOrder = pinnedRows.map((el) => el.getAttribute('data-fmess-thread-id'));
const pinnedSources = pinnedRows.map((el) => ({
  id: el.getAttribute('data-fmess-thread-id'),
  source: el.getAttribute('data-fmess-pinned-row'),
}));
const expectedOrder = ['200003', '200002', '200001'];
assert(
  JSON.stringify(pinnedOrder) === JSON.stringify(expectedOrder),
  `expected custom local.order ${JSON.stringify(expectedOrder)}, got ${JSON.stringify(pinnedOrder)}`,
);

// Verify pinned IDs are filtered out of the chronological list below.
const chronoIds = [...document.querySelectorAll('[data-fx-chrono] [role="row"]')].map((el) =>
  el.getAttribute('data-fmess-thread-id'),
);
for (const id of expectedOrder) {
  assert(!chronoIds.includes(id), `pinned thread ${id} leaked into chronological list: ${JSON.stringify(chronoIds)}`);
}

// Verify #87 paint-before-splash guarantee.
assert(trace, 'missing window.__messaPaintTrace (did --observe-paint run?)');
assert(trace.firstPinnedRow !== null, 'firstPinnedRow timestamp missing');
assert(trace.splashDone !== null, 'splashDone timestamp missing');
assert(
  trace.firstPinnedRow <= trace.splashDone,
  `expected firstPinnedRow (${trace.firstPinnedRow}) <= splashDone (${trace.splashDone})`,
);

return {
  sessionFlag: flag,
  pinnedOrder,
  pinnedSources,
  chronoIds,
  timeOrigin: performance.timeOrigin,
  paintTrace: {
    firstGridRow: trace.firstGridRow,
    firstPinnedGroup: trace.firstPinnedGroup,
    firstPinnedRow: trace.firstPinnedRow,
    splashDone: trace.splashDone,
    splashDonePinnedCount: trace.splashDonePinnedCount,
  },
};
