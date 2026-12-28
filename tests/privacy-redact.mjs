// Contract and runtime tests for Redact Mode in
// src-tauri/src/inject/features/privacy.ts.
// `node tests/privacy-redact.mjs`
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installPrivacy } from '../src-tauri/src/inject/features/privacy.ts';
import { ATTR_REDACT_REACTION, ATTR_REDACT_WRAP } from '../src-tauri/src/inject/theme/contract.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const privacyPath = path.resolve(__dirname, '..', 'src-tauri', 'src', 'inject', 'features', 'privacy.ts');
const source = fs.readFileSync(privacyPath, 'utf8');

const results = [];
const check = (name, ok, detail) =>
  results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(detail)}`}`);

const rulePattern =
  /html\[\$\{ATTR_REDACT\}\]\s*:is\([^)]*\[data-fmess-ui="composer"\][^)]*\)\s*\{([^}]*)\}/;
const match = source.match(rulePattern);
const ruleBody = match ? match[1] : null;

check('composer redaction exemption rule exists', ruleBody !== null, { found: Boolean(match) });
check(
  'composer exemption rule does not force color: inherit',
  ruleBody !== null && !/\bcolor\s*:\s*inherit\b/i.test(ruleBody),
  ruleBody?.trim(),
);
check(
  'composer exemption rule preserves -webkit-text-fill-color: initial',
  ruleBody !== null && /-webkit-text-fill-color\s*:\s*initial\s*!important/i.test(ruleBody),
  ruleBody?.trim(),
);
check(
  'composer exemption rule preserves user-select: auto',
  ruleBody !== null && /user-select\s*:\s*auto\s*!important/i.test(ruleBody),
  ruleBody?.trim(),
);
check('privacy.ts contains zero :has() selectors', !source.includes(':has('), source.match(/:has\([^)]*\)/g));

// Runtime test: fail-closed wrapper/reaction marking, navigation mutation skip, and teardown cleanup.
{
  const prevMO = globalThis.MutationObserver;
  const prevWS = globalThis.WebSocket;
  const prevMP = globalThis.MessagePort;
  const observers = [];
  class FakeMO {
    constructor(cb) {
      this.cb = cb;
      this.observing = false;
      observers.push(this);
    }
    observe() {
      this.observing = true;
    }
    disconnect() {
      this.observing = false;
    }
  }
  class FakeWS {}
  FakeWS.prototype.send = () => {};
  class FakeMP {}
  FakeMP.prototype.postMessage = () => {};
  globalThis.MutationObserver = FakeMO;
  globalThis.WebSocket = FakeWS;
  globalThis.MessagePort = FakeMP;

  const compound = (text) => {
    const tag = text.match(/^[a-z0-9]+/i)?.[0]?.toUpperCase() ?? null;
    const attrs = [...text.matchAll(/\[([\w-]+)(?:(\*?=)"([^"]*)")?\]/g)].map(([, n, op, v]) => [n, op, v]);
    return (el) =>
      (!tag || el.tagName === tag) &&
      attrs.every(([n, op, v]) => {
        const cur = el.getAttribute(n);
        if (cur === null) return false;
        if (!op) return true;
        return op === '*=' ? cur.includes(v) : cur === v;
      });
  };
  class El {
    constructor(tag, attrs = {}, children = []) {
      this.tagName = tag.toUpperCase();
      this.nodeType = 1;
      this.attrs = { ...attrs };
      this.children = [];
      this.parentElement = null;
      this.textContent = '';
      for (const c of children) this.append(c);
    }
    append(c) {
      c.parentElement = this;
      this.children.push(c);
    }
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
    getAttribute(k) {
      return k in this.attrs ? this.attrs[k] : null;
    }
    setAttribute(k, v) {
      this.attrs[k] = String(v);
    }
    removeAttribute(k) {
      delete this.attrs[k];
    }
    hasAttribute(k) {
      return k in this.attrs;
    }
    toggleAttribute(k, force) {
      const on = force === undefined ? !this.hasAttribute(k) : Boolean(force);
      if (on) this.setAttribute(k, '');
      else this.removeAttribute(k);
      return on;
    }
    *descendants() {
      for (const c of this.children) {
        yield c;
        yield* c.descendants();
      }
    }
    matches(sel) {
      if (sel.includes(',')) return sel.split(',').some((s) => this.matches(s));
      const parts = sel.trim().split(/\s+(?![^[]*\])/).map(compound);
      if (!parts.at(-1)(this)) return false;
      let at = parts.length - 2;
      for (let el = this.parentElement; el && at >= 0; el = el.parentElement) {
        if (parts[at](el)) at -= 1;
      }
      return at < 0;
    }
    closest(sel) {
      for (let el = this; el; el = el.parentElement) {
        if (el.matches(sel)) return el;
      }
      return null;
    }
    querySelectorAll(sel) {
      return [...this.descendants()].filter((el) => el.matches(sel));
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] ?? null;
    }
  }

  try {
    const innerDir = new El('div', { dir: 'auto' });
    const outerDir = new El('div', { dir: 'auto' }, [innerDir]);
    const leafDir = new El('div', { dir: 'auto' });
    const emojiImg = new El('img', { src: 'https://static.xx.fbcdn.net/images/emoji.php/v9/t1/1.png' });
    const reactionBtn = new El('div', { role: 'button' }, [emojiImg]);
    const plainBtn = new El('div', { role: 'button' });
    const log = new El('div', { role: 'log' }, [outerDir, leafDir, reactionBtn, plainBtn]);
    const main = new El('div', { role: 'main' }, [log]);
    const navRow = new El('div', { role: 'row' });
    const nav = new El('div', { role: 'navigation' }, [navRow]);
    const root = new El('html', {}, [nav, main]);

    let rafCalls = 0;
    const doc = {
      documentElement: root,
      createElement: (tag) => new El(tag),
      querySelector: (sel) => root.querySelector(sel),
      querySelectorAll: (sel) => root.querySelectorAll(sel),
    };
    const rt = {
      win: {},
      doc,
      withRoot: (fn) => fn(root),
      requestAnimationFrame: (fn) => {
        rafCalls += 1;
        fn();
        return rafCalls;
      },
      cancelAnimationFrame: () => {},
      setTimeout: () => 0,
      clearTimeout: () => {},
    };

    const privacy = installPrivacy(rt, { redactMode: false });
    privacy.setRedactMode(true);
    check('outer nested [dir="auto"] gets data-fmess-redact-wrap', outerDir.hasAttribute(ATTR_REDACT_WRAP));
    check('inner leaf [dir="auto"] does NOT get data-fmess-redact-wrap', !innerDir.hasAttribute(ATTR_REDACT_WRAP));
    check('standalone leaf [dir="auto"] does NOT get data-fmess-redact-wrap', !leafDir.hasAttribute(ATTR_REDACT_WRAP));
    check('reaction button with emoji.php img gets data-fmess-redact-reaction', reactionBtn.hasAttribute(ATTR_REDACT_REACTION));
    check('non-reaction button does NOT get data-fmess-redact-reaction', !plainBtn.hasAttribute(ATTR_REDACT_REACTION));

    // Mutation inside [role="navigation"] must not schedule updateRedactions rAF.
    const redactObs = observers[observers.length - 1];
    const rafBeforeNav = rafCalls;
    redactObs.cb([{ type: 'childList', target: navRow, addedNodes: [new El('span')], removedNodes: [] }]);
    check('redactWatcher ignores [role="navigation"] mutations', rafCalls === rafBeforeNav, {
      rafBeforeNav,
      rafCalls,
    });

    // Teardown cleans up data-fmess-redact-wrap and data-fmess-redact-reaction.
    privacy.setRedactMode(false);
    check(
      'setRedactMode(false) cleans up redact-wrap and redact-reaction attributes',
      !outerDir.hasAttribute(ATTR_REDACT_WRAP) && !reactionBtn.hasAttribute(ATTR_REDACT_REACTION),
      { wrap: outerDir.hasAttribute(ATTR_REDACT_WRAP), reaction: reactionBtn.hasAttribute(ATTR_REDACT_REACTION) },
    );
  } finally {
    globalThis.MutationObserver = prevMO;
    globalThis.WebSocket = prevWS;
    globalThis.MessagePort = prevMP;
  }
}

console.log(results.join('\n'));
if (results.some((line) => line.startsWith('FAIL'))) process.exit(1);
