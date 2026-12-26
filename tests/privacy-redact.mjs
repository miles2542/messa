// Contract test for the Redact Mode composer exemption CSS rule in
// src-tauri/src/inject/features/privacy.ts.
// `node tests/privacy-redact.mjs`
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

console.log(results.join('\n'));
if (results.some((line) => line.startsWith('FAIL'))) process.exit(1);
