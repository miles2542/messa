import type { Runtime } from '../runtime.ts';
import { ATTR_CHATS, ATTR_DARK, ATTR_MEDIA } from '../theme/contract.ts';

export type RgbColor = readonly [number, number, number];

export interface TitlebarHandle {
  sync: () => void;
}

const FALLBACK_DARK: RgbColor = [28, 28, 29];
const FALLBACK_LIGHT: RgbColor = [255, 255, 255];
const MEDIA_DARK: RgbColor = [0, 0, 0];

/**
 * Parses an opaque CSS `#hex` or `rgb()/rgba()` color string into `[r, g, b]`.
 * Returns `null` for transparent/translucent values (alpha < 0.95) or unparsed formats.
 */
export function parseCssRgb(raw: string | null | undefined): RgbColor | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;

  const hex = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const digits = hex[1]!;
    if (digits.length === 3) {
      return [
        parseInt(digits[0]! + digits[0]!, 16),
        parseInt(digits[1]! + digits[1]!, 16),
        parseInt(digits[2]! + digits[2]!, 16),
      ];
    }
    return [
      parseInt(digits.slice(0, 2), 16),
      parseInt(digits.slice(2, 4), 16),
      parseInt(digits.slice(4, 6), 16),
    ];
  }

  const rgb = s.match(
    /^rgba?\(\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})(?:\s*[,/]\s*([0-9.]+)(%?))?\s*\)$/i,
  );
  if (!rgb) return null;
  if (rgb[4] !== undefined) {
    let alpha = Number(rgb[4]);
    if (rgb[5] === '%') alpha /= 100;
    if (!Number.isFinite(alpha) || alpha < 0.95) return null;
  }
  const r = Number(rgb[1]);
  const g = Number(rgb[2]);
  const b = Number(rgb[3]);
  if (r > 255 || g > 255 || b > 255) return null;
  return [r, g, b];
}

export function resolveTitlebarRgb(doc: Document, win: Window): RgbColor {
  const root = doc.documentElement;
  if (root?.hasAttribute(ATTR_MEDIA)) return MEDIA_DARK;

  const getStyle = typeof win.getComputedStyle === 'function' ? win.getComputedStyle.bind(win) : null;
  if (getStyle && root) {
    const rootStyle = getStyle(root);
    const custom = parseCssRgb(rootStyle.getPropertyValue('--fmess-titlebar-bg'));
    if (custom) return custom;

    if (doc.body) {
      const bodyBg = parseCssRgb(getStyle(doc.body).backgroundColor);
      if (bodyBg) return bodyBg;
    }

    const rootBg = parseCssRgb(rootStyle.backgroundColor);
    if (rootBg) return rootBg;

    const surfaceVar = parseCssRgb(rootStyle.getPropertyValue('--surface-background'));
    if (surfaceVar) return surfaceVar;
  }

  const dark = root?.hasAttribute(ATTR_DARK) ?? Boolean(win.__fmessDark);
  return dark ? FALLBACK_DARK : FALLBACK_LIGHT;
}

export function installTitlebar(rt: Runtime): TitlebarHandle {
  const { win, doc } = rt;
  let lastKey = '';
  let frame = 0;

  const apply = (): void => {
    frame = 0;
    const [r, g, b] = resolveTitlebarRgb(doc, win);
    const key = `${r},${g},${b}`;
    if (key === lastKey) return;
    lastKey = key;
    rt.invoke('set_window_chrome', { r, g, b }).catch(() => {});
  };

  const sync = (): void => {
    if (frame) return;
    frame = rt.requestAnimationFrame(apply);
  };

  rt.withRoot((root) => {
    sync();
    const ObserverCtor =
      (win as unknown as { MutationObserver?: typeof MutationObserver }).MutationObserver ??
      (typeof MutationObserver === 'function' ? MutationObserver : undefined);
    if (ObserverCtor) {
      new ObserverCtor(sync).observe(root, {
        attributes: true,
        attributeFilter: ['class', ATTR_DARK, ATTR_MEDIA, ATTR_CHATS],
      });
    }
  });

  win.addEventListener('load', sync);
  if (typeof win.matchMedia === 'function') {
    win.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', sync);
  }

  return { sync };
}
