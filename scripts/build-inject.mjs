#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..');
export const INJECT_ENTRY = path.join(REPO_ROOT, 'src-tauri', 'src', 'inject', 'index.ts');

/**
 * Finds all directed cycles among inputs in an esbuild metafile.
 * @param {import('esbuild').Metafile} metafile
 * @returns {string[][]}
 */
export function findCircularImports(metafile) {
  const inputs = metafile?.inputs ?? {};
  const visited = new Set();
  const stack = new Set();
  const pathStack = [];
  const cycles = [];

  const visit = (node) => {
    if (stack.has(node)) {
      const start = pathStack.indexOf(node);
      if (start >= 0) cycles.push([...pathStack.slice(start), node]);
      return;
    }
    if (visited.has(node)) return;
    visited.add(node);
    stack.add(node);
    pathStack.push(node);
    for (const imp of inputs[node]?.imports ?? []) {
      if (!imp.external && imp.path in inputs) visit(imp.path);
    }
    pathStack.pop();
    stack.delete(node);
  };

  for (const key of Object.keys(inputs).sort()) visit(key);
  return cycles;
}

/**
 * Bundles src-tauri/src/inject/index.ts into a browser IIFE.
 * @param {{ entryPoint?: string, minify?: boolean }} [options]
 * @returns {Promise<{ code: string, bytes: Uint8Array, metafile: import('esbuild').Metafile }>}
 */
export async function buildInject({ entryPoint = INJECT_ENTRY, minify = false } = {}) {
  const result = await esbuild.build({
    entryPoints: [entryPoint],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'chrome120',
    write: false,
    metafile: true,
    minify,
    charset: 'utf8',
    absWorkingDir: REPO_ROOT,
  });
  const output = result.outputFiles?.[0];
  if (!output) {
    throw new Error('esbuild produced no output file for inject bundle');
  }
  const bytes = output.contents;
  const code = new TextDecoder('utf-8').decode(bytes);
  return { code, bytes, metafile: result.metafile };
}

function writeIfChanged(outPath, bytes) {
  const next = Buffer.from(bytes);
  try {
    const prev = fs.readFileSync(outPath);
    if (prev.equals(next)) return false;
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, next);
  return true;
}

async function main() {
  const args = process.argv.slice(2);
  let minify = false;
  let outPath = null;
  for (const arg of args) {
    if (arg === '--minify') {
      minify = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (!outPath) {
      outPath = arg;
    } else {
      throw new Error(`Unexpected extra argument: ${arg}`);
    }
  }
  const { bytes, metafile } = await buildInject({ minify });
  const cycles = findCircularImports(metafile);
  if (cycles.length > 0) {
    const formatted = cycles.map((cycle) => `  ${cycle.join(' -> ')}`).join('\n');
    throw new Error(`Circular imports detected in inject bundle:\n${formatted}`);
  }
  if (outPath) {
    const target = path.resolve(outPath);
    writeIfChanged(target, bytes);
  } else {
    process.stdout.write(bytes);
  }
}

const isEntry = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntry) {
  main().catch((err) => {
    const msg = err?.stack || err?.message || String(err);
    process.stderr.write(`[build-inject] ${msg}\n`);
    process.exit(1);
  });
}
