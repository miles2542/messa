export type QuickToggleId =
  | 'redactMode'
  | 'soundsOn'
  | 'dnd'
  | 'darkMode'
  | 'blockTyping'
  | 'hideAvatars'
  | 'notifications';

export type DarkModePref = 'DISABLED' | 'ENABLED' | 'USE_SYSTEM';

export interface DndResume {
  resumeAtMs: number;
  /** `-1` restores indefinite DND; `> 0` restores a Unix seconds timestamp. */
  restoreMuteUntil: number;
}

export interface QuickToggleDef {
  id: QuickToggleId;
  en: string;
  vi: string;
}

export const DEFAULT_QUICK_TOGGLES: readonly QuickToggleId[] = [
  'redactMode',
  'soundsOn',
  'dnd',
  'darkMode',
];

export const ALL_QUICK_TOGGLES: readonly QuickToggleDef[] = [
  { id: 'redactMode', en: 'Redact Mode', vi: 'Chế độ che nội dung' },
  { id: 'soundsOn', en: 'Notification sounds', vi: 'Âm thanh thông báo' },
  { id: 'dnd', en: 'Do Not Disturb', vi: 'Không làm phiền' },
  { id: 'darkMode', en: 'Dark mode', vi: 'Chế độ tối' },
  { id: 'blockTyping', en: 'Block typing indicator', vi: 'Ẩn trạng thái đang nhập' },
  { id: 'hideAvatars', en: 'Hide avatars', vi: 'Ẩn ảnh đại diện' },
  { id: 'notifications', en: 'Desktop notifications', vi: 'Thông báo máy tính' },
];

export interface DndPreset {
  ms: number;
  en: string;
  vi: string;
}

export const DND_PRESETS: readonly DndPreset[] = [
  { ms: 15 * 60_000, en: '15m', vi: '15p' },
  { ms: 30 * 60_000, en: '30m', vi: '30p' },
  { ms: 60 * 60_000, en: '1h', vi: '1g' },
  { ms: 2 * 60 * 60_000, en: '2h', vi: '2g' },
  { ms: 4 * 60 * 60_000, en: '4h', vi: '4g' },
  { ms: 8 * 60 * 60_000, en: '8h', vi: '8g' },
];

export const MIN_TIMER_MS = 60_000;
export const MAX_TIMER_MS = 7 * 24 * 60 * 60_000;

const ALLOWED_SET = new Set<string>(ALL_QUICK_TOGGLES.map((t) => t.id));

export function normalizeQuickToggles(ids: unknown): QuickToggleId[] {
  if (!Array.isArray(ids)) return [...DEFAULT_QUICK_TOGGLES];
  const seen = new Set<QuickToggleId>();
  const out: QuickToggleId[] = [];
  for (const raw of ids) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (ALLOWED_SET.has(trimmed) && !seen.has(trimmed as QuickToggleId)) {
      seen.add(trimmed as QuickToggleId);
      out.push(trimmed as QuickToggleId);
    }
  }
  return out.length ? out : [...DEFAULT_QUICK_TOGGLES];
}

export function sameQuickToggleList(a: readonly QuickToggleId[], b: readonly QuickToggleId[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

export function normalizeDarkModePref(value: string | null | undefined): DarkModePref {
  if (value === 'ENABLED' || value === 'DISABLED' || value === 'USE_SYSTEM') return value;
  return 'USE_SYSTEM';
}

export interface DndState {
  active: boolean;
  kind: 'off' | 'indefinite' | 'timed-mute' | 'paused';
  untilMs: number | null;
  remainingMs: number;
}

export function getDndState(
  muteUntilSec: number | undefined,
  dndResume: DndResume | null | undefined,
  nowMs = Date.now(),
): DndState {
  const until = typeof muteUntilSec === 'number' ? muteUntilSec : 0;
  if (until < 0) {
    return { active: true, kind: 'indefinite', untilMs: null, remainingMs: 0 };
  }
  if (until > 0 && until * 1000 > nowMs) {
    const untilMs = until * 1000;
    return { active: true, kind: 'timed-mute', untilMs, remainingMs: untilMs - nowMs };
  }
  if (dndResume && dndResume.resumeAtMs > nowMs) {
    return {
      active: false,
      kind: 'paused',
      untilMs: dndResume.resumeAtMs,
      remainingMs: dndResume.resumeAtMs - nowMs,
    };
  }
  return { active: false, kind: 'off', untilMs: null, remainingMs: 0 };
}

/**
 * Picks what `muteUntil` to restore once a temporary DND pause expires.
 * If DND was already on a timed mute that still extends meaningfully past the
 * pause deadline, preserve that deadline; otherwise restore indefinite DND (-1)
 * so DND reliably turns back on when the pause finishes.
 */
export function computeRestoreMuteUntil(
  currentMuteUntilSec: number | undefined,
  resumeAtMs: number,
  nowMs = Date.now(),
): number {
  const until = typeof currentMuteUntilSec === 'number' ? currentMuteUntilSec : 0;
  if (until > 0 && until * 1000 > Math.max(nowMs, resumeAtMs) + 60_000) {
    return until;
  }
  return -1;
}

/**
 * Computes the `muteFor` ms argument when a persisted `dndResume` deadline is
 * reached, returning `null` if the original timed mute already elapsed.
 */
export function computeOverdueResumeMuteMs(resume: DndResume, nowMs = Date.now()): number | null {
  if (resume.restoreMuteUntil < 0) return -1;
  const remaining = resume.restoreMuteUntil * 1000 - nowMs;
  return remaining >= 15_000 ? remaining : null;
}

export function computeDurationMs(hours: number, minutes: number): number | null {
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;
  const h = Math.floor(hours);
  const m = Math.floor(minutes);
  if (h < 0 || m < 0) return null;
  const ms = (h * 60 + m) * 60_000;
  if (ms < MIN_TIMER_MS || ms > MAX_TIMER_MS) return null;
  return ms;
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

/**
 * Returns the next clean 30-minute boundary at least 15 minutes from `nowMs`,
 * formatted as `HH:MM` plus whether it rolled over to tomorrow.
 */
export function defaultUntilClock(nowMs = Date.now()): { time: string; day: 'today' | 'tomorrow' } {
  const now = new Date(nowMs);
  const candidate = new Date(nowMs + 15 * 60_000);
  candidate.setSeconds(0, 0);
  const mins = candidate.getMinutes();
  const rounded = mins === 0 ? 0 : mins <= 30 ? 30 : 60;
  candidate.setMinutes(rounded);
  const isTomorrow =
    candidate.getFullYear() !== now.getFullYear() ||
    candidate.getMonth() !== now.getMonth() ||
    candidate.getDate() !== now.getDate();
  return {
    time: `${pad2(candidate.getHours())}:${pad2(candidate.getMinutes())}`,
    day: isTomorrow ? 'tomorrow' : 'today',
  };
}

export interface ResolvedUntilTime {
  targetMs: number;
  durationMs: number;
  day: 'today' | 'tomorrow';
}

export function resolveUntilTime(
  timeHHMM: string,
  dayMode: 'auto' | 'today' | 'tomorrow',
  nowMs = Date.now(),
): ResolvedUntilTime | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(timeHHMM ?? '').trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;

  const target = new Date(nowMs);
  target.setSeconds(0, 0);
  target.setHours(hours, minutes, 0, 0);
  let day: 'today' | 'tomorrow' = 'today';

  if (dayMode === 'tomorrow') {
    target.setDate(target.getDate() + 1);
    day = 'tomorrow';
  } else if (target.getTime() <= nowMs + 30_000) {
    if (dayMode === 'today') return null;
    target.setDate(target.getDate() + 1);
    day = 'tomorrow';
  }

  const durationMs = target.getTime() - nowMs;
  if (durationMs < 30_000 || durationMs > MAX_TIMER_MS) return null;
  return { targetMs: target.getTime(), durationMs, day };
}

export function formatRemainingShort(ms: number, isVi: boolean): string {
  const totalMins = Math.max(0, Math.ceil(ms / 60_000));
  if (totalMins < 1) return isVi ? '<1p' : '<1m';
  const days = Math.floor(totalMins / (24 * 60));
  const hours = Math.floor((totalMins % (24 * 60)) / 60);
  const mins = totalMins % 60;
  if (days > 0) {
    if (hours > 0) return isVi ? `${days}n ${hours}g` : `${days}d ${hours}h`;
    return isVi ? `${days}n` : `${days}d`;
  }
  if (hours > 0) {
    if (mins > 0) return isVi ? `${hours}g ${mins}p` : `${hours}h ${mins}m`;
    return isVi ? `${hours}g` : `${hours}h`;
  }
  return isVi ? `${mins}p` : `${mins}m`;
}

export function formatClockLabel(epochMs: number, nowMs: number, isVi: boolean): string {
  const d = new Date(epochMs);
  const now = new Date(nowMs);
  const hhmm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return hhmm;
  const tomorrow = new Date(nowMs);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const isTomorrow =
    d.getFullYear() === tomorrow.getFullYear() &&
    d.getMonth() === tomorrow.getMonth() &&
    d.getDate() === tomorrow.getDate();
  if (isTomorrow) return isVi ? `Ngày mai ${hhmm}` : `Tomorrow ${hhmm}`;
  const datePart = `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}`;
  return `${datePart} ${hhmm}`;
}
