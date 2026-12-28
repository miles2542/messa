// Unit tests for stock Messenger custom accent color engine and lifecycle.
// Run directly via: `node tests/accent.mjs`
import assert from 'node:assert/strict';
import {
  buildAccentStylesheet,
  classifyChatThemeHost,
  compositeOverHex,
  contrastRatio,
  deriveAccentTokens,
  deriveModePalette,
  hasActiveAccent,
  hexToOklch,
  installAccent,
  normalizeHex,
  oklchToHex,
  switchThumbInk,
} from '../src-tauri/src/inject/features/accent.ts';

const results = [];
function test(name, fn) {
  try {
    fn();
    results.push(`PASS ${name}`);
  } catch (err) {
    results.push(`FAIL ${name}: ${err?.message || String(err)}`);
  }
}

const PRESETS = [
  ['Indigo', '#4f46e5'],
  ['Violet', '#8b5cf6'],
  ['Rose', '#e11d48'],
  ['Amber', '#d97706'],
  ['Emerald', '#059669'],
  ['Teal', '#0d9488'],
  ['Graphite', '#3f3f46'],
  ['Petal', '#f7b2c8'],
  ['Coral Blush', '#f59b99'],
  ['Peach', '#f6a68c'],
  ['Apricot', '#f7b98e'],
  ['Lavender', '#b4a5f5'],
  ['Sage', '#86c7a8'],
];

const EXTREME_HEXES = [
  ['Neon Yellow', '#ffe600'],
  ['Near Black', '#111111'],
  ['Near White', '#f4f4f5'],
  ['Electric Mint', '#00ff88'],
  ['Pure Red', '#ff0000'],
  ['Pure White', '#ffffff'],
  ['Pure Black', '#000000'],
];

const LIGHT_BG = '#ffffff';
const DARK_BG = '#1c1d1f';

test('normalizeHex accepts 3- and 6-digit hex and rejects invalid/injection strings', () => {
  assert.equal(normalizeHex('#AbC'), '#aabbcc');
  assert.equal(normalizeHex('  #4F46E5 '), '#4f46e5');
  assert.equal(normalizeHex(''), null);
  assert.equal(normalizeHex(null), null);
  assert.equal(normalizeHex('#12345'), null);
  assert.equal(normalizeHex('#4f46e5; color: red'), null);
  assert.equal(normalizeHex('red'), null);
  assert.equal(normalizeHex('url(javascript:alert(1))'), null);
});

test('hasActiveAccent requires at least one valid color field', () => {
  assert.equal(hasActiveAccent(null), false);
  assert.equal(hasActiveAccent({}), false);
  assert.equal(hasActiveAccent({ tintIntensity: 'vivid', bubbleScope: 'all-chats' }), false);
  assert.equal(hasActiveAccent({ baseHex: 'invalid' }), false);
  assert.equal(hasActiveAccent({ baseHex: '#4f46e5' }), true);
  assert.equal(hasActiveAccent({ bubblesHex: '#f6a68c' }), true);
  assert.equal(hasActiveAccent({ linksHighlightsHex: '#059669' }), true);
  assert.equal(hasActiveAccent({ buttonsIconsHex: '#e11d48' }), true);
});

test('OKLCH round-trip preserves valid sRGB hexes within <= 2 channel steps', () => {
  for (const [, hex] of [...PRESETS, ...EXTREME_HEXES]) {
    const [L, C, H] = hexToOklch(hex);
    const back = oklchToHex(L, C, H);
    assert.match(back, /^#[0-9a-f]{6}$/);
    const dr = Math.abs(parseInt(hex.slice(1, 3), 16) - parseInt(back.slice(1, 3), 16));
    const dg = Math.abs(parseInt(hex.slice(3, 5), 16) - parseInt(back.slice(3, 5), 16));
    const db = Math.abs(parseInt(hex.slice(5, 7), 16) - parseInt(back.slice(5, 7), 16));
    assert.ok(dr <= 2 && dg <= 2 && db <= 2, `round-trip drift for ${hex} -> ${back}`);
  }
});

test('all 14 presets and extreme hexes meet WCAG contrast floors in Light and Dark modes', () => {
  for (const [label, hex] of [...PRESETS, ...EXTREME_HEXES]) {
    for (const tintIntensity of ['subtle', 'balanced', 'vivid']) {
      for (const mode of ['light', 'dark']) {
        const bg = mode === 'light' ? LIGHT_BG : DARK_BG;
        const p = deriveModePalette(mode, { baseHex: hex, tintIntensity });

        assert.ok(
          contrastRatio(p.linkText, bg) >= 4.5,
          `${label} (${mode}/${tintIntensity}) linkText ${p.linkText} vs ${bg} < 4.5`,
        );
        const deemphComposite = compositeOverHex(p.deemphasizedBg, bg);
        assert.ok(
          contrastRatio(p.deemphasizedText, deemphComposite) >= 4.5,
          `${label} (${mode}/${tintIntensity}) deemphasizedText ${p.deemphasizedText} vs ${deemphComposite} < 4.5`,
        );
        assert.ok(
          contrastRatio(p.reactionPillText, p.reactionPillBg) >= 4.5,
          `${label} (${mode}/${tintIntensity}) reactionPillText ${p.reactionPillText} vs ${p.reactionPillBg} < 4.5`,
        );
        assert.ok(
          contrastRatio(p.onBubble, p.bubbleBg) >= 4.5,
          `${label} (${mode}/${tintIntensity}) onBubble ${p.onBubble} vs ${p.bubbleBg} < 4.5`,
        );
        assert.ok(
          contrastRatio(p.onSolid, p.primaryButtonBg) >= 4.5,
          `${label} (${mode}/${tintIntensity}) onSolid ${p.onSolid} vs ${p.primaryButtonBg} < 4.5`,
        );
        assert.ok(
          contrastRatio(p.composerButtonColor, bg) >= 3.0,
          `${label} (${mode}/${tintIntensity}) composerButtonColor ${p.composerButtonColor} vs ${bg} < 3.0`,
        );
        assert.ok(
          contrastRatio(p.focusRing, bg) >= 3.0,
          `${label} (${mode}/${tintIntensity}) focusRing ${p.focusRing} vs ${bg} < 3.0`,
        );
        assert.match(
          p.reactionPillBg,
          /^#[0-9a-f]{6}$/,
          `${label} (${mode}) reactionPillBg must be opaque hex, got ${p.reactionPillBg}`,
        );
      }
    }
  }
});

test('monochrome Graphite inverts cleanly in Dark mode (#e4e4e7 / #09090b)', () => {
  const tokens = deriveAccentTokens({ baseHex: '#3f3f46' });
  assert.equal(tokens.dark.isMonochrome, true);
  assert.equal(tokens.dark.primaryButtonBg, '#e4e4e7');
  assert.equal(tokens.dark.onSolid, '#09090b');
  assert.equal(tokens.dark.bubbleBg, '#e4e4e7');
  assert.equal(tokens.dark.onBubble, '#09090b');
  assert.equal(tokens.light.onSolid, '#ffffff');
  assert.ok(contrastRatio(tokens.light.primaryButtonBg, LIGHT_BG) >= 4.5);
});

test('solid-only custom bubbles and zero neutral-chrome overrides in generated stylesheet', () => {
  const css = buildAccentStylesheet({
    baseHex: '#f6a68c',
    tintIntensity: 'balanced',
    bubbleScope: 'default-chats',
    applyToMessaMenus: true,
  });
  assert.ok(css, 'stylesheet should be non-null');
  assert.ok(css.includes('--chat-outgoing-message-background-gradient: initial !important;'));
  assert.ok(css.includes('--chat-message-text-color:'));
  assert.ok(!css.includes('--chat-outgoing-message-text-color'));
  assert.ok(!css.includes('linear-gradient('), 'must not emit custom bubble gradients');

  const forbiddenNeutralTokens = [
    '--web-wash',
    '--surface-background',
    '--card-background',
    '--messenger-card-background',
    '--chat-composer-input-background-color',
    '--mwp-message-row-background',
    '--tooltip-background',
  ];
  for (const tok of forbiddenNeutralTokens) {
    assert.ok(!css.includes(tok), `stylesheet must not override neutral token ${tok}`);
  }
});

test('bubbleScope modes emit expected selectors and custom-chat link protection', () => {
  const defCss = buildAccentStylesheet({ baseHex: '#4f46e5', bubbleScope: 'default-chats' });
  assert.ok(defCss.includes('[data-fmess-chat-theme="default"]'));
  assert.ok(defCss.includes('[data-fmess-chat-theme="custom"]'));
  assert.ok(defCss.includes('--blue-link: #0064d1;'));
  assert.ok(defCss.includes('--blue-link: #5aa7ff;'));

  const allCss = buildAccentStylesheet({ baseHex: '#4f46e5', bubbleScope: 'all-chats' });
  assert.ok(allCss.includes('[data-fmess-chat-theme="default"]'));
  assert.ok(allCss.includes('[data-fmess-chat-theme="custom"]'));
  assert.ok(!allCss.includes('--blue-link: #0064d1;'));

  const offCss = buildAccentStylesheet({ baseHex: '#4f46e5', bubbleScope: 'off' });
  assert.ok(!offCss.includes('--chat-outgoing-message-bubble-background-color'));
  assert.ok(!offCss.includes('--chat-outgoing-message-background-gradient'));
  assert.ok(!offCss.includes('--chat-message-text-color'));
  assert.ok(offCss.includes('--chat-composer-accent-color'));
  assert.ok(offCss.includes('--blue-link: #0064d1;'));
});

test('applyToMessaMenus controls Messa overlay rules', () => {
  const withMenus = buildAccentStylesheet({ baseHex: '#059669', applyToMessaMenus: true });
  assert.ok(withMenus.includes('#fmess-account-menu'));
  assert.ok(withMenus.includes('#fmess-shortcut-modal'));
  assert.ok(withMenus.includes('#fmess-action-toast'));
  assert.ok(
    withMenus.includes(
      'html:root #fmess-action-toast[data-dark="1"],\nhtml:root:is([data-fmess-dark], .__fb-dark-mode) #fmess-action-toast',
    ),
    'dark action-toast selector must cover both [data-dark="1"] and root dark classes',
  );
  assert.ok(withMenus.includes('#fmess-mru-switcher'));
  assert.ok(withMenus.includes('#fmess-shortcut-badges'));

  const withoutMenus = buildAccentStylesheet({ baseHex: '#059669', applyToMessaMenus: false });
  assert.ok(!withoutMenus.includes('#fmess-account-menu'));
  assert.ok(!withoutMenus.includes('#fmess-shortcut-modal'));
});

test('classifyChatThemeHost distinguishes stock default chats from custom-themed chats', () => {
  const makeHost = (props) => ({
    style: {
      getPropertyValue(name) {
        return props[name] || '';
      },
    },
  });

  assert.equal(
    classifyChatThemeHost(makeHost({ '--mwp-primary-theme-color': '#4E4BF5' })),
    'default',
  );
  assert.equal(
    classifyChatThemeHost(makeHost({ '--mwp-primary-theme-color': '#0084ff' })),
    'default',
  );
  assert.equal(
    classifyChatThemeHost(
      makeHost({
        '--chat-outgoing-message-background-gradient':
          'linear-gradient(#aa00ff 0%, #0070f6 100%)',
      }),
    ),
    'default',
  );
  assert.equal(
    classifyChatThemeHost(
      makeHost({
        '--mwp-primary-theme-color': '#4e4bf5',
        '--mwp-header-background-color': '#2b1a3d',
      }),
    ),
    'custom',
  );
  assert.equal(
    classifyChatThemeHost(
      makeHost({
        '--mwp-primary-theme-color': '#ff2e93',
      }),
    ),
    'custom',
  );
  assert.equal(
    classifyChatThemeHost(
      makeHost({
        '--chat-composer-background-color': '#102030',
        '--chat-outgoing-message-background-gradient':
          'linear-gradient(#aa00ff 0%, #0070f6 100%)',
      }),
    ),
    'custom',
  );
});

test('installAccent lifecycle enforces zero-bleed on Default, themes, and popups', () => {
  function makeEnv({ opener = null } = {}) {
    const styles = new Map();
    const hosts = [
      {
        attrs: new Map(),
        style: { getPropertyValue: (k) => (k === '--mwp-primary-theme-color' ? '#4e4bf5' : '') },
        getAttribute(k) { return this.attrs.get(k) ?? null; },
        setAttribute(k, v) { this.attrs.set(k, v); },
        removeAttribute(k) { this.attrs.delete(k); },
      },
      {
        attrs: new Map(),
        style: { getPropertyValue: (k) => (k === '--mwp-primary-theme-color' ? '#ff2e93' : '') },
        getAttribute(k) { return this.attrs.get(k) ?? null; },
        setAttribute(k, v) { this.attrs.set(k, v); },
        removeAttribute(k) { this.attrs.delete(k); },
      },
    ];

    const head = {
      appendChild(el) {
        styles.set(el.id, el);
      },
    };
    const doc = {
      documentElement: {},
      head,
      createElement() {
        return {
          id: '',
          textContent: '',
          remove() {
            styles.delete(this.id);
          },
        };
      },
      getElementById(id) {
        return styles.get(id) ?? null;
      },
      querySelectorAll(sel) {
        if (sel.includes('[style*=')) return hosts;
        if (sel === '[data-fmess-chat-theme]') return hosts.filter((h) => h.attrs.has('data-fmess-chat-theme'));
        return [];
      },
    };
    const rt = {
      win: { opener },
      doc,
      withRoot(fn) {
        fn(doc.documentElement);
      },
      requestAnimationFrame(fn) {
        fn();
        return 1;
      },
    };
    return { rt, styles, hosts };
  }

  // Default (no stockAccent): zero style injected
  const env1 = makeEnv();
  const ctrl1 = installAccent(env1.rt, {}, { hasTheme: false });
  assert.equal(ctrl1.isActive(), false);
  assert.equal(env1.styles.size, 0);

  // Applying stockAccent injects style and marks default vs custom hosts
  ctrl1.apply({ baseHex: '#f6a68c' });
  assert.equal(ctrl1.isActive(), true);
  assert.ok(env1.styles.has('fmess-accent'));
  assert.equal(env1.hosts[0].getAttribute('data-fmess-chat-theme'), 'default');
  assert.equal(env1.hosts[1].getAttribute('data-fmess-chat-theme'), 'custom');

  // Switching to a built-in theme removes style and clears data attributes
  ctrl1.setHasTheme(true);
  assert.equal(ctrl1.isActive(), false);
  assert.equal(env1.styles.size, 0);
  assert.equal(env1.hosts[0].getAttribute('data-fmess-chat-theme'), null);
  assert.equal(env1.hosts[1].getAttribute('data-fmess-chat-theme'), null);

  // Switching back to stock Messenger restores style immediately
  ctrl1.setHasTheme(false);
  assert.equal(ctrl1.isActive(), true);
  assert.ok(env1.styles.has('fmess-accent'));

  // Popup windows never inject stock accent
  const envPopup = makeEnv({ opener: {} });
  const ctrlPopup = installAccent(envPopup.rt, { stockAccent: { baseHex: '#4f46e5' } }, { hasTheme: false });
  assert.equal(ctrlPopup.isActive(), false);
  assert.equal(envPopup.styles.size, 0);
});

test('switchThumbInk keeps white thumbs on medium-dark tracks and dark thumbs on bright tracks', () => {
  assert.equal(switchThumbInk('#c77b63'), '#ffffff');
  assert.equal(switchThumbInk('#f6a68c'), '#09090b');
  assert.equal(switchThumbInk('#e4e4e7'), '#09090b');

  const peachTokens = deriveAccentTokens({ baseHex: '#f6a68c', applyToMessaMenus: true, applyToSettings: true });
  assert.equal(peachTokens.light.messaOverlaySwitchThumb, '#ffffff');
  assert.equal(peachTokens.light.settingsSwitchThumbOn, '#ffffff');
  assert.equal(peachTokens.dark.messaOverlaySwitchThumb, '#09090b');
  assert.equal(peachTokens.dark.settingsSwitchThumbOn, '#09090b');

  const graphiteTokens = deriveAccentTokens({ baseHex: '#3f3f46', applyToMessaMenus: true, applyToSettings: true });
  assert.equal(graphiteTokens.light.messaOverlaySwitchThumb, '#ffffff');
  assert.equal(graphiteTokens.dark.messaOverlaySwitchThumb, '#09090b');
  assert.equal(graphiteTokens.dark.settingsSwitchThumbOn, '#09090b');
});

test('MutationObserver classifies incrementally and ignores chat-list / Messa UI churn', () => {
  const prevMO = globalThis.MutationObserver;
  let capturedCb = null;
  let docQsaCalls = 0;
  let subtreeQsaCalls = 0;
  class FakeMutationObserver {
    constructor(cb) {
      capturedCb = cb;
    }
    observe() {}
    disconnect() {}
  }
  globalThis.MutationObserver = FakeMutationObserver;
  try {
    const makeNode = ({ id = '', styleText = '', props = {}, ignoredAncestor = null, children = [] } = {}) => {
      const attrs = new Map();
      if (styleText) attrs.set('style', styleText);
      let setAttrCalls = 0;
      const node = {
        nodeType: 1,
        id,
        isConnected: true,
        attrs,
        children,
        get setAttrCalls() {
          return setAttrCalls;
        },
        style: {
          getPropertyValue(k) {
            return props[k] || '';
          },
        },
        hasAttribute(k) {
          return attrs.has(k);
        },
        getAttribute(k) {
          return attrs.get(k) ?? null;
        },
        setAttribute(k, v) {
          setAttrCalls += 1;
          attrs.set(k, v);
        },
        removeAttribute(k) {
          attrs.delete(k);
        },
        closest(sel) {
          if (ignoredAncestor && sel.includes(ignoredAncestor)) return {};
          return null;
        },
        contains(other) {
          return other === this || this.children.includes(other);
        },
        querySelectorAll(sel) {
          if (sel.includes('[style*=')) {
            subtreeQsaCalls += 1;
            return this.children.filter((c) => {
              const s = c.getAttribute('style') || '';
              return s.includes('--chat-') || s.includes('--mwp-');
            });
          }
          return [];
        },
      };
      return node;
    };

    const styles = new Map();
    const doc = {
      documentElement: {},
      head: { appendChild(el) { styles.set(el.id, el); } },
      createElement() { return { id: '', textContent: '', remove() { styles.delete(this.id); } }; },
      getElementById(id) { return styles.get(id) ?? null; },
      querySelectorAll(sel) {
        if (sel.includes('[style*=')) docQsaCalls += 1;
        return [];
      },
    };
    const rt = {
      win: { opener: null },
      doc,
      withRoot(fn) { fn(doc.documentElement); },
      requestAnimationFrame(fn) { fn(); return 1; },
    };

    installAccent(rt, { stockAccent: { baseHex: '#f6a68c' } }, { hasTheme: false });
    assert.equal(docQsaCalls, 1, 'initial install runs one full-document scan');
    assert.ok(typeof capturedCb === 'function', 'observer callback registered');

    // Chat-list ([data-fmess-list]) row churn triggers 0 querySelectorAll calls and 0 attribute writes.
    const listTarget = makeNode({ ignoredAncestor: '[data-fmess-list]' });
    const listRow = makeNode({
      ignoredAncestor: '[data-fmess-list]',
      styleText: '--mwp-primary-theme-color: #4e4bf5;',
      props: { '--mwp-primary-theme-color': '#4e4bf5' },
    });
    capturedCb([{ type: 'childList', target: listTarget, addedNodes: [listRow] }]);
    capturedCb([{ type: 'attributes', target: listRow, addedNodes: [] }]);
    assert.equal(docQsaCalls, 1, 'chat-list churn must not trigger document querySelectorAll');
    assert.equal(subtreeQsaCalls, 0, 'chat-list churn must not trigger subtree querySelectorAll');
    assert.equal(listRow.setAttrCalls, 0, 'chat-list churn must not write data-fmess-chat-theme');

    // Messa UI container insertion (#fmess-*) must be ignored completely.
    const toast = makeNode({ id: 'fmess-action-toast', styleText: '--chat-foo: 1;' });
    capturedCb([{ type: 'childList', target: makeNode(), addedNodes: [toast] }]);
    assert.equal(subtreeQsaCalls, 0, 'Messa UI insertion must not trigger subtree querySelectorAll');
    assert.equal(toast.setAttrCalls, 0, 'Messa UI element must not be classified');

    // Unrelated style mutation & text-only childList mutation must be ignored.
    const plain = makeNode({ styleText: 'transform: translateY(10px);' });
    capturedCb([{ type: 'attributes', target: plain, addedNodes: [] }]);
    capturedCb([{ type: 'childList', target: makeNode(), addedNodes: [{ nodeType: 3 }] }]);
    assert.equal(docQsaCalls, 1);
    assert.equal(subtreeQsaCalls, 0);
    assert.equal(plain.setAttrCalls, 0);

    // Inline --mwp- style mutation classifies the element directly with 0 querySelectorAll calls.
    const chatHost = makeNode({
      styleText: '--mwp-primary-theme-color: #4e4bf5;',
      props: { '--mwp-primary-theme-color': '#4e4bf5' },
    });
    capturedCb([{ type: 'attributes', target: chatHost, addedNodes: [] }]);
    assert.equal(docQsaCalls, 1, 'attribute mutation must not trigger document querySelectorAll');
    assert.equal(chatHost.getAttribute('data-fmess-chat-theme'), 'default');

    // Clearing --mwp- style removes data-fmess-chat-theme.
    chatHost.attrs.set('style', 'color: inherit;');
    capturedCb([{ type: 'attributes', target: chatHost, addedNodes: [] }]);
    assert.equal(chatHost.getAttribute('data-fmess-chat-theme'), null);

    // New [role="main"] subtree insertion scans only the inserted subtree and classifies its chat host.
    const nestedCustomHost = makeNode({
      styleText: '--mwp-primary-theme-color: #ff2e93;',
      props: { '--mwp-primary-theme-color': '#ff2e93' },
    });
    const mainPane = makeNode({ children: [nestedCustomHost] });
    capturedCb([{ type: 'childList', target: makeNode(), addedNodes: [mainPane] }]);
    assert.equal(docQsaCalls, 1, 'subtree insertion must not trigger document querySelectorAll');
    assert.equal(subtreeQsaCalls, 1, 'subtree insertion scans only the inserted subtree');
    assert.equal(nestedCustomHost.getAttribute('data-fmess-chat-theme'), 'custom');
  } finally {
    globalThis.MutationObserver = prevMO;
  }
});

console.log(results.join('\n'));
if (results.some((r) => r.startsWith('FAIL'))) process.exit(1);
