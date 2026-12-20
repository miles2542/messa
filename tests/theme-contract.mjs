// Static CSS AST contract validator for built-in and starter themes.
// Imports THEME_CONTRACT and UI_MARKS directly from src-tauri/src/inject/theme/contract.ts
// via Node 24 native TypeScript stripping.
// `node tests/theme-contract.mjs`
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as csstree from 'css-tree';
import { THEME_CONTRACT, UI_MARKS } from '../src-tauri/src/inject/theme/contract.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const ALLOWED_ATTRS = new Set(THEME_CONTRACT.attributes);
const ALLOWED_UI_MARKS = new Set([...UI_MARKS.core, ...UI_MARKS.theme]);
const ALLOWED_CONFIG_VARS = new Set(THEME_CONTRACT.cssConfigVars);
const ALLOWED_RUNTIME_VARS = new Set(THEME_CONTRACT.cssRuntimeVars);
const ALLOWED_READABLE_VARS = new Set([...ALLOWED_CONFIG_VARS, ...ALLOWED_RUNTIME_VARS]);
const ALLOWED_HOOK_IDS = new Set(THEME_CONTRACT.hookIds);
const ALLOWED_HOOK_CLASSES = new Set(THEME_CONTRACT.hookClasses);

const THEMES = [
  { label: 'src-tauri/themes/teams.css', requireCoverage: true },
  { label: 'src-tauri/themes/whatsapp.css', requireCoverage: true },
  { label: 'src-tauri/themes/zalo.css', requireCoverage: true },
  { label: 'themes/starter/starter.css', requireCoverage: false },
];

function firstIdentChild(node) {
  let result = null;
  node.children?.some((child) => {
    if (child.type === 'WhiteSpace' || child.type === 'Comment') return false;
    if (child.type === 'Identifier') {
      result = child.name;
      return true;
    }
    if (child.type === 'Raw') {
      const m = child.value.trim().match(/^(--?[a-zA-Z0-9_-]+)/);
      if (m) result = m[1];
      return true;
    }
    return true;
  });
  return result;
}

function validateThemeCss(css, label) {
  const ast = csstree.parse(css, {
    parseCustomProperty: false,
    positions: true,
    filename: label,
  });

  const violations = [];
  const stats = {
    attrs: new Set(),
    uiMarks: new Set(),
    declaredVars: new Set(),
    referencedVars: new Set(),
    hookIds: new Set(),
    hookClasses: new Set(),
  };

  const addViolation = (kind, name, loc, detail) => {
    violations.push({
      kind,
      name,
      line: loc?.start?.line ?? 0,
      column: loc?.start?.column ?? 0,
      detail,
    });
  };

  const checkVarRef = (rawName, loc) => {
    if (!rawName) return;
    if (!rawName.toLowerCase().startsWith('--fmess-')) return;
    stats.referencedVars.add(rawName);
    if (!ALLOWED_READABLE_VARS.has(rawName)) {
      addViolation(
        'unknown-var',
        rawName,
        loc,
        `var(${rawName}) is not in THEME_CONTRACT.cssConfigVars or THEME_CONTRACT.cssRuntimeVars`,
      );
    }
  };

  const checkAttrRef = (rawName, loc) => {
    if (!rawName) return;
    const name = rawName.toLowerCase();
    if (!name.startsWith('data-fmess-')) return;
    stats.attrs.add(name);
    if (!ALLOWED_ATTRS.has(name)) {
      addViolation(
        'unknown-attr',
        name,
        loc,
        `attr(${rawName}) is not in THEME_CONTRACT.attributes`,
      );
    }
  };

  // Scan raw CSS values (custom properties, var() fallbacks) with css-tree's
  // tokenizer so nested var(--a, var(--b)) and attr(...) inside comments/strings
  // are handled according to CSS syntax rules.
  const scanRaw = (rawText, loc) => {
    const stack = [];
    const { Function: TokFn, Ident, WhiteSpace, Comment, LeftParenthesis, RightParenthesis } = csstree.tokenTypes;
    csstree.tokenize(rawText, (type, start, end) => {
      const top = stack.at(-1);
      if (top && top.expectIdent) {
        if (type === WhiteSpace || type === Comment) return;
        top.expectIdent = false;
        if (type === Ident) {
          const ident = rawText.slice(start, end);
          if (top.fn === 'var') checkVarRef(ident, loc);
          else if (top.fn === 'attr') checkAttrRef(ident, loc);
        }
      }
      if (type === TokFn) {
        const fnName = rawText.slice(start, end - 1).toLowerCase();
        stack.push({ fn: fnName, expectIdent: fnName === 'var' || fnName === 'attr' });
      } else if (type === LeftParenthesis) {
        stack.push({ fn: '(', expectIdent: false });
      } else if (type === RightParenthesis) {
        stack.pop();
      }
    });
  };

  csstree.walk(ast, {
    enter(node) {
      if (node.type === 'AttributeSelector') {
        const name = node.name.name.toLowerCase();
        if (!name.startsWith('data-fmess-')) return;
        stats.attrs.add(name);
        if (!ALLOWED_ATTRS.has(name)) {
          addViolation(
            'unknown-attr',
            name,
            node.loc,
            `[${name}] is not in THEME_CONTRACT.attributes`,
          );
          return;
        }
        if (name === 'data-fmess-ui' && node.value) {
          const decoded =
            node.value.type === 'String'
              ? csstree.string.decode(node.value.value)
              : node.value.name;
          if (node.matcher === '=') {
            stats.uiMarks.add(decoded);
            if (!ALLOWED_UI_MARKS.has(decoded)) {
              addViolation(
                'unknown-ui-mark',
                decoded,
                node.loc,
                `[data-fmess-ui="${decoded}"] is not in UI_MARKS.core or UI_MARKS.theme`,
              );
            }
          } else if (node.matcher === '~=') {
            for (const token of decoded.trim().split(/\s+/).filter(Boolean)) {
              stats.uiMarks.add(token);
              if (!ALLOWED_UI_MARKS.has(token)) {
                addViolation(
                  'unknown-ui-mark',
                  token,
                  node.loc,
                  `[data-fmess-ui~="${token}"] is not in UI_MARKS.core or UI_MARKS.theme`,
                );
              }
            }
          } else if (node.matcher) {
            addViolation(
              'unsupported-ui-matcher',
              `${node.matcher}${decoded}`,
              node.loc,
              `[data-fmess-ui${node.matcher}"${decoded}"] uses unsupported matcher "${node.matcher}" (use "=" or "~=")`,
            );
          }
        }
        return;
      }

      if (node.type === 'IdSelector') {
        if (!node.name.toLowerCase().startsWith('fmess-')) return;
        stats.hookIds.add(node.name);
        if (!ALLOWED_HOOK_IDS.has(node.name)) {
          addViolation(
            'unknown-hook-id',
            node.name,
            node.loc,
            `#${node.name} is not in THEME_CONTRACT.hookIds`,
          );
        }
        return;
      }

      if (node.type === 'ClassSelector') {
        if (!node.name.toLowerCase().startsWith('fmess-')) return;
        stats.hookClasses.add(node.name);
        if (!ALLOWED_HOOK_CLASSES.has(node.name)) {
          addViolation(
            'unknown-hook-class',
            node.name,
            node.loc,
            `.${node.name} is not in THEME_CONTRACT.hookClasses`,
          );
        }
        return;
      }

      if (node.type === 'Declaration') {
        const prop = node.property;
        if (prop.toLowerCase().startsWith('--fmess-')) {
          stats.declaredVars.add(prop);
          if (!ALLOWED_CONFIG_VARS.has(prop)) {
            const detail = ALLOWED_RUNTIME_VARS.has(prop)
              ? `declaring runtime-only variable ${prop} is disallowed (only THEME_CONTRACT.cssConfigVars may be declared by themes)`
              : `declaring unknown variable ${prop} is not allowed (not in THEME_CONTRACT.cssConfigVars)`;
            addViolation('illegal-declared-var', prop, node.loc, detail);
          }
        }
        return;
      }

      if (node.type === 'Function') {
        const fn = node.name.toLowerCase();
        if (fn === 'var') checkVarRef(firstIdentChild(node), node.loc);
        else if (fn === 'attr') checkAttrRef(firstIdentChild(node), node.loc);
        return;
      }

      if (node.type === 'Raw') {
        scanRaw(node.value, node.loc);
      }
    },
  });

  return { label, violations, stats };
}

function formatViolations(report) {
  return report.violations
    .map((v) => `  ${report.label}:${v.line}:${v.column} [${v.kind}] ${v.detail}`)
    .join('\n');
}

const results = [];
const check = (name, ok, detail) => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: ${detail}`}`);

// 1. Validate shipped built-in themes and starter theme.
for (const theme of THEMES) {
  const fullPath = path.join(REPO_ROOT, theme.label);
  const css = fs.readFileSync(fullPath, 'utf8');
  const report = validateThemeCss(css, theme.label);
  check(
    `${theme.label} conforms to THEME_CONTRACT`,
    report.violations.length === 0,
    `\n${formatViolations(report)}`,
  );
  if (theme.requireCoverage) {
    check(
      `${theme.label} non-empty contract coverage (${report.stats.uiMarks.size} ui marks, ${report.stats.attrs.size} attrs)`,
      report.stats.uiMarks.size >= 5 && report.stats.attrs.size >= 3,
      `uiMarks=${report.stats.uiMarks.size}, attrs=${report.stats.attrs.size}`,
    );
  }
}

// 2. Negative-control tests prove the validator rejects every contract violation.
const NEGATIVE_CONTROLS = [
  {
    name: 'rejects misspelled data-fmess-ui value',
    css: '[data-fmess-ui="composr"] { color: red; }',
    kind: 'unknown-ui-mark',
    token: 'composr',
  },
  {
    name: 'rejects misspelled data-fmess-ui value inside nested :is()/:has()',
    css: ':is([data-fmess-chats] :has([data-fmess-ui~="audio-cal"])) { color: red; }',
    kind: 'unknown-ui-mark',
    token: 'audio-cal',
  },
  {
    name: 'rejects unknown data-fmess-* attribute selector',
    css: 'html[data-fmess-bogus] body { color: red; }',
    kind: 'unknown-attr',
    token: 'data-fmess-bogus',
  },
  {
    name: 'rejects unknown attr(data-fmess-*) reference',
    css: 'div::after { content: attr(data-fmess-unknown); }',
    kind: 'unknown-attr',
    token: 'data-fmess-unknown',
  },
  {
    name: 'rejects unknown var(--fmess-*) reference',
    css: 'div { color: var(--fmess-unknown-var); }',
    kind: 'unknown-var',
    token: 'var(--fmess-unknown-var)',
  },
  {
    name: 'rejects unknown var(--fmess-*) inside custom property Raw value',
    css: ':root { --local: var(--fmess-raw-unknown); }',
    kind: 'unknown-var',
    token: '--fmess-raw-unknown',
  },
  {
    name: 'rejects unknown .fmess-* class and #fmess-* id selectors',
    css: '.fmess-unknown-class#fmess-unknown-id { color: red; }',
    expectAll: [
      { kind: 'unknown-hook-class', token: '.fmess-unknown-class' },
      { kind: 'unknown-hook-id', token: '#fmess-unknown-id' },
    ],
  },
  {
    name: 'rejects declaring a runtime-only --fmess-* variable',
    css: ':root { --fmess-hover-top: 0px; }',
    kind: 'illegal-declared-var',
    token: 'runtime-only',
  },
  {
    name: 'rejects declaring an unknown --fmess-* variable',
    css: ':root { --fmess-custom-bogus: 1; }',
    kind: 'illegal-declared-var',
    token: '--fmess-custom-bogus',
  },
  {
    name: 'rejects unknown var(--fmess-*) inside nested var() fallback',
    css: 'div { top: var(--fmess-search-top, var(--fmess-fallback-bad)); }',
    kind: 'unknown-var',
    token: '--fmess-fallback-bad',
  },
  {
    name: 'rejects substring/prefix matchers on data-fmess-ui',
    css: '[data-fmess-ui^="comp"] { color: red; }',
    kind: 'unsupported-ui-matcher',
    token: '^=',
  },
];

for (const tc of NEGATIVE_CONTROLS) {
  const report = validateThemeCss(tc.css, `<neg:${tc.name}>`);
  const expected = tc.expectAll ?? [{ kind: tc.kind, token: tc.token }];
  const ok = expected.every((exp) =>
    report.violations.some((v) => v.kind === exp.kind && v.detail.includes(exp.token)),
  );
  check(
    `negative control: ${tc.name}`,
    ok,
    `expected ${JSON.stringify(expected)}, got ${JSON.stringify(report.violations)}`,
  );
}

// 3. Sanity-check manifest invariants (no overlap between core and theme UI marks
//    or between config and runtime CSS vars).
const coreSet = new Set(UI_MARKS.core);
const overlapUi = UI_MARKS.theme.filter((m) => coreSet.has(m));
assert.equal(overlapUi.length, 0, `overlapping UI_MARKS: ${overlapUi.join(', ')}`);
const configSet = new Set(THEME_CONTRACT.cssConfigVars);
const overlapVars = THEME_CONTRACT.cssRuntimeVars.filter((v) => configSet.has(v));
assert.equal(overlapVars.length, 0, `overlapping CSS vars: ${overlapVars.join(', ')}`);
check('manifest invariants (disjoint core/theme marks and config/runtime vars)', true, '');

console.log(results.join('\n'));
if (results.some((line) => line.startsWith('FAIL'))) process.exit(1);
