import type { Runtime } from '../runtime.ts';

export type ActivityRuntime = Pick<Runtime, 'win' | 'doc' | 'perf' | 'setTimeout' | 'clearTimeout'>;

export interface ActivityTracker {
  readonly lastInteractionAt: () => number;
  readonly lastInputAt: () => number;
  readonly lastScrollAt: () => number;
  readonly lastSwitchAt: () => number;
  readonly markInteraction: () => void;
  readonly markSwitch: () => void;
  readonly isIdle: (minIdleMs: number) => boolean;
  readonly waitUntilIdle: (minIdleMs: number, timeoutMs?: number) => Promise<boolean>;
  readonly dispose: () => void;
}

const PASSIVE_CAPTURE: AddEventListenerOptions = { capture: true, passive: true };

export function createActivityTracker(rt: ActivityRuntime): ActivityTracker {
  const { win, doc, perf } = rt;
  let lastInteractionAt = 0;
  let lastInputAt = 0;
  let lastScrollAt = 0;
  let lastSwitchAt = 0;

  const markInteraction = (): void => {
    lastInteractionAt = perf.now();
  };

  const markInput = (): void => {
    const now = perf.now();
    lastInputAt = now;
    lastInteractionAt = now;
  };

  const markScroll = (): void => {
    const now = perf.now();
    lastScrollAt = now;
    lastInteractionAt = now;
  };

  const markSwitch = (): void => {
    const now = perf.now();
    lastSwitchAt = now;
    lastInteractionAt = now;
  };

  const isIdle = (minIdleMs: number): boolean => minIdleMs <= 0 || perf.now() - lastInteractionAt >= minIdleMs;

  const waitUntilIdle = (minIdleMs: number, timeoutMs = 2000): Promise<boolean> =>
    new Promise((resolve) => {
      const started = perf.now();
      let settled = false;
      const finish = (ok: boolean): void => {
        if (settled) return;
        settled = true;
        resolve(ok);
      };

      const step = (): void => {
        if (settled) return;
        const now = perf.now();
        const elapsed = now - started;
        const remaining = timeoutMs - elapsed;
        if (remaining <= 0) {
          finish(false);
          return;
        }
        if (!isIdle(minIdleMs)) {
          const need = minIdleMs - (now - lastInteractionAt);
          if (need > remaining) {
            finish(false);
            return;
          }
          rt.setTimeout(step, Math.max(16, Math.ceil(need)));
          return;
        }
        const ric = win?.requestIdleCallback;
        if (typeof ric === 'function') {
          ric.call(
            win,
            (deadline: IdleDeadline) => {
              if (settled) return;
              if (!isIdle(minIdleMs)) {
                step();
                return;
              }
              if (deadline.timeRemaining() > 8 || deadline.didTimeout) {
                finish(true);
                return;
              }
              step();
            },
            { timeout: Math.max(0, Math.ceil(remaining)) },
          );
          return;
        }
        rt.setTimeout(() => {
          finish(isIdle(minIdleMs));
        }, 0);
      };

      step();
    });

  if (typeof doc.addEventListener === 'function') {
    doc.addEventListener('keydown', markInput, PASSIVE_CAPTURE);
    doc.addEventListener('input', markInput, PASSIVE_CAPTURE);
    doc.addEventListener('pointerdown', markInteraction, PASSIVE_CAPTURE);
    doc.addEventListener('wheel', markScroll, PASSIVE_CAPTURE);
    doc.addEventListener('scroll', markScroll, PASSIVE_CAPTURE);
  }

  const dispose = (): void => {
    if (typeof doc.removeEventListener !== 'function') return;
    doc.removeEventListener('keydown', markInput, PASSIVE_CAPTURE);
    doc.removeEventListener('input', markInput, PASSIVE_CAPTURE);
    doc.removeEventListener('pointerdown', markInteraction, PASSIVE_CAPTURE);
    doc.removeEventListener('wheel', markScroll, PASSIVE_CAPTURE);
    doc.removeEventListener('scroll', markScroll, PASSIVE_CAPTURE);
  };

  return {
    lastInteractionAt: () => lastInteractionAt,
    lastInputAt: () => lastInputAt,
    lastScrollAt: () => lastScrollAt,
    lastSwitchAt: () => lastSwitchAt,
    markInteraction,
    markSwitch,
    isIdle,
    waitUntilIdle,
    dispose,
  };
}
