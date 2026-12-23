const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};
const sendInput = async (steps) => {
  const prev = window.__fmessInputDone || 0;
  window.__fmessInputError = null;
  window.__fmessInputRequest = steps;
  const deadline = Date.now() + 8000;
  while ((window.__fmessInputDone || 0) === prev) {
    if (Date.now() > deadline) throw new Error('CDP input timed out');
    await sleep(40);
  }
  if (window.__fmessInputError) throw new Error(String(window.__fmessInputError));
};
const parseTransform = (el) => {
  const m = (el?.style?.transform || '').match(
    /translate(?:3d)?\(([-\d.]+)px,\s*([-\d.]+)px(?:,\s*0px)?\)\s*scale\(([-\d.]+)\)/,
  );
  if (!m) return { tx: 0, ty: 0, scale: 1, raw: el?.style?.transform || '' };
  return { tx: Number(m[1]), ty: Number(m[2]), scale: Number(m[3]), raw: el.style.transform };
};

const inlineImg = document.querySelector('[role="log"] img.fx-inline-photo');
assert(inlineImg, 'inline image missing from [role="log"]');
const imgRect = inlineImg.getBoundingClientRect();
await sendInput([{ click: [Math.round(imgRect.left + imgRect.width / 2), Math.round(imgRect.top + imgRect.height / 2)] }]);

// Wait for viewer overlay + wheel listener attachment (driven by dialog portal observer).
let photo = null;
for (let i = 0; i < 30; i += 1) {
  photo = document.querySelector('.fx-viewer-photo');
  if (photo && document.documentElement.hasAttribute('data-fmess-media')) break;
  await sleep(100);
}
assert(photo, 'viewer did not open after clicking inline image');
assert(document.documentElement.hasAttribute('data-fmess-media'), 'data-fmess-media attribute not set');

const rect = photo.getBoundingClientRect();
const cx = Math.round(rect.left + rect.width / 2);
const cy = Math.round(rect.top + rect.height / 2);

// Real CDP Ctrl+wheel zoom in (modifiers: ['ctrl']).
await sendInput([
  { wheel: [cx, cy], deltaX: 0, deltaY: -240, modifiers: ['ctrl'] },
  { wheel: [cx, cy], deltaX: 0, deltaY: -240, modifiers: ['ctrl'] },
]);
await sleep(150);
const t0 = parseTransform(photo);
assert(t0.scale > 1.05, `expected scale > 1.05 after Ctrl+wheel, got ${t0.scale} (${t0.raw})`);

// Real CDP Shift+wheel with deltaX=0, deltaY=120 must pan horizontally (tx1 !== tx0, ty1 === ty0).
await sendInput([{ wheel: [cx, cy], deltaX: 0, deltaY: 120, modifiers: ['shift'] }]);
await sleep(150);
const t1 = parseTransform(photo);
assert(t1.tx !== t0.tx, `expected Shift+wheel horizontal pan (tx1 !== tx0), got tx0=${t0.tx}, tx1=${t1.tx}`);
assert(t1.ty === t0.ty, `expected Shift+wheel vertical offset unchanged (ty1 === ty0), got ty0=${t0.ty}, ty1=${t1.ty}`);

// First Escape unzooms; second Escape closes viewer.
await sendInput([{ key: 'Escape' }]);
await sleep(250);
assert(document.querySelector('.fx-viewer-photo'), 'first Escape should unzoom rather than close viewer');
const afterUnzoom = parseTransform(photo);
assert(afterUnzoom.scale === 1, `expected scale=1 after first Escape, got ${afterUnzoom.scale}`);

await sendInput([{ key: 'Escape' }]);
await sleep(250);
assert(!document.querySelector('.fx-viewer-photo'), 'second Escape did not close viewer');

return {
  scale: t0.scale,
  tx0: t0.tx,
  ty0: t0.ty,
  tx1: t1.tx,
  ty1: t1.ty,
  unzoomedScale: afterUnzoom.scale,
  viewerClosed: true,
};
