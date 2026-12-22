import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  acquireLease,
  attachLease,
  bumpTicket,
  createTicket,
  getLeaseInfo,
  getQueueStatus,
  isLiveMessaRunning,
  isProfileInUse,
  parsePriority,
  queuePaths,
  releaseLease,
  updateLease,
} from './app/probe-queue.mjs';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function makeTempQueueDir(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `messa-pq-${name}-`));
}

// 1. Priority parser validation
assert.equal(parsePriority('high'), 0);
assert.equal(parsePriority('HIGH'), 0);
assert.equal(parsePriority('normal'), 5);
assert.equal(parsePriority('low'), 9);
assert.equal(parsePriority('3'), 3);
assert.equal(parsePriority(0), 0);
assert.equal(parsePriority(9), 9);
assert.throws(() => parsePriority('urgent'));
assert.throws(() => parsePriority(-1));
assert.throws(() => parsePriority(10));

// 2. Priority ordering: high preempts low waiting behind an active lease
{
  const qdir = makeTempQueueDir('prio');
  try {
    const order = [];
    const holder = await acquireLease({
      queueDir: qdir,
      priority: 'normal',
      label: 'holder',
      heartbeatMs: 0,
      pollMs: 40,
    });
    assert.ok(holder.token);

    const lowP = acquireLease({
      queueDir: qdir,
      priority: 'low',
      label: 'low-waiter',
      heartbeatMs: 0,
      pollMs: 40,
    }).then((h) => {
      order.push('low');
      h.release();
    });
    await sleep(60);

    const highP = acquireLease({
      queueDir: qdir,
      priority: 'high',
      label: 'high-waiter',
      heartbeatMs: 0,
      pollMs: 40,
    }).then((h) => {
      order.push('high');
      h.release();
    });
    await sleep(80);

    const st = getQueueStatus(qdir);
    assert.equal(st.lease.label, 'holder');
    assert.equal(st.lease.alive, true);
    assert.deepEqual(
      st.waiting.map((t) => t.label),
      ['high-waiter', 'low-waiter'],
    );

    holder.release();
    await Promise.all([lowP, highP]);
    assert.deepEqual(order, ['high', 'low']);
    assert.equal(getLeaseInfo(qdir), null);
  } finally {
    fs.rmSync(qdir, { recursive: true, force: true });
  }
}

// 3. FIFO tie-breaking among equal priority
{
  const qdir = makeTempQueueDir('fifo');
  try {
    const order = [];
    const holder = await acquireLease({
      queueDir: qdir,
      priority: 'normal',
      label: 'holder',
      heartbeatMs: 0,
      pollMs: 40,
    });

    const p1 = acquireLease({
      queueDir: qdir,
      priority: 'normal',
      label: 'first',
      heartbeatMs: 0,
      pollMs: 40,
    }).then((h) => {
      order.push('first');
      h.release();
    });
    await sleep(30);

    const p2 = acquireLease({
      queueDir: qdir,
      priority: 'normal',
      label: 'second',
      heartbeatMs: 0,
      pollMs: 40,
    }).then((h) => {
      order.push('second');
      h.release();
    });
    await sleep(30);

    const p3 = acquireLease({
      queueDir: qdir,
      priority: 'normal',
      label: 'third',
      heartbeatMs: 0,
      pollMs: 40,
    }).then((h) => {
      order.push('third');
      h.release();
    });
    await sleep(60);

    holder.release();
    await Promise.all([p1, p2, p3]);
    assert.deepEqual(order, ['first', 'second', 'third']);
  } finally {
    fs.rmSync(qdir, { recursive: true, force: true });
  }
}

// 4. bump promotes a queued low ticket ahead of a normal ticket
{
  const qdir = makeTempQueueDir('bump');
  try {
    const order = [];
    const holder = await acquireLease({
      queueDir: qdir,
      priority: 'normal',
      label: 'holder',
      heartbeatMs: 0,
      pollMs: 40,
    });

    const normalP = acquireLease({
      queueDir: qdir,
      priority: 'normal',
      label: 'normal-waiter',
      heartbeatMs: 0,
      pollMs: 40,
    }).then((h) => {
      order.push('normal');
      h.release();
    });
    await sleep(30);

    const lowP = acquireLease({
      queueDir: qdir,
      priority: 'low',
      label: 'low-waiter',
      heartbeatMs: 0,
      pollMs: 40,
    }).then((h) => {
      order.push('low-bumped');
      h.release();
    });
    await sleep(60);

    const before = getQueueStatus(qdir);
    const lowTicket = before.waiting.find((t) => t.label === 'low-waiter');
    assert.ok(lowTicket);
    assert.equal(before.waiting[0].label, 'normal-waiter');

    // Promote using prefix match.
    const bumped = bumpTicket(lowTicket.id, 0, qdir);
    assert.equal(bumped.priority, 0);
    assert.throws(() => bumpTicket('nonexistent-prefix', 0, qdir));

    const after = getQueueStatus(qdir);
    assert.deepEqual(
      after.waiting.map((t) => t.label),
      ['low-waiter', 'normal-waiter'],
    );

    holder.release();
    await Promise.all([normalP, lowP]);
    assert.deepEqual(order, ['low-bumped', 'normal']);
  } finally {
    fs.rmSync(qdir, { recursive: true, force: true });
  }
}

// 5. Dead-PID ticket pruning (real exited child + PID-reuse CreationDate mismatch) without harming live lease
{
  const qdir = makeTempQueueDir('dead-prune');
  try {
    const holder = await acquireLease({
      queueDir: qdir,
      priority: 'normal',
      label: 'live-holder',
      heartbeatMs: 0,
      pollMs: 40,
    });

    // Spawn a short-lived process and wait for exit so its PID is definitely dead.
    const deadChild = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' });
    await new Promise((r) => deadChild.once('close', r));
    const deadTicket = createTicket({
      queueDir: qdir,
      priority: 'high',
      label: 'dead-pid-ticket',
      pid: deadChild.pid,
      processCreatedAt: null,
    });
    // Also simulate Windows PID reuse: live PID (ours) with a mismatched CreationDate.
    // Non-Windows stubs process CreationDate to null, so PID-reuse pruning is Windows-only.
    const checkPidReuse = process.platform === 'win32';
    const reusedTicket = checkPidReuse
      ? createTicket({
          queueDir: qdir,
          priority: 'high',
          label: 'reused-pid-ticket',
          pid: process.pid,
          processCreatedAt: '1999-01-01T00:00:00.0000000Z',
        })
      : null;

    assert.equal(fs.existsSync(deadTicket.ticketPath), true);
    if (reusedTicket) assert.equal(fs.existsSync(reusedTicket.ticketPath), true);

    // Waiter with normal priority should prune dead high-priority tickets and acquire right after holder releases.
    const waiterP = acquireLease({
      queueDir: qdir,
      priority: 'normal',
      label: 'live-waiter',
      heartbeatMs: 0,
      pollMs: 40,
    });
    await sleep(150);

    assert.equal(fs.existsSync(deadTicket.ticketPath), false, 'dead PID ticket should be pruned');
    if (reusedTicket) {
      assert.equal(fs.existsSync(reusedTicket.ticketPath), false, 'PID-reused ticket should be pruned');
    }
    assert.equal(getLeaseInfo(qdir)?.token, holder.token, 'live holder lease must remain untouched');

    holder.release();
    const waiter = await waiterP;
    assert.equal(getLeaseInfo(qdir)?.token, waiter.token);
    waiter.release();
  } finally {
    fs.rmSync(qdir, { recursive: true, force: true });
  }
}

// 6. Token ownership & stale lease recovery (refuses killing non-messa.exe child)
{
  const qdir = makeTempQueueDir('stale');
  try {
    const paths = queuePaths(qdir);
    fs.mkdirSync(paths.ticketsDir, { recursive: true });

    // Spawn a benign node sleeper as fake non-messa child; stale recovery must NOT kill it.
    const sleeper = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 10000)'], { stdio: 'ignore' });
    try {
      const deadProc = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' });
      await new Promise((r) => deadProc.once('close', r));

      fs.writeFileSync(
        paths.leasePath,
        JSON.stringify({
          token: 'stale-token-1',
          ticketId: 'old',
          priority: 5,
          label: 'crashed-holder',
          worktree: qdir,
          runnerPid: deadProc.pid,
          runnerCreatedAt: null,
          childPid: sleeper.pid,
          childCreatedAt: '2020-01-01T00:00:00.0000000Z',
          childExe: process.execPath,
          acquiredAt: new Date(Date.now() - 10000).toISOString(),
          heartbeatAt: new Date(Date.now() - 10000).toISOString(),
        }),
        'utf8',
      );

      const h = await acquireLease({
        queueDir: qdir,
        priority: 'normal',
        label: 'reclaimer',
        heartbeatMs: 0,
        pollMs: 40,
      });
      assert.notEqual(h.token, 'stale-token-1');
      assert.equal(releaseLease('wrong-token', qdir), false);
      assert.equal(updateLease('wrong-token', { label: 'hacked' }, qdir), false);
      assert.throws(() => attachLease('wrong-token', qdir));

      const attached = attachLease(h.token, qdir);
      assert.equal(attached.release(), false, 'attached handle must not release outer lease');
      assert.equal(getLeaseInfo(qdir)?.token, h.token);
      assert.equal(h.release(), true);

      // Sleeper must still be alive (never killed non-messa.exe!).
      assert.equal(sleeper.exitCode, null);
    } finally {
      try { sleeper.kill('SIGKILL'); } catch {}
    }
  } finally {
    fs.rmSync(qdir, { recursive: true, force: true });
  }
}

// 7. isLiveMessaRunning and isProfileInUse return valid structured results
{
  const live = isLiveMessaRunning();
  assert.equal(typeof live.held, 'boolean');
  assert.equal(typeof live.mutex, 'string');
  assert.ok(Array.isArray(live.processes));

  const fakeDir = path.join(os.tmpdir(), `messa-unused-profile-${Date.now()}`);
  const profileState = isProfileInUse(fakeDir);
  assert.equal(profileState.inUse, false);
  assert.ok(profileState.marker.endsWith('EBWebView'));
  assert.ok(Array.isArray(profileState.processes));
}

console.log('probe-queue: all assertions passed');
