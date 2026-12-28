import type { Runtime } from '../runtime.ts';

const RECOVER = {
  tickMs: 15_000,
  sleptMs: 5 * 60_000,
  downMs: 30_000,
  retryMs: 3_000,
  againMs: 2 * 60_000,
  chatsErrorAgainMs: 10 * 60_000,
  steadyMs: 20_000,
  settledMs: 30_000,
  stuckMs: 90_000,
  chatStuckMs: 60_000,
};

const STUCK = 'encrypted chats stuck';

export interface RecoverEnv {
  now?: () => number;
  fetchFn?: typeof fetch;
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
  AbortControllerCtor?: typeof AbortController;
}

export interface RecoverHandle {
  recover: (reason: string) => void;
}

interface GatewaySocketEntry {
  socket: WebSocket;
  since: number;
  open: boolean;
  worked: boolean;
}

export function installRecover(rt: Runtime, env: RecoverEnv = {}): RecoverHandle {
  const { win, doc, nav, loc, perf } = rt;
  const nowFn = env.now ?? (() => Date.now());
  const fetchFn = env.fetchFn ?? fetch;
  const storage = env.storage ?? sessionStorage;
  const AbortCtrl = env.AbortControllerCtor ?? AbortController;

  const recoverNote = (text: string): void => {
    rt.pushError(`recover: ${text} @${nowFn()}`);
  };

  const lastRecovery = (): { at: number; reason: string } | null => {
    try {
      return JSON.parse(storage.getItem('fmess.recovered') || 'null');
    } catch {
      return null;
    }
  };

  const gatewaySockets = new Map<string, GatewaySocketEntry>();
  if (!win.opener) {
    const Native = win.WebSocket;
    win.WebSocket = new Proxy(Native, {
      construct(target, args, newTarget) {
        const socket = Reflect.construct(target, args, newTarget) as WebSocket;
        try {
          const url = new URL(String(args[0]));
          const kind =
            url.hostname.endsWith('facebook.com') && url.pathname.startsWith('/ws/') ? url.pathname.slice(4) : null;
          if (kind) {
            const entry: GatewaySocketEntry = {
              socket,
              since: nowFn(),
              open: false,
              worked: gatewaySockets.get(kind)?.worked ?? false,
            };
            gatewaySockets.set(kind, entry);
            socket.addEventListener('open', () => {
              entry.open = true;
              entry.worked = true;
              entry.since = nowFn();
            });
            socket.addEventListener('close', () => {
              entry.open = false;
              entry.since = nowFn();
            });
          }
        } catch {}
        return socket;
      },
    });
  }

  const deadSockets = (now: number): string[] =>
    [...gatewaySockets]
      .filter(([, entry]) => entry.worked && !entry.open && now - entry.since >= RECOVER.downMs)
      .map(([kind]) => kind);

  let recovering = false;
  const typing = (): boolean => {
    const box = doc.activeElement as HTMLElement | null;
    return Boolean(box?.isContentEditable && box.textContent?.trim());
  };

  const answering = (): Promise<boolean> => {
    const timeout = new AbortCtrl();
    const timer = rt.setTimeout(() => timeout.abort(), 5_000);
    const ask: RequestInit = { cache: 'no-store', credentials: 'omit', signal: timeout.signal };
    return Promise.any([
      fetchFn('/favicon.ico', ask).then((response) => response.ok || Promise.reject(new Error(`HTTP ${response.status}`))),
      fetchFn('https://m.facebook.com/favicon.ico', { ...ask, mode: 'no-cors' }),
    ])
      .then(
        () => true,
        () => false,
      )
      .finally(() => rt.clearTimeout(timer));
  };

  const recover = (reason: string): void => {
    if (recovering || win.opener) return;
    const last = lastRecovery();
    const chats = reason === 'chats error' || reason === STUCK;
    const again = chats ? RECOVER.chatsErrorAgainMs : RECOVER.againMs;
    const recent = last && nowFn() - last.at < again && (!chats || last.reason === reason);
    const restart = recent && reason === STUCK;
    if (recent && !restart) {
      recoverNote(`not again so soon: ${reason}`);
      return;
    }
    recovering = true;
    recoverNote(reason);
    let awakeSince = nowFn();
    let lastTry = awakeSince;
    const attempt = async (): Promise<void> => {
      const now = nowFn();
      if (now - lastTry > RECOVER.retryMs + 12_000) awakeSince = now;
      lastTry = now;
      const awake = now - awakeSince >= RECOVER.steadyMs && perf.now() >= RECOVER.settledMs;
      if (awake && !typing() && nav.onLine !== false && (await answering())) {
        if (restart) {
          recoverNote('starting Messa again');
          const started = await rt.invoke('restart_for_stuck_chats', { reason }).catch(() => false);
          if (!started) {
            recoverNote(`not again so soon: ${reason}`);
            recovering = false;
          }
          return;
        }
        recoverNote('reloading');
        try {
          storage.setItem('fmess.recovered', JSON.stringify({ at: nowFn(), reason }));
        } catch {}
        loc.reload();
        return;
      }
      rt.setTimeout(attempt, RECOVER.retryMs);
    };
    attempt();
  };

  if (!win.opener) {
    const last = lastRecovery();
    if (last && nowFn() - last.at < 60_000) {
      rt.pushError(`recover: reloaded (${last.reason}) @${last.at}`);
    }
    let lastTick = nowFn();
    let answeringSince = 0;
    let stuckSince = 0;
    let chatStuckSince = 0;

    const openChatStuck = (): boolean => {
      if (doc.hidden) return false;
      return (
        /\/e2ee\/t\//.test(loc.pathname) &&
        Boolean(doc.querySelector?.('[role="main"] [role="log"] [data-visualcompletion="loading-state"]')) &&
        !doc.querySelector?.('[role="main"] [data-message-id]')
      );
    };

    const encryptedChatsStuck = (): boolean => {
      if (doc.hidden) return false;
      const rows = [
        ...(doc.querySelectorAll?.<HTMLElement>('[role="navigation"] [role="grid"] a[href*="/e2ee/t/"]') ?? []),
      ];
      if (rows.length < 3) return false;

      // Layout-free fast path: check span[dir="auto"] text before touching getBoundingClientRect/innerText.
      let loadedCount = 0;
      let emptyCount = 0;
      let canFastCheck = true;
      for (const row of rows) {
        if (row.isConnected === false) continue;
        if (typeof row.querySelectorAll !== 'function') {
          canFastCheck = false;
          break;
        }
        const spans = row.querySelectorAll('span[dir="auto"]');
        let nonEmpty = 0;
        for (const span of spans) {
          if ((span.textContent ?? '').trim()) {
            nonEmpty += 1;
            if (nonEmpty >= 2) break;
          }
        }
        if (nonEmpty >= 2) loadedCount += 1;
        else emptyCount += 1;
      }
      if (canFastCheck && loadedCount > 0 && emptyCount < 3) return false;

      const visible = rows.filter((row) => row.getBoundingClientRect().width > 0);
      return (
        visible.length >= 3 &&
        visible.every((row) => row.innerText.split('\n').filter((line) => line.trim()).length <= 1)
      );
    };

    const tick = async (now = nowFn()): Promise<void> => {
      const slept = now - lastTick - RECOVER.tickMs;
      lastTick = now;
      if (recovering) return;
      if (slept >= RECOVER.sleptMs) {
        recover(`slept ${Math.round(slept / 1000)} s`);
        return;
      }
      if (!encryptedChatsStuck() || nav.onLine === false) stuckSince = 0;
      else if (!stuckSince) stuckSince = now;
      else if (now - stuckSince >= RECOVER.stuckMs) {
        recover(STUCK);
        return;
      }
      if (!openChatStuck() || nav.onLine === false) chatStuckSince = 0;
      else if (!chatStuckSince) chatStuckSince = now;
      else if (now - chatStuckSince >= RECOVER.chatStuckMs) {
        recover(STUCK);
        return;
      }
      const dead = deadSockets(now);
      if (!dead.length || !(await answering())) {
        answeringSince = 0;
        return;
      }
      answeringSince ||= now;
      if (now - answeringSince >= RECOVER.downMs) recover(`down: ${dead.join(', ')}`);
    };

    rt.setInterval(tick, RECOVER.tickMs);

    let workerHangs: number[] = [];
    win.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
      const msg = String((event.reason as { message?: unknown } | undefined)?.message ?? event.reason);
      if (!/shared_exists_and_connected/.test(msg)) return;
      const now = nowFn();
      workerHangs = workerHangs.filter((at) => now - at < 2 * 60_000).concat(now);
      if (workerHangs.length >= 2 && !recovering) recover(STUCK);
    });

    if (win.__fmessDebug) {
      win.__fmessCheckAwake = tick;
      win.__fmessGatewaySockets = () =>
        Object.fromEntries(
          [...gatewaySockets].map(([kind, entry]) => [
            kind,
            { open: entry.open, worked: entry.worked, since: entry.since },
          ]),
        );
    }
  }

  return { recover };
}
