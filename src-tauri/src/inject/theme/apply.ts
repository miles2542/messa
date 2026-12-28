import type { FMessFontFace, FMessSettings, FMessThemeConfig } from '../globals.ts';
import type { Runtime } from '../runtime.ts';
import { ATTR_CHATS, ID_FONT, ID_THEME } from './contract.ts';

const UNDER_EVERY_THEME = `
  html[${ATTR_CHATS}] [data-fmess-ui="composer-bar"],
  html[${ATTR_CHATS}] [data-fmess-ui="composer-bar"] > div,
  html[${ATTR_CHATS}] [data-fmess-ui="composer-bar"] > div > div { height: auto !important; }
  html[${ATTR_CHATS}] [data-fmess-ui="composer-bar"] > div { padding-bottom: 8px !important; }
`;

const cssName = (name: unknown): string =>
  String(name ?? '')
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/["\\\n]/g, '');

const buildFontCss = (font: string | null | undefined, faces: FMessFontFace[] | undefined): string | null => {
  const families = String(font ?? '')
    .split(',')
    .map(cssName)
    .filter(Boolean);
  if (!families.length) return null;
  const stack = [
    ...families.map((family) => `"${family}"`),
    'system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
    '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji"',
  ].join(', ');
  const fontFaces = (faces ?? [])
    .filter((face) => /^data:font\/(ttf|otf);base64,[A-Za-z0-9+/=]+$/.test(face.src) && /^\d+( \d+)?$/.test(face.weight))
    .map(
      (face) => `@font-face {
        font-family: "${cssName(face.family)}";
        src: url("${face.src}");
        font-weight: ${face.weight};
        font-style: ${face.style === 'italic' ? 'italic' : 'normal'};
      }`,
    );
  return `${fontFaces.join('\n')}
    html:root,
    html:root body,
    html:root :is(div, span, a, p, h1, h2, h3, h4, h5, h6, li, input, textarea, button, label) {
      font-family: ${stack} !important;
    }`;
};

export interface ThemeApplyDeps {
  onThemeApplied: (active: boolean) => void;
  onScheduleSearchSync: () => void;
}

export interface ThemeApplyHandle {
  applyTheme: (next: FMessThemeConfig | null | undefined) => void;
  applyFont: (font: string | null | undefined, faces: FMessFontFace[] | undefined) => void;
  getTheme: () => FMessThemeConfig | null;
}

export function installTheme(rt: Runtime, settings: FMessSettings, deps: ThemeApplyDeps): ThemeApplyHandle {
  const { win, doc } = rt;
  let theme: FMessThemeConfig | null = null;
  let placingTheme = false;
  let hasAppliedFont = false;
  let lastFont: string | null | undefined;
  let lastFaces: FMessFontFace[] | undefined;
  let lastFontCss: string | null = null;

  const sameFontInput = (font: string | null | undefined, faces: FMessFontFace[] | undefined): boolean => {
    if ((font ?? null) !== (lastFont ?? null)) return false;
    if (faces === lastFaces) return true;
    const a = faces ?? [];
    const b = lastFaces ?? [];
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      const fa = a[i];
      const fb = b[i];
      if (!fa || !fb) return false;
      if (
        fa.family !== fb.family ||
        fa.weight !== fb.weight ||
        fa.style !== fb.style ||
        fa.src.length !== fb.src.length ||
        fa.src !== fb.src
      ) {
        return false;
      }
    }
    return true;
  };

  const lightColours = (): string => {
    let colours = '';
    for (const sheet of doc.styleSheets) {
      let rules: CSSRuleList;
      try {
        rules = sheet.cssRules;
      } catch {
        continue;
      }
      for (const rule of rules ?? []) {
        const styleRule = rule as CSSStyleRule;
        if (!/__fb-light-mode/.test(styleRule.selectorText || '') || !(styleRule.style?.length > 100)) continue;
        for (const name of styleRule.style) {
          if (name.startsWith('--')) colours += `${name}: ${styleRule.style.getPropertyValue(name)} !important;`;
        }
      }
    }
    return colours ? `.__fb-dark-mode { ${colours} color-scheme: light; }\n` : '';
  };

  const withBody = (fn: (root: HTMLElement) => void): void => {
    rt.withRoot((root) => {
      if (doc.body) {
        fn(root);
        return;
      }
      const ObserverCtor =
        (win as unknown as { MutationObserver?: typeof MutationObserver }).MutationObserver ??
        (typeof MutationObserver === 'function' ? MutationObserver : undefined);
      if (!ObserverCtor) {
        fn(root);
        return;
      }
      if (placingTheme) return;
      placingTheme = true;
      const obs = new ObserverCtor(() => {
        if (!doc.body) return;
        obs.disconnect();
        placingTheme = false;
        fn(root);
      });
      obs.observe(root, { childList: true });
    });
  };

  const placeTheme = (root: HTMLElement): void => {
    const active = Boolean(theme);
    let style = doc.getElementById(ID_THEME) as HTMLStyleElement | null;
    if (!theme) {
      style?.remove();
    } else {
      if (!style) {
        style = doc.createElement('style');
        style.id = ID_THEME;
      }
      const css = (theme.light ? lightColours() : '') + UNDER_EVERY_THEME + (theme.css ?? '');
      if (style.textContent !== css) style.textContent = css;
      if (!style.isConnected) root.append(style);
    }
    try {
      deps.onThemeApplied(active);
    } catch {}
    try {
      deps.onScheduleSearchSync();
    } catch {}
  };

  const applyTheme = (next: FMessThemeConfig | null | undefined): void => {
    theme = next?.css && !win.opener ? next : null;
    withBody(placeTheme);
  };

  const applyFont = (font: string | null | undefined, faces: FMessFontFace[] | undefined): void => {
    if (hasAppliedFont && sameFontInput(font, faces)) {
      if (!lastFontCss || doc.getElementById(ID_FONT)?.isConnected) return;
    }
    const css = buildFontCss(font, faces);
    hasAppliedFont = true;
    lastFont = font;
    lastFaces = faces;
    lastFontCss = css;
    rt.withRoot((root) => {
      let style = doc.getElementById(ID_FONT) as HTMLStyleElement | null;
      if (!css) {
        style?.remove();
        return;
      }
      if (!style) {
        style = doc.createElement('style');
        style.id = ID_FONT;
      }
      if (style.textContent !== css) style.textContent = css;
      if (!style.isConnected) root.append(style);
    });
  };

  applyTheme(settings.theme);
  win.addEventListener('load', () => {
    if (theme?.light === true) applyTheme(theme);
  });
  applyFont(settings.font, settings.fontFaces);

  return {
    applyTheme,
    applyFont,
    getTheme: () => theme,
  };
}
