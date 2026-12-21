#!/usr/bin/env node
// Bootstrap a dedicated git worktree for Messa development:
//   1. Fetches the base ref (unless --no-fetch) and creates the worktree.
//   2. Links untracked local directories (default: .agents) from the main repo root if present.
//   3. Runs `pnpm install --frozen-lockfile` inside the new worktree (unless --skip-install).
//
// Usage:
//   node scripts/new-worktree.mjs <branch> [--base <ref>] [--path <dir>]
//     [--existing] [--no-fetch] [--skip-install] [--link <relpath>] [--json]
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_LOCAL_LINKS = ['.agents'];

export function branchToSlug(branch) {
  const slug = String(branch ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!slug || slug === '.' || slug === '..') {
    throw new Error(`Invalid branch name for worktree slug: "${branch}"`);
  }
  return slug;
}

export function parseArgs(argv) {
  const opts = {
    branch: null,
    base: null,
    targetPath: null,
    existing: false,
    fetch: true,
    install: true,
    json: false,
    help: false,
    links: [...DEFAULT_LOCAL_LINKS],
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '--existing') {
      opts.existing = true;
    } else if (arg === '--no-fetch') {
      opts.fetch = false;
    } else if (arg === '--skip-install') {
      opts.install = false;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--base') {
      const value = argv[++i];
      if (!value) throw new Error('Missing value for --base');
      opts.base = value;
    } else if (arg === '--path') {
      const value = argv[++i];
      if (!value) throw new Error('Missing value for --path');
      opts.targetPath = value;
    } else if (arg === '--link') {
      const value = argv[++i];
      if (!value) throw new Error('Missing value for --link');
      if (!opts.links.includes(value)) opts.links.push(value);
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (!opts.branch) {
      opts.branch = arg;
    } else {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }
  }

  return opts;
}

function runGit(cwd, args) {
  const res = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (res.error) throw res.error;
  return {
    ok: res.status === 0,
    status: res.status ?? 1,
    stdout: (res.stdout || '').trim(),
    stderr: (res.stderr || '').trim(),
  };
}

export function resolveMainRepoRoot(cwd) {
  const res = runGit(cwd, ['rev-parse', '--git-common-dir']);
  if (!res.ok || !res.stdout) {
    throw new Error(`Not inside a git repository (${cwd}): ${res.stderr}`);
  }
  const commonDir = path.resolve(cwd, res.stdout);
  if (path.basename(commonDir) === '.git') {
    return path.dirname(commonDir);
  }
  const top = runGit(cwd, ['rev-parse', '--show-toplevel']);
  if (!top.ok || !top.stdout) {
    throw new Error(`Could not resolve repository root: ${top.stderr}`);
  }
  return path.resolve(top.stdout);
}

function resolveInsideRoot(root, relPath) {
  const normalizedRoot = path.resolve(root);
  const resolved = path.resolve(normalizedRoot, relPath);
  const rel = path.relative(normalizedRoot, resolved);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Link path escapes repository root: "${relPath}"`);
  }
  return resolved;
}

export function linkLocalPaths(mainRepoRoot, worktreePath, relPaths = DEFAULT_LOCAL_LINKS) {
  const linked = [];
  for (const relPath of relPaths) {
    const src = resolveInsideRoot(mainRepoRoot, relPath);
    if (!fs.existsSync(src)) continue;
    const dst = resolveInsideRoot(worktreePath, relPath);
    if (fs.existsSync(dst)) continue;
    const stat = fs.statSync(src);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    if (stat.isDirectory()) {
      fs.symlinkSync(src, dst, process.platform === 'win32' ? 'junction' : 'dir');
    } else {
      fs.symlinkSync(src, dst, 'file');
    }
    linked.push(relPath);
  }
  return linked;
}

function runPnpmInstall(worktreePath) {
  const command = process.platform === 'win32' ? 'cmd.exe' : 'pnpm';
  const args =
    process.platform === 'win32'
      ? ['/d', '/s', '/c', 'pnpm install --frozen-lockfile']
      : ['install', '--frozen-lockfile'];
  const res = spawnSync(command, args, {
    cwd: worktreePath,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`pnpm install failed (exit ${res.status}):\n${res.stderr || res.stdout}`);
  }
}

export function createWorktree(options, cwd = process.cwd()) {
  if (!options.branch) {
    throw new Error('Branch name is required');
  }

  const repoRoot = resolveMainRepoRoot(cwd);
  const slug = branchToSlug(options.branch);
  const worktreePath = options.targetPath
    ? path.resolve(cwd, options.targetPath)
    : path.resolve(repoRoot, '..', `${path.basename(repoRoot)}-worktrees`, slug);

  if (fs.existsSync(worktreePath)) {
    throw new Error(`Target worktree path already exists: ${worktreePath}`);
  }

  let base = options.base;
  if (!base && !options.existing) {
    const hasOriginMain = runGit(repoRoot, ['rev-parse', '--verify', '--quiet', 'origin/main']).ok;
    base = hasOriginMain ? 'origin/main' : 'main';
  }

  if (options.fetch && base && base.startsWith('origin/')) {
    const remoteBranch = base.slice('origin/'.length);
    const fetched = runGit(repoRoot, ['fetch', 'origin', remoteBranch]);
    if (!fetched.ok) {
      throw new Error(`git fetch origin ${remoteBranch} failed: ${fetched.stderr}`);
    }
  }

  fs.mkdirSync(path.dirname(worktreePath), { recursive: true });

  const addArgs = options.existing
    ? ['worktree', 'add', worktreePath, options.branch]
    : ['worktree', 'add', '-b', options.branch, worktreePath, base];
  const added = runGit(repoRoot, addArgs);
  if (!added.ok) {
    throw new Error(`git ${addArgs.join(' ')} failed: ${added.stderr || added.stdout}`);
  }

  const linked = linkLocalPaths(repoRoot, worktreePath, options.links);
  if (options.install) {
    runPnpmInstall(worktreePath);
  }

  return {
    repoRoot,
    worktreePath,
    branch: options.branch,
    base: options.existing ? null : base,
    linked,
    installed: Boolean(options.install),
  };
}

function printUsage() {
  process.stdout.write(
    [
      'Usage: node scripts/new-worktree.mjs <branch> [options]',
      '',
      'Options:',
      '  --base <ref>       Base commit/ref (default: origin/main, or main if no origin)',
      '  --path <dir>       Worktree directory (default: ../<repo>-worktrees/<branch-slug>)',
      '  --existing         Attach an existing local branch instead of creating a new one',
      '  --no-fetch         Skip fetching origin/<base> before creating the worktree',
      '  --skip-install     Skip `pnpm install --frozen-lockfile`',
      '  --link <relpath>   Additional untracked repo-relative path to link (repeatable; .agents linked by default if present)',
      '  --json             Print result as JSON',
      '  -h, --help         Show this help message',
      '',
    ].join('\n'),
  );
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help || !opts.branch) {
      printUsage();
      process.exit(opts.help ? 0 : 1);
    }
    const result = createWorktree(opts, process.cwd());
    if (opts.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      process.stdout.write(`Worktree ready: ${result.worktreePath}\n`);
      process.stdout.write(`  branch:    ${result.branch}${result.base ? ` (from ${result.base})` : ''}\n`);
      process.stdout.write(`  linked:    ${result.linked.length ? result.linked.join(', ') : '(none)'}\n`);
      process.stdout.write(`  installed: ${result.installed ? 'pnpm install --frozen-lockfile' : 'skipped'}\n`);
    }
  } catch (err) {
    process.stderr.write(`[new-worktree] ${err?.message || err}\n`);
    process.exit(1);
  }
}
