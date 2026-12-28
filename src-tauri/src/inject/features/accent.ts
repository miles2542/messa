// Perceptual OKLCH accent-color engine and scoped stylesheet injector for the
// stock Messenger theme. Active only when no built-in/custom theme is selected
// and at least one custom accent hex is configured.
import type { FMessSettings, FMessStockAccentConfig } from '../globals.ts';
import type { Runtime } from '../runtime.ts';
import { ATTR_DARK } from '../theme/contract.ts';

export const ID_ACCENT_STYLE = 'fmess-accent';
export const ATTR_CHAT_THEME = 'data-fmess-chat-theme';

export type AccentMode = 'light' | 'dark';
export type AccentTintIntensity = 'subtle' | 'balanced' | 'vivid';
export type AccentBubbleScope = 'default-chats' | 'all-chats' | 'off';

export type StockAccentConfig = FMessStockAccentConfig;

export interface DerivedModePalette {
  isDefault: boolean;
  isMonochrome: boolean;
  accent: string;
  primaryButtonBg: string;
  primaryButtonPressed: string;
  onSolid: string;
  iconAccent: string;
  unreadDot: string;
  headerButtonColor: string;
  composerButtonColor: string;
  composerPlusInk: string;
  composerCaretColor: string;
  linkText: string;
  toastLink: string;
  focusRing: string;
  selectedRowBg: string;
  deemphasizedBg: string;
  deemphasizedText: string;
  highlightBg: string;
  textHighlight: string;
  reactionPillBg: string;
  reactionPillText: string;
  reactionPillBorder: string;
  bubbleBg: string;
  bubbleGradTop: string;
  bubbleGradBot: string;
  bubbleStops: [string, string, string, string];
  onBubble: string;
  bubbleBorder: string;
  messaOverlayAccent: string;
  messaOverlayText: string;
  messaOverlaySwitchThumb: string;
  settingsAccent: string;
  settingsAccentHover: string;
  settingsAccentSoft: string;
  settingsAccentText: string;
  settingsSwitchThumbOn: string;
}

export interface DerivedAccentTokens {
  light: DerivedModePalette;
  dark: DerivedModePalette;
}

export interface AccentController {
  apply: (config: StockAccentConfig | null | undefined) => void;
  setHasTheme: (hasTheme: boolean) => void;
  scanChatHosts: () => void;
  isActive: () => boolean;
  destroy: () => void;
}

const BASELINES = {
  light: {
    card: '#FFFFFF',
    ringHalo: '#FFFFFF',
    stockBlueLink: '#0064d1',
  },
  dark: {
    card: '#242526',
    ringHalo: '#FFFFFF',
    stockBlueLink: '#5aa7ff',
  },
} as const;

const TINT_PRESETS = {
  subtle: {
    lightRowL: 0.972,
    lightRowC: 0.022,
    lightPillL: 0.95,
    lightPillC: 0.036,
    darkRowA: 0.1,
    darkPillA: 0.16,
    darkMonoRowA: 0.08,
    darkMonoPillA: 0.14,
  },
  balanced: {
    lightRowL: 0.956,
    lightRowC: 0.038,
    lightPillL: 0.928,
    lightPillC: 0.056,
    darkRowA: 0.15,
    darkPillA: 0.22,
    darkMonoRowA: 0.12,
    darkMonoPillA: 0.2,
  },
  vivid: {
    lightRowL: 0.935,
    lightRowC: 0.062,
    lightPillL: 0.9,
    lightPillC: 0.084,
    darkRowA: 0.22,
    darkPillA: 0.3,
    darkMonoRowA: 0.17,
    darkMonoPillA: 0.27,
  },
} as const;

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

export function normalizeHex(hex: string | null | undefined): string | null {
  if (!hex || typeof hex !== 'string') return null;
  const trimmed = hex.trim();
  const shortMatch = trimmed.match(/^#?([0-9a-fA-F]{3})$/);
  if (shortMatch?.[1]) {
    const [r, g, b] = shortMatch[1].toLowerCase();
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  const fullMatch = trimmed.match(/^#?([0-9a-fA-F]{6})$/);
  return fullMatch?.[1] ? `#${fullMatch[1].toLowerCase()}` : null;
}

export function hexToRgb(hex: string): [number, number, number] {
  const h = normalizeHex(hex);
  if (!h) return [0, 0, 0];
  return [
    parseInt(h.slice(1, 3), 16) / 255,
    parseInt(h.slice(3, 5), 16) / 255,
    parseInt(h.slice(5, 7), 16) / 255,
  ];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const toByte = (v: number): string =>
    clamp(Math.round(v * 255), 0, 255)
      .toString(16)
      .padStart(2, '0');
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`;
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToSrgb(c: number): number {
  return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(Math.max(0, c), 1 / 2.4) - 0.055;
}

// Bjorn Ottosson's OKLab conversion matrices
function linearRgbToOklab(r: number, g: number, b: number): [number, number, number] {
  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;
  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);
  return [
    0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_,
  ];
}

function oklabToLinearRgb(L: number, a: number, b: number): [number, number, number] {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

export function hexToOklch(hex: string): [number, number, number] {
  const [r, g, b] = hexToRgb(hex);
  const [L, a, ob] = linearRgbToOklab(srgbToLinear(r), srgbToLinear(g), srgbToLinear(b));
  const C = Math.hypot(a, ob);
  let H = (Math.atan2(ob, a) * 180) / Math.PI;
  if (H < 0) H += 360;
  return [L, C, C < 1e-5 ? 0 : H];
}

function oklchToLinearRgb(L: number, C: number, H: number): [number, number, number] {
  const rad = (H * Math.PI) / 180;
  return oklabToLinearRgb(L, C * Math.cos(rad), C * Math.sin(rad));
}

function inSrgbGamut(lr: number, lg: number, lb: number): boolean {
  const eps = 1e-6;
  return lr >= -eps && lr <= 1 + eps && lg >= -eps && lg <= 1 + eps && lb >= -eps && lb <= 1 + eps;
}

// Hue-preserving gamut clipping via chroma binary search
export function oklchToHex(L: number, C: number, H: number): string {
  const lClamped = clamp(L, 0, 1);
  if (lClamped <= 0) return '#000000';
  if (lClamped >= 1) return '#ffffff';
  const cPos = Math.max(0, C);
  let [lr, lg, lb] = oklchToLinearRgb(lClamped, cPos, H);
  if (!inSrgbGamut(lr, lg, lb)) {
    let lo = 0;
    let hi = cPos;
    for (let i = 0; i < 18; i++) {
      const mid = (lo + hi) * 0.5;
      const [tr, tg, tb] = oklchToLinearRgb(lClamped, mid, H);
      if (inSrgbGamut(tr, tg, tb)) {
        lo = mid;
        lr = tr;
        lg = tg;
        lb = tb;
      } else {
        hi = mid;
      }
    }
  }
  return rgbToHex(
    linearToSrgb(clamp(lr, 0, 1)),
    linearToSrgb(clamp(lg, 0, 1)),
    linearToSrgb(clamp(lb, 0, 1)),
  );
}

export function hexToRgbaString(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  const a = Math.round(alpha * 1000) / 1000;
  return `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${a})`;
}

function parseColorToRgba(str: string): [number, number, number, number] {
  if (!str) return [0, 0, 0, 1];
  const s = str.trim();
  if (s.startsWith('#')) {
    const [r, g, b] = hexToRgb(s);
    return [r, g, b, 1];
  }
  const m = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
  if (m) {
    return [
      Number(m[1]) / 255,
      Number(m[2]) / 255,
      Number(m[3]) / 255,
      m[4] !== undefined ? Number(m[4]) : 1,
    ];
  }
  return [0, 0, 0, 1];
}

export function compositeOverHex(fgColor: string, bgHex: string): string {
  const [fr, fg, fb, fa] = parseColorToRgba(fgColor);
  if (fa >= 0.999) return rgbToHex(fr, fg, fb);
  const [br, bg, bb] = hexToRgb(bgHex);
  return rgbToHex(
    fr * fa + br * (1 - fa),
    fg * fa + bg * (1 - fa),
    fb * fa + bb * (1 - fa),
  );
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

export function contrastRatio(colorA: string, colorB: string): number {
  const hexA = colorA.startsWith('#') ? colorA : compositeOverHex(colorA, colorB);
  const hexB = colorB.startsWith('#') ? colorB : compositeOverHex(colorB, '#ffffff');
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

export function bestInk(bgHex: string, darkInk = '#050505'): string {
  const cw = contrastRatio('#ffffff', bgHex);
  const cd = contrastRatio(darkInk, bgHex);
  return cw >= cd ? '#ffffff' : darkInk;
}

export function switchThumbInk(bgHex: string, darkInk = '#09090b'): string {
  return contrastRatio('#ffffff', bgHex) >= 2.6 ? '#ffffff' : darkInk;
}

export function adaptForContrast(
  lch: [number, number, number],
  bgHex: string,
  targetRatio: number,
  mode: AccentMode,
  minL = 0.18,
  maxL = 0.94,
): string {
  const [L0, C0, H0] = lch;
  const startHex = oklchToHex(L0, C0, H0);
  if (contrastRatio(startHex, bgHex) >= targetRatio) return startHex;

  const goDarker = mode === 'light';
  let lo = goDarker ? minL : L0;
  let hi = goDarker ? L0 : maxL;

  const extremeHex = oklchToHex(goDarker ? minL : maxL, C0, H0);
  if (contrastRatio(extremeHex, bgHex) < targetRatio) {
    return oklchToHex(goDarker ? 0.16 : 0.96, C0 * 0.55, H0);
  }

  let bestHex = extremeHex;
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) * 0.5;
    const cand = oklchToHex(mid, C0, H0);
    const ratio = contrastRatio(cand, bgHex);
    if (ratio >= targetRatio) {
      bestHex = cand;
      if (goDarker) lo = mid;
      else hi = mid;
    } else if (goDarker) {
      hi = mid;
    } else {
      lo = mid;
    }
  }
  return bestHex;
}

function mixHexOklab(hexA: string, hexB: string, t: number): string {
  const [r1, g1, b1] = hexToRgb(hexA);
  const [r2, g2, b2] = hexToRgb(hexB);
  const [L1, a1, ob1] = linearRgbToOklab(srgbToLinear(r1), srgbToLinear(g1), srgbToLinear(b1));
  const [L2, a2, ob2] = linearRgbToOklab(srgbToLinear(r2), srgbToLinear(g2), srgbToLinear(b2));
  const L = L1 + (L2 - L1) * t;
  const a = a1 + (a2 - a1) * t;
  const ob = ob1 + (ob2 - ob1) * t;
  const C = Math.hypot(a, ob);
  let H = (Math.atan2(ob, a) * 180) / Math.PI;
  if (H < 0) H += 360;
  return oklchToHex(L, C, H);
}

export function hasActiveAccent(config: StockAccentConfig | null | undefined): boolean {
  if (!config || typeof config !== 'object') return false;
  return Boolean(
    normalizeHex(config.baseHex) ||
      normalizeHex(config.buttonsIconsHex) ||
      normalizeHex(config.linksHighlightsHex) ||
      normalizeHex(config.bubblesHex),
  );
}

function resolveTintIntensity(raw: string | null | undefined): AccentTintIntensity {
  return raw === 'subtle' || raw === 'vivid' ? raw : 'balanced';
}

function resolveBubbleScope(raw: string | null | undefined): AccentBubbleScope {
  return raw === 'all-chats' || raw === 'off' ? raw : 'default-chats';
}

export function deriveModePalette(
  mode: AccentMode,
  config: StockAccentConfig | null | undefined,
): DerivedModePalette {
  const cfg = config ?? {};
  const bgCanvas = BASELINES[mode].card;
  const isLight = mode === 'light';
  const tintIntensity = resolveTintIntensity(cfg.tintIntensity);
  const bubbleScope = resolveBubbleScope(cfg.bubbleScope);
  const applyToMessaMenus = cfg.applyToMessaMenus !== false;
  const applyToSettings = cfg.applyToSettings === true;
  const tint = TINT_PRESETS[tintIntensity];

  const baseHex = normalizeHex(cfg.baseHex);
  const buttonsHex = normalizeHex(cfg.buttonsIconsHex);
  const linksHex = normalizeHex(cfg.linksHighlightsHex);
  const bubblesHex = normalizeHex(cfg.bubblesHex);
  const isPureDefault = !baseHex && !buttonsHex && !linksHex && !bubblesHex;

  if (isPureDefault) {
    const gradTop = '#aa00ff';
    const gradBot = '#0070f6';
    const stops: [string, string, string, string] = [
      gradTop,
      mixHexOklab(gradTop, gradBot, 0.33),
      mixHexOklab(gradTop, gradBot, 0.67),
      gradBot,
    ];

    return {
      isDefault: true,
      isMonochrome: false,
      accent: '#0866ff',
      primaryButtonBg: '#0866ff',
      primaryButtonPressed: '#77a7ff',
      onSolid: '#ffffff',
      iconAccent: '#0866ff',
      unreadDot: '#0866ff',
      headerButtonColor: '#aa00ff',
      composerButtonColor: '#0070f6',
      composerPlusInk: '#ffffff',
      composerCaretColor: '#0070f6',
      linkText: isLight ? '#0064d1' : '#5aa7ff',
      toastLink: isLight ? '#216fdb' : '#4599ff',
      focusRing: isLight ? '#0866ff' : '#1d85fc',
      selectedRowBg: isLight ? '#ebf5ff' : 'rgba(29, 133, 252, 0.1)',
      deemphasizedBg: isLight ? '#ddedfe' : 'rgba(29, 133, 252, 0.2)',
      deemphasizedText: isLight ? '#0064d1' : '#75b6ff',
      highlightBg: isLight ? '#e7f3ff' : 'rgba(24, 119, 242, 0.31)',
      textHighlight: isLight ? 'rgba(8, 102, 255, 0.2)' : 'rgba(29, 133, 252, 0.45)',
      reactionPillBg: isLight ? '#d8d7fd' : '#3a3958',
      reactionPillText: isLight ? '#080809' : '#f1f3f5',
      reactionPillBorder: isLight ? 'rgba(8, 102, 255, 0.14)' : 'rgba(216, 215, 253, 0.22)',
      bubbleBg: gradBot,
      bubbleGradTop: stops[0],
      bubbleGradBot: stops[3],
      bubbleStops: stops,
      onBubble: '#ffffff',
      bubbleBorder: 'transparent',
      messaOverlayAccent: isLight ? '#4f46e5' : '#818cf8',
      messaOverlayText: isLight ? '#4f46e5' : '#818cf8',
      messaOverlaySwitchThumb: '#ffffff',
      settingsAccent: isLight ? '#4f46e5' : '#6366f1',
      settingsAccentHover: isLight ? '#4338ca' : '#7577f5',
      settingsAccentSoft: isLight ? 'rgba(79, 70, 229, 0.1)' : 'rgba(99, 102, 241, 0.16)',
      settingsAccentText: isLight ? '#4338ca' : '#a5b4fc',
      settingsSwitchThumbOn: '#ffffff',
    };
  }

  const seedButtons = buttonsHex || baseHex || '#0866ff';
  const seedLinks = linksHex || baseHex || '#0866ff';
  const seedBubbles = bubblesHex || baseHex || '#0866ff';

  const lchBtn = hexToOklch(seedButtons);
  const lchLnk = hexToOklch(seedLinks);
  const lchBub = hexToOklch(seedBubbles);

  const monoBtn = lchBtn[1] < 0.018;
  const monoLnk = lchLnk[1] < 0.018;
  const monoBub = lchBub[1] < 0.018;

  // A. Buttons, icons, switches, unread dot
  let solidBg: string;
  let onSolid: string;
  let iconAccent: string;
  let unreadDot: string;
  let primaryButtonPressed: string;
  if (monoBtn) {
    if (isLight) {
      const L = clamp(lchBtn[0], 0.28, 0.38);
      solidBg = oklchToHex(L, Math.min(lchBtn[1], 0.008), lchBtn[2]);
      onSolid = '#ffffff';
      iconAccent = solidBg;
      unreadDot = solidBg;
      primaryButtonPressed = oklchToHex(clamp(L + 0.12, 0.35, 0.55), 0.006, lchBtn[2]);
    } else {
      solidBg = '#e4e4e7';
      onSolid = '#09090b';
      iconAccent = '#e4e4e7';
      unreadDot = '#e4e4e7';
      primaryButtonPressed = '#d4d4d8';
    }
  } else {
    solidBg = seedButtons;
    onSolid = bestInk(solidBg, '#050505');
    iconAccent = adaptForContrast(lchBtn, bgCanvas, 3.25, mode, 0.22, 0.9);
    unreadDot = iconAccent;
    const pressedL = isLight
      ? clamp(lchBtn[0] + 0.1, 0.25, 0.92)
      : clamp(lchBtn[0] - 0.08, 0.2, 0.88);
    primaryButtonPressed = oklchToHex(pressedL, lchBtn[1] * 0.92, lchBtn[2]);
  }

  // B. Links, selected row wash, active filter pill, focus ring, reaction pill
  let selectedRowBg: string;
  let deemphasizedBg: string;
  let deemphasizedText: string;
  let linkText: string;
  let toastLink: string;
  let focusRing: string;
  let highlightBg: string;
  let textHighlight: string;
  let reactionPillBg: string;
  let reactionPillText: string;
  let reactionPillBorder: string;
  if (monoLnk) {
    if (isLight) {
      selectedRowBg = hexToRgbaString(
        '#27272a',
        tintIntensity === 'subtle' ? 0.05 : tintIntensity === 'vivid' ? 0.1 : 0.075,
      );
      deemphasizedBg = hexToRgbaString(
        '#27272a',
        tintIntensity === 'subtle' ? 0.08 : tintIntensity === 'vivid' ? 0.15 : 0.11,
      );
      deemphasizedText = '#18181b';
      linkText = '#27272a';
      toastLink = '#27272a';
      focusRing = '#27272a';
      highlightBg = deemphasizedBg;
      textHighlight = 'rgba(39, 39, 42, 0.18)';
      reactionPillBg = '#e4e4e7';
      reactionPillText = '#09090b';
      reactionPillBorder = 'rgba(0, 0, 0, 0.1)';
    } else {
      selectedRowBg = `rgba(255, 255, 255, ${tint.darkMonoRowA})`;
      deemphasizedBg = `rgba(255, 255, 255, ${tint.darkMonoPillA})`;
      deemphasizedText = '#f4f4f5';
      linkText = '#e4e4e7';
      toastLink = '#f4f4f5';
      focusRing = '#e4e4e7';
      highlightBg = `rgba(255, 255, 255, ${Math.min(0.28, tint.darkMonoPillA + 0.04)})`;
      textHighlight = 'rgba(255, 255, 255, 0.26)';
      reactionPillBg = '#3e3f44';
      reactionPillText = '#f4f4f5';
      reactionPillBorder = 'rgba(255, 255, 255, 0.16)';
    }
  } else {
    const [L, C, H] = lchLnk;
    if (isLight) {
      selectedRowBg = oklchToHex(tint.lightRowL, Math.min(C, tint.lightRowC), H);
      deemphasizedBg = oklchToHex(tint.lightPillL, Math.min(C, tint.lightPillC), H);
      highlightBg = selectedRowBg;
      textHighlight = hexToRgbaString(oklchToHex(clamp(L, 0.52, 0.72), Math.min(C, 0.18), H), 0.22);
      reactionPillBg = oklchToHex(0.91, Math.min(C, 0.08), H);
      reactionPillText = bestInk(reactionPillBg, '#080809');
      if (contrastRatio(reactionPillText, reactionPillBg) < 4.55) {
        reactionPillBg = adaptForContrast(
          hexToOklch(reactionPillBg),
          reactionPillText,
          4.55,
          'dark',
          0.8,
          0.96,
        );
      }
      reactionPillBorder = hexToRgbaString(oklchToHex(0.55, Math.min(C, 0.12), H), 0.18);
    } else {
      const washBase = oklchToHex(0.73, Math.min(Math.max(C, 0.09), 0.19), H);
      selectedRowBg = hexToRgbaString(washBase, tint.darkRowA);
      deemphasizedBg = hexToRgbaString(washBase, tint.darkPillA);
      highlightBg = hexToRgbaString(washBase, Math.min(0.32, tint.darkPillA + 0.05));
      textHighlight = hexToRgbaString(washBase, 0.34);
      reactionPillBg = oklchToHex(0.34, Math.min(Math.max(C * 0.55, 0.045), 0.095), H);
      reactionPillText = bestInk(reactionPillBg, '#09090b');
      if (contrastRatio(reactionPillText, reactionPillBg) < 4.55) {
        reactionPillBg = adaptForContrast(
          hexToOklch(reactionPillBg),
          reactionPillText,
          4.55,
          'light',
          0.2,
          0.42,
        );
      }
      reactionPillBorder = hexToRgbaString(washBase, 0.28);
    }

    linkText = adaptForContrast(lchLnk, bgCanvas, 4.55, mode, 0.2, 0.93);
    toastLink = linkText;
    focusRing = adaptForContrast(lchLnk, bgCanvas, 3.25, mode, 0.22, 0.9);

    const compositedPill = compositeOverHex(deemphasizedBg, bgCanvas);
    deemphasizedText = adaptForContrast(hexToOklch(linkText), compositedPill, 4.55, mode, 0.18, 0.95);
  }

  // C. Outgoing message bubbles (solid only when customized)
  let bubbleBg: string;
  let bubbleGradTop: string;
  let bubbleGradBot: string;
  let bubbleStops: [string, string, string, string];
  let onBubble: string;
  let bubbleBorder = 'transparent';
  if (bubbleScope === 'off') {
    bubbleGradTop = '#aa00ff';
    bubbleGradBot = '#0070f6';
    bubbleBg = '#0070f6';
    bubbleStops = [
      bubbleGradTop,
      mixHexOklab(bubbleGradTop, bubbleGradBot, 0.33),
      mixHexOklab(bubbleGradTop, bubbleGradBot, 0.67),
      bubbleGradBot,
    ];
    onBubble = '#ffffff';
  } else {
    if (monoBub) {
      if (isLight) {
        const L = clamp(lchBub[0], 0.28, 0.38);
        bubbleBg = oklchToHex(L, Math.min(lchBub[1], 0.008), lchBub[2]);
      } else {
        bubbleBg = '#e4e4e7';
      }
    } else {
      bubbleBg = seedBubbles;
    }

    bubbleGradTop = bubbleBg;
    bubbleGradBot = bubbleBg;
    const darkInk = monoBub && !isLight ? '#09090b' : '#050505';
    onBubble = bestInk(bubbleBg, darkInk);
    bubbleStops = [bubbleBg, bubbleBg, bubbleBg, bubbleBg];

    if (contrastRatio(bubbleBg, bgCanvas) < 1.18) {
      bubbleBorder = isLight ? 'rgba(0, 0, 0, 0.12)' : 'rgba(255, 255, 255, 0.16)';
    }
  }

  // D. Messa overlays & Settings window tokens
  const messaOverlayAccent = applyToMessaMenus
    ? monoBtn
      ? solidBg
      : adaptForContrast(lchBtn, bgCanvas, 3.25, mode, 0.24, 0.88)
    : isLight
      ? '#4f46e5'
      : '#818cf8';
  const messaOverlayText = applyToMessaMenus ? linkText : isLight ? '#4f46e5' : '#818cf8';
  const messaOverlaySwitchThumb = applyToMessaMenus
    ? switchThumbInk(messaOverlayAccent)
    : '#ffffff';

  const settingsBg = isLight ? '#ffffff' : '#1d1e24';
  const settingsAccent = applyToSettings
    ? monoBtn
      ? solidBg
      : adaptForContrast(lchBtn, settingsBg, 3.25, mode, 0.24, 0.88)
    : isLight
      ? '#4f46e5'
      : '#6366f1';
  const settingsAccentLch = hexToOklch(settingsAccent);
  const settingsAccentHover = applyToSettings
    ? oklchToHex(
        clamp(settingsAccentLch[0] + (isLight ? -0.05 : 0.05), 0.18, 0.92),
        settingsAccentLch[1],
        settingsAccentLch[2],
      )
    : isLight
      ? '#4338ca'
      : '#7577f5';
  const settingsAccentSoft = applyToSettings
    ? monoLnk
      ? isLight
        ? 'rgba(39, 39, 42, 0.08)'
        : 'rgba(255, 255, 255, 0.14)'
      : hexToRgbaString(settingsAccent, isLight ? 0.11 : 0.18)
    : isLight
      ? 'rgba(79, 70, 229, 0.1)'
      : 'rgba(99, 102, 241, 0.16)';
  const settingsAccentText = applyToSettings
    ? adaptForContrast(lchLnk, settingsBg, 4.55, mode, 0.2, 0.93)
    : isLight
      ? '#4338ca'
      : '#a5b4fc';

  return {
    isDefault: false,
    isMonochrome: monoBtn && monoLnk && monoBub,
    accent: iconAccent,
    primaryButtonBg: solidBg,
    primaryButtonPressed,
    onSolid,
    iconAccent,
    unreadDot,
    headerButtonColor: iconAccent,
    composerButtonColor: iconAccent,
    composerPlusInk: bestInk(iconAccent, '#09090b'),
    composerCaretColor: iconAccent,
    linkText,
    toastLink,
    focusRing,
    selectedRowBg,
    deemphasizedBg,
    deemphasizedText,
    highlightBg,
    textHighlight,
    reactionPillBg,
    reactionPillText,
    reactionPillBorder,
    bubbleBg,
    bubbleGradTop,
    bubbleGradBot,
    bubbleStops,
    onBubble,
    bubbleBorder,
    messaOverlayAccent,
    messaOverlayText,
    messaOverlaySwitchThumb,
    settingsAccent,
    settingsAccentHover,
    settingsAccentSoft,
    settingsAccentText,
    settingsSwitchThumbOn: applyToSettings ? switchThumbInk(settingsAccent) : '#ffffff',
  };
}

export function deriveAccentTokens(
  config: StockAccentConfig | null | undefined,
): DerivedAccentTokens {
  return {
    light: deriveModePalette('light', config),
    dark: deriveModePalette('dark', config),
  };
}

function buildGlobalVarBlock(mode: AccentMode, p: DerivedModePalette): string {
  const isLight = mode === 'light';
  const ringHalo = BASELINES[mode].ringHalo;
  return [
    `  --accent: ${p.accent};`,
    `  --primary-button-background: ${p.primaryButtonBg};`,
    `  --primary-button-pressed: ${p.primaryButtonPressed};`,
    `  --primary-button-text: ${p.onSolid};`,
    `  --primary-button-icon: ${p.onSolid};`,
    `  --buttonSendBackgroundColor: ${p.primaryButtonBg};`,
    `  --badge-background-color-blue: ${p.accent};`,
    `  --badge-background-color-light-blue: ${p.highlightBg};`,
    `  --base-blue: ${p.accent};`,
    `  --blue-primary: ${p.accent};`,
    `  --story-unseen: ${p.accent};`,
    `  --text-badge-info-background: ${p.primaryButtonBg};`,
    `  --reaction-like: ${p.accent};`,
    `  --progress-ring-blue-foreground: ${p.accent};`,
    `  --progress-ring-blue-background: ${hexToRgbaString(p.accent, 0.2)};`,
    `  --hosted-view-selected-state: ${p.selectedRowBg};`,
    `  --primary-deemphasized-button-background: ${p.deemphasizedBg};`,
    `  --primary-deemphasized-button-text: ${p.deemphasizedText};`,
    `  --primary-deemphasized-button-icon: ${p.deemphasizedText};`,
    `  --primary-deemphasized-button-pressed: ${p.deemphasizedBg};`,
    `  --primary-deemphasized-button-pressed-overlay: ${hexToRgbaString(p.accent, 0.15)};`,
    `  --highlight-bg: ${p.highlightBg};`,
    `  --new-notification-background: ${p.selectedRowBg};`,
    `  --text-highlight: ${p.textHighlight};`,
    `  --blue-link: ${p.linkText};`,
    `  --toast-text-link: ${p.toastLink};`,
    `  --input-label-color-highlighted: ${p.linkText};`,
    `  --text-input-active-text: ${p.linkText};`,
    `  --cursor: ${p.accent};`,
    `  --focus-ring-blue: ${p.focusRing};`,
    `  --focus-ring-outline-link: 2px auto ${p.focusRing};`,
    `  --focus-ring-shadow-default: 0 0 0 2px ${ringHalo}, 0 0 0 4px ${p.focusRing};`,
    `  --focus-ring-shadow-inset: 0 0 0 2px ${p.focusRing} inset, 0 0 0 4px ${ringHalo} inset;`,
    `  --switch-active: ${p.primaryButtonBg};`,
    `  --radio-border-color-selected: ${p.accent};`,
    `  --radio-checked-icon-color: ${p.accent};`,
    `  --toggle-active-background: ${isLight ? p.selectedRowBg : p.primaryButtonBg};`,
    `  --toggle-active-icon: ${isLight ? p.deemphasizedText : p.onSolid};`,
    `  --toggle-active-text: ${isLight ? p.deemphasizedText : p.onSolid};`,
    `  --toggle-button-active-background: ${p.deemphasizedBg};`,
  ].join('\n');
}

const CHAT_HOST_DESCENDANTS = ['[style*="--chat-"]', '[style*="--mwp-"]'] as const;

function expandChatHostSelector(base: string): string[] {
  return [base, ...CHAT_HOST_DESCENDANTS.map((d) => `${base} ${d}`)];
}

function buildChatHostRules(
  mode: AccentMode,
  p: DerivedModePalette,
  bubbleScope: AccentBubbleScope,
): string {
  const prefix =
    mode === 'dark'
      ? `html[${ATTR_DARK}], .__fb-dark-mode:root, .__fb-dark-mode`
      : '';
  const scope = (base: string): string => {
    const expanded = expandChatHostSelector(base);
    if (!prefix) return expanded.join(', ');
    return prefix
      .split(', ')
      .flatMap((root) => expanded.map((sel) => `${root} ${sel}`))
      .join(', ');
  };

  const chromeVars = [
    `  --chat-composer-accent-color: ${p.composerButtonColor} !important;`,
    `  --chat-composer-button-color: ${p.composerButtonColor} !important;`,
    `  --chat-composer-caret-color: ${p.composerCaretColor} !important;`,
    `  --mwp-header-button-color: ${p.headerButtonColor} !important;`,
    `  --mwp-primary-theme-color: ${p.accent} !important;`,
    `  --reaction-pill-multireact-selected-color: ${p.reactionPillBg} !important;`,
  ];

  const bubbleVars = [
    `  --chat-outgoing-message-bubble-background-color: ${p.bubbleBg} !important;`,
    `  --chat-outgoing-message-background-gradient: initial !important;`,
    `  --chat-message-text-color: ${p.onBubble} !important;`,
  ];

  if (bubbleScope === 'all-chats') {
    const sel = [
      scope(`[${ATTR_CHAT_THEME}="default"]`),
      scope(`[${ATTR_CHAT_THEME}="custom"]`),
    ].join(', ');
    return `${sel} {\n${[...bubbleVars, ...chromeVars, `  --blue-link: ${p.linkText};`].join('\n')}\n}`;
  }

  const defaultVars = bubbleScope === 'off' ? chromeVars : [...bubbleVars, ...chromeVars];
  const defaultBlock = `${scope(`[${ATTR_CHAT_THEME}="default"]`)} {\n${defaultVars.join('\n')}\n}`;
  const customProtectBlock = `${scope(`[${ATTR_CHAT_THEME}="custom"]`)} {\n  --blue-link: ${BASELINES[mode].stockBlueLink};\n}`;
  return `${defaultBlock}\n${customProtectBlock}`;
}

function buildMessaOverlayRules(tokens: DerivedAccentTokens): string {
  const l = tokens.light;
  const d = tokens.dark;
  return [
    `html:root #fmess-account-menu {`,
    `  --mm-accent: ${l.messaOverlayAccent};`,
    `  --mm-accent-text: ${l.messaOverlayText};`,
    `  --mm-accent-soft: ${hexToRgbaString(l.messaOverlayAccent, 0.12)};`,
    `  --mm-switch-thumb-on: ${l.messaOverlaySwitchThumb};`,
    `}`,
    `html:root #fmess-account-menu[data-dark="1"] {`,
    `  --mm-accent: ${d.messaOverlayAccent};`,
    `  --mm-accent-text: ${d.messaOverlayText};`,
    `  --mm-accent-soft: ${hexToRgbaString(d.messaOverlayAccent, 0.22)};`,
    `  --mm-switch-thumb-on: ${d.messaOverlaySwitchThumb};`,
    `}`,
    `html:root #fmess-shortcut-modal {`,
    `  --sm-accent: ${l.messaOverlayText};`,
    `  --sm-accent-soft: ${hexToRgbaString(l.messaOverlayAccent, 0.1)};`,
    `  --sm-accent-border: ${hexToRgbaString(l.messaOverlayAccent, 0.45)};`,
    `}`,
    `html:root #fmess-shortcut-modal[data-dark="1"] {`,
    `  --sm-accent: ${d.messaOverlayText};`,
    `  --sm-accent-soft: ${hexToRgbaString(d.messaOverlayAccent, 0.16)};`,
    `  --sm-accent-border: ${hexToRgbaString(d.messaOverlayAccent, 0.55)};`,
    `}`,
    `html:root #fmess-action-toast {`,
    `  --at-icon: ${l.messaOverlayAccent};`,
    `}`,
    `html:root #fmess-action-toast[data-dark="1"],`,
    `html:root:is([${ATTR_DARK}], .__fb-dark-mode) #fmess-action-toast {`,
    `  --at-icon: ${d.messaOverlayAccent};`,
    `}`,
    `html:root #fmess-mru-switcher {`,
    `  --fmess-mru-accent: ${l.messaOverlayAccent};`,
    `  --fmess-mru-selected-bg: ${l.selectedRowBg};`,
    `  --fmess-mru-selected-border: ${hexToRgbaString(l.messaOverlayAccent, 0.34)};`,
    `  --fmess-mru-selected-text: ${l.deemphasizedText};`,
    `}`,
    `html:root:is([${ATTR_DARK}], .__fb-dark-mode) #fmess-mru-switcher {`,
    `  --fmess-mru-accent: ${d.messaOverlayAccent};`,
    `  --fmess-mru-selected-bg: ${d.selectedRowBg};`,
    `  --fmess-mru-selected-border: ${hexToRgbaString(d.messaOverlayAccent, 0.45)};`,
    `  --fmess-mru-selected-text: #ffffff;`,
    `}`,
    `html:root #fmess-shortcut-badges {`,
    `  --hb-active-bg: ${l.deemphasizedBg};`,
    `  --hb-active-text: ${l.deemphasizedText};`,
    `  --hb-active-border: ${hexToRgbaString(l.messaOverlayAccent, 0.34)};`,
    `}`,
    `html:root #fmess-shortcut-badges[data-dark="1"] {`,
    `  --hb-active-bg: ${d.deemphasizedBg};`,
    `  --hb-active-text: ${d.deemphasizedText};`,
    `  --hb-active-border: ${hexToRgbaString(d.messaOverlayAccent, 0.42)};`,
    `}`,
  ].join('\n');
}

export function buildAccentStylesheet(config: StockAccentConfig | null | undefined): string | null {
  if (!hasActiveAccent(config)) return null;
  const tokens = deriveAccentTokens(config);
  const bubbleScope = resolveBubbleScope(config?.bubbleScope);
  const applyToMessaMenus = config?.applyToMessaMenus !== false;

  const blocks = [
    `:root, .__fb-light-mode:root, .__fb-light-mode {\n${buildGlobalVarBlock('light', tokens.light)}\n}`,
    `html[${ATTR_DARK}], .__fb-dark-mode:root, .__fb-dark-mode {\n${buildGlobalVarBlock('dark', tokens.dark)}\n}`,
    buildChatHostRules('light', tokens.light, bubbleScope),
    buildChatHostRules('dark', tokens.dark, bubbleScope),
  ];

  if (applyToMessaMenus) {
    blocks.push(buildMessaOverlayRules(tokens));
  }

  return blocks.join('\n\n');
}

const DEFAULT_PRIMARY_COLORS = new Set(['#4e4bf5', '#0084ff', 'rgb(78, 75, 245)', 'rgb(0, 132, 255)']);

function readInlineProp(el: HTMLElement, prop: string): string {
  try {
    return (el.style?.getPropertyValue(prop) || '').trim().toLowerCase();
  } catch {
    return '';
  }
}

export function classifyChatThemeHost(el: HTMLElement): 'default' | 'custom' {
  const headerBg = readInlineProp(el, '--mwp-header-background-color');
  const composerBg = readInlineProp(el, '--chat-composer-background-color');
  if (headerBg || composerBg) return 'custom';

  const primary = readInlineProp(el, '--mwp-primary-theme-color');
  if (DEFAULT_PRIMARY_COLORS.has(primary)) return 'default';

  const gradient = readInlineProp(el, '--chat-outgoing-message-background-gradient');
  if (
    gradient &&
    ((gradient.includes('#aa00ff') && gradient.includes('#0070f6')) ||
      (gradient.includes('rgb(170, 0, 255)') && gradient.includes('rgb(0, 112, 246)')))
  ) {
    return 'default';
  }

  return 'custom';
}

const CHAT_HOST_SELECTOR = '[style*="--chat-"], [style*="--mwp-"]';
const CHAT_THEME_SELECTOR = `[${ATTR_CHAT_THEME}]`;
const IGNORED_SUBTREE_SELECTOR =
  '[data-fmess-list], [role="navigation"], [role="textbox"], #fmess-account-menu, #fmess-shortcut-modal, #fmess-mru-switcher, #fmess-action-toast, #fmess-shortcut-badges, #fmess-scroll-indicator';
const LEAF_SKIP_TAGS = new Set([
  'IMG', 'SVG', 'PATH', 'CIRCLE', 'RECT', 'LINE', 'POLYLINE', 'POLYGON', 'G', 'DEFS', 'USE',
  'VIDEO', 'AUDIO', 'CANVAS', 'PICTURE', 'SOURCE', 'BR', 'HR', 'INPUT', 'TEXTAREA', 'SCRIPT', 'STYLE', 'LINK', 'META',
]);

// Matches inline declarations only (not `var(--mwp-...)` references on e.g. <svg>).
export function hasDefinedChatThemeVar(el: Element | null | undefined): boolean {
  const style = (el as HTMLElement | null | undefined)?.style;
  if (!style || typeof style.length !== 'number') return false;
  for (let i = 0; i < style.length; i += 1) {
    const prop = style[i];
    if (prop && (prop.startsWith('--chat-') || prop.startsWith('--mwp-'))) return true;
  }
  return false;
}

export function installAccent(
  rt: Runtime,
  settings: FMessSettings,
  opts: { hasTheme: boolean },
): AccentController {
  let currentConfig: StockAccentConfig | null | undefined = settings.stockAccent;
  let hasTheme = opts.hasTheme;
  let active = false;
  let observer: MutationObserver | null = null;
  let fullScanScheduled = false;
  let flushScheduled = false;
  const pendingEls = new Set<HTMLElement>();
  const pendingSubtrees = new Set<Element>();

  const isPopup = Boolean(rt.win.opener);

  const isIgnoredElement = (el: Element | null | undefined): boolean => {
    if (!el) return true;
    if (typeof el.id === 'string' && el.id.startsWith('fmess-')) return true;
    return Boolean(el.closest?.(IGNORED_SUBTREE_SELECTOR));
  };

  const hasStampedAncestor = (el: Element | null | undefined): boolean => {
    const parent = el?.parentElement;
    if (!parent) return false;
    return Boolean(parent.closest?.(CHAT_THEME_SELECTOR));
  };

  const hasThemeStyleHint = (el: Element | null | undefined): boolean => {
    const styleAttr = el?.getAttribute?.('style') || '';
    return styleAttr.includes('--chat-') || styleAttr.includes('--mwp-');
  };

  const isSkippableAddedNode = (el: Element): boolean => {
    const tag = el.tagName ? el.tagName.toUpperCase() : '';
    if (tag && LEAF_SKIP_TAGS.has(tag)) return true;
    if (el.firstElementChild === null && !hasThemeStyleHint(el)) return true;
    return false;
  };

  const applyClassification = (el: HTMLElement): void => {
    const kind = classifyChatThemeHost(el);
    if (el.getAttribute(ATTR_CHAT_THEME) !== kind) {
      el.setAttribute(ATTR_CHAT_THEME, kind);
    }
  };

  const clearDescendantStamps = (root: Element): void => {
    if (typeof root.querySelectorAll !== 'function') return;
    for (const el of root.querySelectorAll(CHAT_THEME_SELECTOR)) {
      el.removeAttribute(ATTR_CHAT_THEME);
    }
  };

  const classifyOutermostInSubtree = (root: Element, includeRoot: boolean): void => {
    if (includeRoot && !isIgnoredElement(root) && hasDefinedChatThemeVar(root)) {
      const wasStamped = root.hasAttribute?.(ATTR_CHAT_THEME) ?? false;
      applyClassification(root as HTMLElement);
      if (!wasStamped) clearDescendantStamps(root);
      return;
    }
    if (typeof root.querySelectorAll !== 'function') return;
    const matches = root.querySelectorAll<HTMLElement>(CHAT_HOST_SELECTOR);
    if (matches.length === 0) return;

    const candidates: HTMLElement[] = [];
    for (const el of matches) {
      if (isIgnoredElement(el)) continue;
      if (!hasDefinedChatThemeVar(el)) continue;
      candidates.push(el);
    }
    if (candidates.length === 0) return;

    const candidateSet = new Set<Element>(candidates);
    for (const el of candidates) {
      let hasCandidateAncestor = false;
      for (let p = el.parentElement; p; p = p.parentElement) {
        if (p === root) break;
        if (candidateSet.has(p)) {
          hasCandidateAncestor = true;
          break;
        }
      }
      if (hasCandidateAncestor || hasStampedAncestor(el)) {
        if (el.hasAttribute?.(ATTR_CHAT_THEME)) el.removeAttribute(ATTR_CHAT_THEME);
        continue;
      }
      const wasStamped = el.hasAttribute?.(ATTR_CHAT_THEME) ?? false;
      applyClassification(el);
      if (!wasStamped) clearDescendantStamps(el);
    }
  };

  const scanChatHosts = (): void => {
    fullScanScheduled = false;
    pendingEls.clear();
    pendingSubtrees.clear();
    if (!active) return;
    const root = rt.doc.documentElement;
    if (!root) return;
    const matches = rt.doc.querySelectorAll<HTMLElement>(CHAT_HOST_SELECTOR);
    const candidates: HTMLElement[] = [];
    for (const el of matches) {
      if (isIgnoredElement(el)) continue;
      if (!hasDefinedChatThemeVar(el)) continue;
      candidates.push(el);
    }
    const candidateSet = new Set<Element>(candidates);
    const outermost = new Set<HTMLElement>();
    for (const el of candidates) {
      let nested = false;
      for (let p = el.parentElement; p; p = p.parentElement) {
        if (candidateSet.has(p)) {
          nested = true;
          break;
        }
      }
      if (!nested) outermost.add(el);
    }
    for (const el of rt.doc.querySelectorAll(CHAT_THEME_SELECTOR)) {
      if (!outermost.has(el as HTMLElement)) el.removeAttribute(ATTR_CHAT_THEME);
    }
    for (const el of outermost) {
      applyClassification(el);
    }
  };

  const scheduleFullScan = (): void => {
    if (!active || fullScanScheduled) return;
    fullScanScheduled = true;
    rt.requestAnimationFrame(scanChatHosts);
  };

  const flushPendingHosts = (): void => {
    flushScheduled = false;
    if (!active) {
      pendingEls.clear();
      pendingSubtrees.clear();
      return;
    }
    for (const el of pendingEls) {
      if (el.isConnected === false) continue;
      if (isIgnoredElement(el)) {
        if (el.hasAttribute?.(ATTR_CHAT_THEME)) el.removeAttribute(ATTR_CHAT_THEME);
        continue;
      }
      if (hasDefinedChatThemeVar(el)) {
        if (hasStampedAncestor(el)) {
          if (el.hasAttribute?.(ATTR_CHAT_THEME)) el.removeAttribute(ATTR_CHAT_THEME);
          continue;
        }
        const wasStamped = el.hasAttribute?.(ATTR_CHAT_THEME) ?? false;
        applyClassification(el);
        if (!wasStamped) clearDescendantStamps(el);
      } else if (el.hasAttribute?.(ATTR_CHAT_THEME)) {
        el.removeAttribute(ATTR_CHAT_THEME);
        classifyOutermostInSubtree(el, false);
      }
    }
    const roots = [...pendingSubtrees].filter((root) => root.isConnected !== false);
    const rootSet = new Set(roots);
    for (const root of roots) {
      let nested = false;
      for (let parent = root.parentElement; parent; parent = parent.parentElement) {
        if (rootSet.has(parent)) {
          nested = true;
          break;
        }
      }
      if (!nested && !root.parentElement && roots.length > 1) {
        nested = roots.some((other) => other !== root && Boolean(other.contains?.(root)));
      }
      if (nested || hasStampedAncestor(root)) continue;
      classifyOutermostInSubtree(root, true);
    }
    pendingEls.clear();
    pendingSubtrees.clear();
  };

  const scheduleFlush = (): void => {
    if (!active || flushScheduled || fullScanScheduled) return;
    flushScheduled = true;
    rt.requestAnimationFrame(flushPendingHosts);
  };

  const queueMutations = (records: MutationRecord[]): void => {
    let queued = false;
    for (const rec of records) {
      if (rec.type === 'attributes') {
        const el = rec.target as Element;
        const isStamped = Boolean(el.hasAttribute?.(ATTR_CHAT_THEME));
        if (!isStamped && !hasThemeStyleHint(el)) continue;
        if (isIgnoredElement(el)) continue;
        if (!isStamped && hasStampedAncestor(el)) continue;
        pendingEls.add(el as HTMLElement);
        queued = true;
      } else if (rec.type === 'childList') {
        const targetEl = rec.target as Element | null;
        if (targetEl) {
          if (targetEl.closest?.(CHAT_THEME_SELECTOR)) continue;
          if (isIgnoredElement(targetEl)) continue;
        }
        for (const node of rec.addedNodes) {
          if (node.nodeType !== 1) continue;
          const el = node as Element;
          if (isSkippableAddedNode(el) || isIgnoredElement(el)) continue;
          pendingSubtrees.add(el);
          queued = true;
        }
      }
    }
    if (queued) scheduleFlush();
  };

  const startObserver = (): void => {
    if (observer || typeof MutationObserver === 'undefined') return;
    const target = rt.doc.documentElement;
    if (!target) return;
    observer = new MutationObserver(queueMutations);
    observer.observe(target, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style'],
    });
  };

  const stopObserver = (): void => {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    fullScanScheduled = false;
    flushScheduled = false;
    pendingEls.clear();
    pendingSubtrees.clear();
  };

  const clearChatThemeAttrs = (): void => {
    const marked = rt.doc.querySelectorAll(`[${ATTR_CHAT_THEME}]`);
    for (const el of marked) {
      el.removeAttribute(ATTR_CHAT_THEME);
    }
  };

  const teardown = (): void => {
    active = false;
    stopObserver();
    rt.doc.getElementById(ID_ACCENT_STYLE)?.remove();
    clearChatThemeAttrs();
  };

  const sync = (): void => {
    if (isPopup || hasTheme || !hasActiveAccent(currentConfig)) {
      teardown();
      return;
    }
    const css = buildAccentStylesheet(currentConfig);
    if (!css) {
      teardown();
      return;
    }
    active = true;
    rt.withRoot((root) => {
      if (!active) return;
      let style = rt.doc.getElementById(ID_ACCENT_STYLE) as HTMLStyleElement | null;
      if (!style) {
        style = rt.doc.createElement('style');
        style.id = ID_ACCENT_STYLE;
        (rt.doc.head || root).appendChild(style);
      }
      if (style.textContent !== css) style.textContent = css;
      startObserver();
      scanChatHosts();
    });
  };

  sync();

  return {
    apply(config) {
      currentConfig = config;
      sync();
    },
    setHasTheme(nextHasTheme) {
      if (hasTheme === nextHasTheme) return;
      hasTheme = nextHasTheme;
      sync();
    },
    scanChatHosts() {
      if (active) scheduleFullScan();
    },
    isActive: () => active,
    destroy: teardown,
  };
}
