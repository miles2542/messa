import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { branchToSlug, createWorktree, linkLocalPaths, parseArgs, resolveMainRepoRoot } from '../scripts/new-worktree.mjs';

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
}

test('branchToSlug sanitizes slashes and special characters', () => {
  assert.equal(branchToSlug('feat/ctrl-tab-mru'), 'feat-ctrl-tab-mru');
  assert.equal(branchToSlug('  fix/a//b:c  '), 'fix-a-b-c');
  assert.throws(() => branchToSlug('   '), /Invalid branch name/);
  assert.throws(() => branchToSlug('..'), /Invalid branch name/);
});

test('parseArgs handles defaults and flags', () => {
  const def = parseArgs(['feat/test']);
  assert.equal(def.branch, 'feat/test');
  assert.equal(def.base, null);
  assert.equal(def.fetch, true);
  assert.equal(def.install, true);
  assert.deepEqual(def.links, ['.agents']);

  const custom = parseArgs([
    'fix/x',
    '--base',
    'HEAD',
    '--path',
    './out',
    '--no-fetch',
    '--skip-install',
    '--existing',
    '--link',
    '.env.local',
    '--json',
  ]);
  assert.equal(custom.branch, 'fix/x');
  assert.equal(custom.base, 'HEAD');
  assert.equal(custom.targetPath, './out');
  assert.equal(custom.fetch, false);
  assert.equal(custom.install, false);
  assert.equal(custom.existing, true);
  assert.equal(custom.json, true);
  assert.deepEqual(custom.links, ['.agents', '.env.local']);

  assert.throws(() => parseArgs(['--unknown']), /Unknown option/);
  assert.throws(() => parseArgs(['a', 'b']), /Unexpected positional/);
});

test('linkLocalPaths rejects escaping paths', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'messa-wt-escape-'));
  try {
    const repo = path.join(tmp, 'repo');
    const wt = path.join(tmp, 'wt');
    fs.mkdirSync(repo, { recursive: true });
    fs.mkdirSync(wt, { recursive: true });
    assert.throws(() => linkLocalPaths(repo, wt, ['../outside']), /escapes repository root/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('createWorktree creates worktree, links untracked .agents, resolves main root from nested worktree, and preserves target on remove', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'messa-wt-e2e-'));
  try {
    const repo = path.join(tmp, 'repo');
    fs.mkdirSync(repo, { recursive: true });
    git(repo, ['init', '-b', 'main']);
    git(repo, ['config', 'user.email', 'test@example.com']);
    git(repo, ['config', 'user.name', 'Test User']);
    fs.writeFileSync(path.join(repo, 'README.md'), 'hello\n');
    git(repo, ['add', 'README.md']);
    git(repo, ['commit', '-m', 'init']);

    // Exclude .agents locally (no trailing slash so POSIX symlinks match too)
    fs.appendFileSync(path.join(repo, '.git', 'info', 'exclude'), '\n/.agents\n');
    const skillFile = path.join(repo, '.agents', 'skills', 'demo', 'SKILL.md');
    fs.mkdirSync(path.dirname(skillFile), { recursive: true });
    fs.writeFileSync(skillFile, 'sentinel skill\n');

    const wt1 = path.join(tmp, 'wt-1');
    const res1 = createWorktree(
      parseArgs(['feat/one', '--path', wt1, '--no-fetch', '--skip-install']),
      repo,
    );
    assert.equal(fs.realpathSync.native(res1.repoRoot), fs.realpathSync.native(repo));
    assert.equal(fs.realpathSync.native(res1.worktreePath), fs.realpathSync.native(wt1));
    assert.equal(res1.branch, 'feat/one');
    assert.equal(res1.base, 'main');
    assert.deepEqual(res1.linked, ['.agents']);
    assert.equal(fs.readFileSync(path.join(wt1, '.agents', 'skills', 'demo', 'SKILL.md'), 'utf8'), 'sentinel skill\n');
    assert.equal(git(wt1, ['status', '--porcelain']), '', 'linked .agents must stay git-ignored');

    // Invoking from inside wt1 still resolves the main repo root and links .agents into wt2
    assert.equal(fs.realpathSync.native(resolveMainRepoRoot(wt1)), fs.realpathSync.native(repo));
    const wt2 = path.join(tmp, 'wt-2');
    const res2 = createWorktree(
      parseArgs(['feat/two', '--path', wt2, '--no-fetch', '--skip-install']),
      wt1,
    );
    assert.deepEqual(res2.linked, ['.agents']);
    assert.equal(fs.readFileSync(path.join(wt2, '.agents', 'skills', 'demo', 'SKILL.md'), 'utf8'), 'sentinel skill\n');

    // Removing the worktree leaves the main repo's .agents intact
    git(repo, ['worktree', 'remove', '--force', wt1]);
    git(repo, ['worktree', 'remove', '--force', wt2]);
    assert.equal(fs.existsSync(skillFile), true, 'main repo .agents sentinel must survive worktree removal');
    assert.equal(fs.readFileSync(skillFile, 'utf8'), 'sentinel skill\n');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

console.log(`new-worktree: ${passed}/${passed} passed`);
