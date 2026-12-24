// Unit tests for Account Quick Toggles catalog, bidirectional Do Not Disturb
// timers (Duration + Until time with Today/Tomorrow rollover), and overdue
// resume calculation.
// `node tests/account-quick-toggles.mjs`
import assert from 'node:assert/strict';
import {
  ALL_QUICK_TOGGLES,
  computeDurationMs,
  computeOverdueResumeMuteMs,
  computeRestoreMuteUntil,
  DEFAULT_QUICK_TOGGLES,
  defaultUntilClock,
  formatClockLabel,
  formatRemainingShort,
  getDndState,
  MAX_TIMER_MS,
  MIN_TIMER_MS,
  normalizeDarkModePref,
  normalizeQuickToggles,
  resolveUntilTime,
} from '../src-tauri/src/inject/facebook/quick-toggles.ts';

// 1. Default catalog & sanitization
{
  assert.deepEqual([...DEFAULT_QUICK_TOGGLES], ['redactMode', 'soundsOn', 'dnd', 'darkMode']);
  assert.equal(ALL_QUICK_TOGGLES.length, 7);
  assert.deepEqual(normalizeQuickToggles(null), ['redactMode', 'soundsOn', 'dnd', 'darkMode']);
  assert.deepEqual(normalizeQuickToggles([]), ['redactMode', 'soundsOn', 'dnd', 'darkMode']);
  assert.deepEqual(
    normalizeQuickToggles(['notifications', 'bogus', 'dnd', 'notifications', 'darkMode']),
    ['notifications', 'dnd', 'darkMode'],
  );
  assert.equal(normalizeDarkModePref('ENABLED'), 'ENABLED');
  assert.equal(normalizeDarkModePref('DISABLED'), 'DISABLED');
  assert.equal(normalizeDarkModePref('USE_SYSTEM'), 'USE_SYSTEM');
  assert.equal(normalizeDarkModePref('invalid'), 'USE_SYSTEM');
}

// 2. DND state transitions (off, indefinite, timed-mute, paused)
{
  const now = 1_700_000_000_000;
  assert.deepEqual(getDndState(0, null, now), { active: false, kind: 'off', untilMs: null, remainingMs: 0 });
  assert.deepEqual(getDndState(-1, null, now), { active: true, kind: 'indefinite', untilMs: null, remainingMs: 0 });

  const futureSec = Math.floor((now + 30 * 60_000) / 1000);
  const timed = getDndState(futureSec, null, now);
  assert.equal(timed.active, true);
  assert.equal(timed.kind, 'timed-mute');
  assert.equal(timed.untilMs, futureSec * 1000);

  // Expired muteUntil + active dndResume => paused
  const paused = getDndState(0, { resumeAtMs: now + 20 * 60_000, restoreMuteUntil: -1 }, now);
  assert.equal(paused.active, false);
  assert.equal(paused.kind, 'paused');
  assert.equal(paused.remainingMs, 20 * 60_000);

  // Expired dndResume => off
  assert.equal(getDndState(0, { resumeAtMs: now - 1000, restoreMuteUntil: -1 }, now).kind, 'off');
}

// 3. Pause restore & overdue resume calculations
{
  const now = 1_700_000_000_000;
  // Indefinite DND paused for 30m -> restores indefinite (-1)
  assert.equal(computeRestoreMuteUntil(-1, now + 30 * 60_000, now), -1);
  // 4h timed DND paused for 30m -> preserves original 4h deadline
  const fourHoursSec = Math.floor((now + 4 * 60 * 60_000) / 1000);
  assert.equal(computeRestoreMuteUntil(fourHoursSec, now + 30 * 60_000, now), fourHoursSec);
  // 20m timed DND paused for 30m -> falls back to indefinite (-1) so DND turns back on
  const twentyMinsSec = Math.floor((now + 20 * 60_000) / 1000);
  assert.equal(computeRestoreMuteUntil(twentyMinsSec, now + 30 * 60_000, now), -1);

  assert.equal(computeOverdueResumeMuteMs({ resumeAtMs: now - 5000, restoreMuteUntil: -1 }, now), -1);
  assert.equal(
    computeOverdueResumeMuteMs({ resumeAtMs: now - 5000, restoreMuteUntil: Math.floor((now + 600_000) / 1000) }, now),
    600_000,
  );
  assert.equal(
    computeOverdueResumeMuteMs({ resumeAtMs: now - 5000, restoreMuteUntil: Math.floor((now + 5_000) / 1000) }, now),
    null,
  );
}

// 4. Custom duration validation
{
  assert.equal(computeDurationMs(0, 0), null);
  assert.equal(computeDurationMs(-1, 10), null);
  assert.equal(computeDurationMs(0, 1), MIN_TIMER_MS);
  assert.equal(computeDurationMs(1, 30), 90 * 60_000);
  assert.equal(computeDurationMs(168, 0), MAX_TIMER_MS);
  assert.equal(computeDurationMs(169, 0), null);
}

// 5. Until-time resolution with automatic Today / Tomorrow rollover
{
  // Local 17:40 on 2026-12-24
  const base = new Date(2026, 11, 24, 17, 40, 0, 0).getTime();

  const defClock = defaultUntilClock(base);
  assert.equal(defClock.time, '18:00');
  assert.equal(defClock.day, 'today');

  // Late night rollover (23:50 -> tomorrow 00:30)
  const late = new Date(2026, 11, 24, 23, 50, 0, 0).getTime();
  const lateClock = defaultUntilClock(late);
  assert.equal(lateClock.time, '00:30');
  assert.equal(lateClock.day, 'tomorrow');

  // Future time today
  const sameDay = resolveUntilTime('18:30', 'auto', base);
  assert.ok(sameDay);
  assert.equal(sameDay.day, 'today');
  assert.equal(sameDay.durationMs, 50 * 60_000);

  // Earlier clock time auto-rolls to tomorrow
  const nextMorning = resolveUntilTime('08:00', 'auto', base);
  assert.ok(nextMorning);
  assert.equal(nextMorning.day, 'tomorrow');
  assert.equal(nextMorning.durationMs, (14 * 60 + 20) * 60_000);

  // Explicit 'today' rejects past time; explicit 'tomorrow' pushes future clock time to tomorrow
  assert.equal(resolveUntilTime('08:00', 'today', base), null);
  const tomorrowEvening = resolveUntilTime('18:30', 'tomorrow', base);
  assert.ok(tomorrowEvening);
  assert.equal(tomorrowEvening.day, 'tomorrow');
  assert.equal(tomorrowEvening.durationMs, (24 * 60 + 50) * 60_000);

  // Bad input
  assert.equal(resolveUntilTime('25:99', 'auto', base), null);
}

// 6. EN & VI formatting
{
  const base = new Date(2026, 11, 24, 17, 40, 0, 0).getTime();
  assert.equal(formatRemainingShort(42 * 60_000, false), '42m');
  assert.equal(formatRemainingShort(42 * 60_000, true), '42p');
  assert.equal(formatRemainingShort(95 * 60_000, false), '1h 35m');
  assert.equal(formatRemainingShort(95 * 60_000, true), '1g 35p');
  assert.equal(formatClockLabel(new Date(2026, 11, 24, 18, 30).getTime(), base, false), '18:30');
  assert.equal(formatClockLabel(new Date(2026, 11, 25, 8, 0).getTime(), base, false), 'Tomorrow 08:00');
  assert.equal(formatClockLabel(new Date(2026, 11, 25, 8, 0).getTime(), base, true), 'Ngày mai 08:00');
}

console.log('PASS account-quick-toggles');
