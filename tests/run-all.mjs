#!/usr/bin/env node
// Unified verification gate for Messa.
// Default mode is 100% offline with zero live-account risk:
//   1. tsc --noEmit (typecheck)
//   2. cargo test --manifest-path src-tauri/Cargo.toml
//   3. cargo build --manifest-path src-tauri/Cargo.toml (skipped with --no-build)
//   4. esbuild inject bundle + circular import check + node --check on bundle, scripts/*.mjs, and tests/**/*.mjs
//   5. All tracked Node unit suites (tests/*.mjs)
//   6. Parallel synthetic WebView2 E2E suite (tests/e2e/run-e2e.mjs)
//   7. Synthetic resilience check (tests/app/live-resilience.mjs)
// Optional flags:
//   --no-build     skips cargo build
//   --with-toast   adds tests/app/toast-smoke.mjs
//   --with-bench   adds tests/app/bench.mjs --runs 1
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildInject, findCircularImports } from '../scripts/build-inject.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function walkMjs(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkMjs(full, out);
    else if (entry.isFile() && entry.name.endsWith('.mjs')) out.push(full);
  }
  return out;
}

function runCmd(cmd, args, { label } = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const child = spawn(cmd, args, {
      cwd: REPO_ROOT,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d.toString()));
    child.stderr.on('data', (d) => (stderr += d.toString()));
    child.once('close', (code) => {
      resolve({
        label,
        ok: code === 0,
        code: code ?? 1,
        wallMs: Date.now() - t0,
        stdout,
        stderr,
      });
    });
    child.once('error', (err) => {
      resolve({
        label,
        ok: false,
        code: 1,
        wallMs: Date.now() - t0,
        stdout,
        stderr: String(err?.message || err),
      });
    });
  });
}

async function runStage(name, fn) {
  const t0 = Date.now();
  process.stderr.write(`[run-all] -> ${name}...\n`);
  try {
    const res = await fn();
    const wallMs = Date.now() - t0;
    const ok = Boolean(res.ok);
    process.stderr.write(`[run-all] <- ${name}: ${ok ? 'PASS' : 'FAIL'} (${(wallMs / 1000).toFixed(1)}s)\n`);
    if (!ok && res.detail) {
      process.stderr.write(`${res.detail}\n`);
    }
    return { name, ok, wallMs, note: res.note || '' };
  } catch (err) {
    const wallMs = Date.now() - t0;
    const msg = err?.message || String(err);
    process.stderr.write(`[run-all] <- ${name}: FAIL (${(wallMs / 1000).toFixed(1)}s)\n${msg}\n`);
    return { name, ok: false, wallMs, note: msg.slice(0, 80) };
  }
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const noBuild = args.has('--no-build');
  const withToast = args.has('--with-toast');
  const withBench = args.has('--with-bench');

  const results = [];

  // 1. TypeScript typecheck
  results.push(
    await runStage('typecheck', async () => {
      const tscBin = path.join(REPO_ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
      const res = await runCmd(process.execPath, [tscBin, '--noEmit'], { label: 'typecheck' });
      return {
        ok: res.ok,
        note: res.ok ? '0 errors' : 'type errors',
        detail: res.ok ? '' : (res.stderr || res.stdout).slice(-2000),
      };
    }),
  );

  // 2. Rust unit tests
  results.push(
    await runStage('cargo test', async () => {
      const res = await runCmd('cargo', ['test', '--manifest-path', 'src-tauri/Cargo.toml'], {
        label: 'cargo test',
      });
      const summary = res.stdout.match(/test result: .+/g)?.pop() || '';
      return {
        ok: res.ok,
        note: summary,
        detail: res.ok ? '' : (res.stderr || res.stdout).slice(-2000),
      };
    }),
  );

  // 3. Debug binary build (skipped with --no-build)
  if (!noBuild) {
    results.push(
      await runStage('cargo build', async () => {
        const res = await runCmd('cargo', ['build', '--manifest-path', 'src-tauri/Cargo.toml'], {
          label: 'cargo build',
        });
        return {
          ok: res.ok,
          note: res.ok ? 'debug binary up to date' : 'build failed',
          detail: res.ok ? '' : (res.stderr || res.stdout).slice(-2000),
        };
      }),
    );
  }

  // 4. esbuild inject bundle + circular import check + syntax checks on scripts/*.mjs and tests/**/*.mjs
  results.push(
    await runStage('syntax checks', async () => {
      const { code, metafile } = await buildInject();
      const cycles = findCircularImports(metafile);
      const failures = [];
      if (cycles.length > 0) {
        failures.push(`circular imports:\n${cycles.map((c) => `  ${c.join(' -> ')}`).join('\n')}`);
      }

      const tmpInject = path.join(os.tmpdir(), `messa-inject-check-${process.pid}.js`);
      fs.writeFileSync(tmpInject, code, 'utf8');
      try {
        const injCheck = await runCmd(process.execPath, ['--check', tmpInject]);
        if (!injCheck.ok) {
          failures.push(`inject.js: ${(injCheck.stderr || injCheck.stdout).trim()}`);
        }
      } finally {
        fs.rmSync(tmpInject, { force: true });
      }

      const mjsFiles = [
        ...walkMjs(path.join(REPO_ROOT, 'scripts')),
        ...walkMjs(path.join(REPO_ROOT, 'tests')),
      ].sort();
      for (const file of mjsFiles) {
        const c = await runCmd(process.execPath, ['--check', file]);
        if (!c.ok) {
          failures.push(`${path.relative(REPO_ROOT, file)}: ${(c.stderr || c.stdout).trim()}`);
        }
      }

      const inputCount = Object.keys(metafile?.inputs ?? {}).length;
      return {
        ok: failures.length === 0,
        note: `${inputCount} ts modules (0 cycles) + ${mjsFiles.length} mjs`,
        detail: failures.join('\n'),
      };
    }),
  );

  // 5. All tracked Node unit suites (tests/*.mjs)
  results.push(
    await runStage('node unit suites', async () => {
      const testsDir = path.join(REPO_ROOT, 'tests');
      const unitFiles = fs
        .readdirSync(testsDir)
        .filter((f) => f.endsWith('.mjs') && f !== 'run-all.mjs')
        .sort();
      const failures = [];
      for (const file of unitFiles) {
        const res = await runCmd(process.execPath, [path.join(testsDir, file)], { label: file });
        if (!res.ok) {
          failures.push(`${file}: ${(res.stderr || res.stdout).trim()}`);
        }
      }
      return {
        ok: failures.length === 0,
        note: `${unitFiles.length - failures.length}/${unitFiles.length} passed`,
        detail: failures.join('\n'),
      };
    }),
  );

  // 6. Parallel synthetic WebView2 E2E suite
  results.push(
    await runStage('synthetic e2e', async () => {
      const res = await runCmd(process.execPath, [path.join(REPO_ROOT, 'tests', 'e2e', 'run-e2e.mjs')], {
        label: 'synthetic e2e',
      });
      const passCount = (res.stdout.match(/\| PASS \|/g) || []).length;
      const failCount = (res.stdout.match(/\| FAIL \|/g) || []).length;
      return {
        ok: res.ok,
        note: `${passCount}/${passCount + failCount} passed`,
        detail: res.ok ? '' : `${res.stdout}\n${res.stderr}`.slice(-3000),
      };
    }),
  );

  // 7. Synthetic resilience check
  results.push(
    await runStage('synthetic resilience', async () => {
      const res = await runCmd(process.execPath, [path.join(REPO_ROOT, 'tests', 'app', 'live-resilience.mjs')], {
        label: 'synthetic resilience',
      });
      let note = '';
      try {
        const parsed = JSON.parse(res.stdout);
        note = `reload=+${parsed.timeOriginDeltaMs}ms, cut=${parsed.cutFailedCleanly}, restore=${parsed.restoreStatus}`;
      } catch {}
      return {
        ok: res.ok,
        note,
        detail: res.ok ? '' : `${res.stdout}\n${res.stderr}`.slice(-2000),
      };
    }),
  );

  // Optional: Windows toast AUMID smoke check
  if (withToast) {
    results.push(
      await runStage('toast smoke', async () => {
        const res = await runCmd(process.execPath, [path.join(REPO_ROOT, 'tests', 'app', 'toast-smoke.mjs')], {
          label: 'toast smoke',
        });
        let note = '';
        try {
          const parsed = JSON.parse(res.stdout);
          note = `aumid=${parsed.aumid}, prodUntouched=${parsed.productionKeyUntouched}`;
        } catch {}
        return {
          ok: res.ok,
          note,
          detail: res.ok ? '' : `${res.stdout}\n${res.stderr}`.slice(-2000),
        };
      }),
    );
  }

  // Optional: Live ON vs OFF benchmark (--runs 1)
  if (withBench) {
    results.push(
      await runStage('live bench (1 pair)', async () => {
        const res = await runCmd(
          process.execPath,
          [path.join(REPO_ROOT, 'tests', 'app', 'bench.mjs'), '--runs', '1'],
          { label: 'live bench' },
        );
        return {
          ok: res.ok,
          note: res.ok ? '1 ON/OFF pair' : 'failed',
          detail: res.ok ? '' : `${res.stdout}\n${res.stderr}`.slice(-2000),
        };
      }),
    );
  }

  console.log('\n| Stage | Result | Duration | Notes |');
  console.log('| --- | --- | ---: | --- |');
  for (const r of results) {
    console.log(`| ${r.name} | ${r.ok ? 'PASS' : 'FAIL'} | ${(r.wallMs / 1000).toFixed(1)}s | ${r.note} |`);
  }
  const allOk = results.every((r) => r.ok);
  console.log(`\n[run-all] overall=${allOk ? 'PASS' : 'FAIL'} stages=${results.filter((r) => r.ok).length}/${results.length}`);
  process.exit(allOk ? 0 : 1);
}

main().catch((err) => {
  console.error(`[run-all] fatal: ${err?.stack || err}`);
  process.exit(1);
});
