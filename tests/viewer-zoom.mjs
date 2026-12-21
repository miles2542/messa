// How fast the photo viewer zooms for each way of zooming (createZoomFactorController).
// `node tests/viewer-zoom.mjs`
import { createZoomFactorController } from '../src-tauri/src/inject/features/viewer.ts';

function world() {
  const listeners = {};
  const win = {
    addEventListener: (type, listener) => (listeners[type] ??= []).push(listener),
  };
  const zoomFactor = createZoomFactorController(win);
  const fire = (type, event = {}) => (listeners[type] ?? []).forEach((listener) => listener(event));
  const zoomBy = (deltas, deltaMode = 0) =>
    deltas.reduce((scale, deltaY) => scale * zoomFactor({ deltaY, deltaMode, ctrlKey: true }), 1);
  return { fire, zoomBy };
}

const results = [];
const near = (a, b) => Math.abs(a - b) < 0.01;
const check = (name, ok, detail) => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(detail)}`}`);
const times = (n, value) => Array.from({ length: n }, () => value);

{
  const w = world();
  const scale = w.zoomBy(times(10, -100 * Math.log(1.1)));
  check('a pinch follows the fingers (10 × 1.1 = 2.59)', near(scale, 1.1 ** 10), scale);
}
{
  const w = world();
  w.fire('keydown', { ctrlKey: true });
  const notch = w.zoomBy([-100]);
  check('Ctrl + one wheel notch: about 15%', near(notch, 2 ** 0.2), notch);
  const lines = w.zoomBy([-3], 1);
  check('a notch counted in lines: the same at most', lines <= 2 ** 0.24 + 0.01, lines);
  const fine = w.zoomBy(times(50, -10));
  const coarse = w.zoomBy(times(10, -50));
  check('Ctrl + a scroll zooms by distance, not by events', near(fine, coarse) && near(fine, 2), { fine, coarse });
  w.fire('keyup', { ctrlKey: false });
  const pinch = w.zoomBy([-100 * Math.log(1.2)]);
  check('after Ctrl is let go, a pinch follows the fingers again', near(pinch, 1.2), pinch);
}
{
  const w = world();
  const notch = w.zoomBy([-100]);
  check('a whole notch with no Ctrl key seen is still a wheel', near(notch, 2 ** 0.2), notch);
  w.fire('keydown', { ctrlKey: true });
  w.fire('blur');
  const pinch = w.zoomBy([-100 * Math.log(1.2)]);
  check('leaving the window forgets the Ctrl key', near(pinch, 1.2), pinch);
}
{
  const w = world();
  w.fire('keydown', { ctrlKey: true });
  const out = w.zoomBy([100]);
  check('zooming out is the same step back', near(out, 2 ** -0.2), out);
}
{
  const added = [];
  const removed = [];
  const win = {
    addEventListener: (type, listener) => added.push({ type, listener }),
    removeEventListener: (type, listener) => removed.push({ type, listener }),
  };
  const zoomFactor = createZoomFactorController(win, { lazy: true });
  check('lazy mode attaches zero listeners initially', added.length === 0, added.length);
  zoomFactor.setActive(true);
  const countOn = added.length;
  check('setActive(true) attaches keydown/keyup/mousemove/blur listeners', countOn === 4, added.map((a) => a.type));
  zoomFactor.setActive(false);
  check('setActive(false) removes all 4 listeners', removed.length === countOn, removed.length);
}

console.log(results.join('\n'));
if (results.some((line) => line.startsWith('FAIL'))) process.exit(1);
