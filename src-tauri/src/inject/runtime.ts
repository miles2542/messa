import type { FMessListenerLogEntry, FMessSocketLogEntry } from './globals.ts';
import { createEmptyPerfStats } from './theme/contract.ts';

export const LATE_MS = 2 * 60 * 1000;

export type TimerId = ReturnType<typeof globalThis.setTimeout>;
export type IntervalId = ReturnType<typeof globalThis.setInterval>;

export interface NativeTimers {
  setTimeout: (fn: (...args: never[]) => void, ms?: number) => TimerId;
  clearTimeout: (id: TimerId | number | null | undefined) => void;
  setInterval: (fn: (...args: never[]) => void, ms?: number) => IntervalId;
  clearInterval: (id: IntervalId | number | null | undefined) => void;
  requestAnimationFrame: (callback: FrameRequestCallback) => number;
  cancelAnimationFrame: (id: number) => void;
}

export interface RuntimeEnv {
  win?: Window;
  doc?: Document;
  nav?: Navigator;
  perf?: Performance;
  loc?: Location;
}

export type CurrentUserReadyListener = (userId: string, name: string) => void;

export interface Runtime {
  readonly win: Window;
  readonly doc: Document;
  readonly nav: Navigator;
  readonly perf: Performance;
  readonly loc: Location;
  readonly timers: NativeTimers;
  readonly setTimeout: NativeTimers['setTimeout'];
  readonly clearTimeout: NativeTimers['clearTimeout'];
  readonly setInterval: NativeTimers['setInterval'];
  readonly clearInterval: NativeTimers['clearInterval'];
  readonly requestAnimationFrame: NativeTimers['requestAnimationFrame'];
  readonly cancelAnimationFrame: NativeTimers['cancelAnimationFrame'];
  readonly withRoot: (use: (root: HTMLElement) => void) => void;
  readonly invoke: <T = unknown>(command: string, args?: Record<string, unknown>) => Promise<T>;
  readonly getLocale: () => string | undefined;
  readonly setLocale: (next: string | undefined) => void;
  readonly say: (en: string, vi: string) => string;
  readonly note: (kind: string, parts: unknown[]) => void;
  readonly installDebugInstrumentation: () => void;
  readonly pushError: (entry: string) => void;
  readonly currentUserId: () => string | null;
  readonly setSawFacebookLoader: (saw: boolean) => void;
  readonly setCurrentUserRegistered: (registered: boolean) => void;
  readonly setCurrentUserData: (userId: string, name: string) => void;
  readonly onCurrentUserReady: (listener: CurrentUserReadyListener) => () => void;
  readonly serverNow: () => number;
  readonly loadModules: (names: string[]) => Promise<void>;
  readonly pause: (ms: number) => Promise<void>;
  readonly within: <T>(promise: Promise<T>, ms: number) => Promise<T | null>;
  readonly waitFor: <T>(check: () => T | null | undefined | false, ms: number) => Promise<T | null>;
}

/** Lightspeed keeps 64-bit numbers as [high, low], and keys rows by their id that way. */
export const int64 = (value: unknown): bigint =>
  Array.isArray(value)
    ? (BigInt(value[0]) << 32n) + BigInt(Number(value[1]) >>> 0)
    : BigInt((value as string | number | bigint | null | undefined) ?? 0);

export const int64Key = (id: string | number | bigint): [number, number] => [
  Number(BigInt(id) >> 32n),
  Number(BigInt(id) & 0xffffffffn),
];

export const moduleFunction = <T extends (...args: never[]) => unknown>(mod: unknown): T =>
  (typeof mod === 'function' ? mod : (mod as { default?: T })?.default) as T;

export function createRuntime(env: RuntimeEnv = {}): Runtime {
  const win = env.win ?? window;
  const doc = env.doc ?? document;
  const nav = env.nav ?? navigator;
  const perf = env.perf ?? performance;
  const loc = env.loc ?? location;

  // Bind native timers immediately before Facebook scripts can swap window globals.
  const nativeSetTimeout = win.setTimeout.bind(win) as unknown as NativeTimers['setTimeout'];
  const nativeClearTimeout = win.clearTimeout.bind(win) as unknown as NativeTimers['clearTimeout'];
  const nativeSetInterval = win.setInterval.bind(win) as unknown as NativeTimers['setInterval'];
  const nativeClearInterval = win.clearInterval.bind(win) as unknown as NativeTimers['clearInterval'];
  const nativeRequestAnimationFrame: NativeTimers['requestAnimationFrame'] =
    typeof win.requestAnimationFrame === 'function'
      ? win.requestAnimationFrame.bind(win)
      : (cb) => nativeSetTimeout(() => cb(perf.now()), 16) as unknown as number;
  const nativeCancelAnimationFrame: NativeTimers['cancelAnimationFrame'] =
    typeof win.cancelAnimationFrame === 'function'
      ? win.cancelAnimationFrame.bind(win)
      : (id) => nativeClearTimeout(id);

  const timers: NativeTimers = {
    setTimeout: nativeSetTimeout,
    clearTimeout: nativeClearTimeout,
    setInterval: nativeSetInterval,
    clearInterval: nativeClearInterval,
    requestAnimationFrame: nativeRequestAnimationFrame,
    cancelAnimationFrame: nativeCancelAnimationFrame,
  };

  let locale: string | undefined;
  let noteFn: (kind: string, parts: unknown[]) => void = () => {};

  const withRoot = (use: (root: HTMLElement) => void): void => {
    if (doc.documentElement) {
      use(doc.documentElement);
      return;
    }
    const wait = new MutationObserver(() => {
      if (!doc.documentElement) return;
      wait.disconnect();
      use(doc.documentElement);
    });
    wait.observe(doc, { childList: true });
  };

  const invoke = <T = unknown>(command: string, args?: Record<string, unknown>): Promise<T> =>
    win.__TAURI_INTERNALS__
      ? win.__TAURI_INTERNALS__.invoke<T>(command, args)
      : Promise.reject(new Error('Messa bridge unavailable'));

  const pushError = (entry: string): void => {
    win.__fmessErrors?.push(entry);
  };

  const installDebugInstrumentation = (): void => {
    if (!win.__fmessDebug) return;

    win.__fmessPerfStats = createEmptyPerfStats();
    const listenerLog: FMessListenerLogEntry[] = (win.__fmessListenerLog = []);
    const WATCHED = new Set(['wheel', 'mousewheel', 'touchstart', 'touchmove', 'scroll']);
    const describe = (target: EventTarget): string => {
      if (target === win) return 'window';
      if (target === doc) return 'document';
      if (!(target instanceof Element)) return String(target);
      const role = target.getAttribute('role');
      return `${target.tagName.toLowerCase()}${target.id ? `#${target.id}` : ''}${role ? `[role=${role}]` : ''}`;
    };
    const nativeAdd = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function (type, listener, options) {
      if (WATCHED.has(type) && listenerLog.length < 500) {
        listenerLog.push({
          type,
          target: describe(this),
          passive:
            typeof options === 'object' && options !== null && 'passive' in options
              ? Boolean(options.passive)
              : null,
          capture: typeof options === 'boolean' ? options : Boolean(options?.capture),
          at: Math.round(perf.now()),
          stack: (new Error().stack || '').split('\n').slice(1, 4).join(' | ').slice(0, 300),
        });
      }
      return nativeAdd.call(this, type, listener, options);
    };

    const errors: string[] = (win.__fmessErrors = []);
    const show = (part: unknown): string => {
      if (part instanceof Error) return `${part.name}: ${part.message}`;
      if (typeof part === 'function') return '[function]';
      if (part === null || typeof part !== 'object') return String(part);
      try {
        return `[${(part as { constructor?: { name?: string } }).constructor?.name || 'object'}]`;
      } catch {
        return '[object]';
      }
    };
    noteFn = (kind: string, parts: unknown[]): void => {
      if (errors.length >= 200) return;
      const text = parts
        .map(show)
        .join(' ')
        .replace(/\?[^\s"')]*/g, '?…')
        .replace(/(\S)#[^\s"')]*/g, '$1#…')
        .slice(0, 500);
      errors.push(`${kind} ${text}`);
    };
    win.addEventListener('error', (event) => {
      const where = event.filename ? `(${event.filename}:${event.lineno})` : '';
      noteFn('error', [event.error ?? event.message, where]);
    });
    win.addEventListener('unhandledrejection', (event) => noteFn('unhandledrejection', [event.reason]));
    const nativeError = console.error;
    console.error = function (...args: unknown[]) {
      noteFn('console.error', args);
      return nativeError.apply(this, args);
    };

    const sockets: FMessSocketLogEntry[] = (win.__fmessSockets = []);
    const NativeWebSocket = win.WebSocket;
    win.WebSocket = new Proxy(NativeWebSocket, {
      construct(target, args, newTarget) {
        const socket = Reflect.construct(target, args, newTarget) as WebSocket;
        let where = String(args[0]);
        try {
          const url = new URL(where);
          where = `${url.host}${url.pathname}`;
        } catch {}
        const entry: FMessSocketLogEntry = {
          where,
          created: Date.now(),
          opened: null,
          closed: null,
          code: null,
          lastIn: null,
          ins: 0,
          lastOut: null,
          outs: 0,
        };
        if (sockets.length >= 200) sockets.shift();
        sockets.push(entry);
        socket.__fmessEntry = entry;
        socket.addEventListener('open', () => {
          entry.opened = Date.now();
        });
        socket.addEventListener('message', () => {
          entry.lastIn = Date.now();
          entry.ins += 1;
        });
        socket.addEventListener('close', (event) => {
          entry.closed = Date.now();
          entry.code = event.code;
        });
        return socket;
      },
    });
    const nativeSocketSend = NativeWebSocket.prototype.send;
    NativeWebSocket.prototype.send = function (data: string | ArrayBufferLike | Blob | ArrayBufferView) {
      const entry = this.__fmessEntry;
      if (entry) {
        entry.lastOut = Date.now();
        entry.outs += 1;
      }
      return nativeSocketSend.call(this, data as string | Blob | BufferSource);
    };
  };

  let sawFacebookLoader = false;
  let currentUserRegistered = false;
  let currentUserDefined = false;
  let currentUserData: { userId: string; name: string } | null = null;
  const currentUserListeners = new Set<CurrentUserReadyListener>();

  const readCurrentUserIdFromRequire = (): string | null => {
    try {
      const mod = win.require?.('CurrentUserInitialData');
      const rawId = mod?.USER_ID ?? mod?.default?.USER_ID;
      return rawId === undefined || rawId === null || rawId === '' ? null : String(rawId);
    } catch {
      return null;
    }
  };

  // Avoid calling require('CurrentUserInitialData') after __d is live but before it is registered,
  // which triggers Facebook's ErrorUtils three times during cold boot.
  const currentUserId = (): string | null => {
    if (!sawFacebookLoader) return readCurrentUserIdFromRequire();
    if (currentUserData?.userId) return currentUserData.userId;
    let readyInMap = false;
    try {
      const entry = (
        win.require?.('__debug') as
          | { modulesMap?: Record<string, { exports?: unknown; defaultExport?: unknown; factoryFinished?: boolean }> }
          | undefined
      )?.modulesMap?.CurrentUserInitialData;
      readyInMap = Boolean(entry?.factoryFinished);
    } catch {}
    if (currentUserDefined || currentUserRegistered || readyInMap) {
      const fresh = readCurrentUserIdFromRequire();
      if (fresh !== null) return fresh;
    }
    return null;
  };

  const setSawFacebookLoader = (saw: boolean): void => {
    sawFacebookLoader = saw;
  };

  const setCurrentUserRegistered = (registered: boolean): void => {
    currentUserRegistered = registered;
  };

  const setCurrentUserData = (userId: string, name: string): void => {
    const changed =
      !currentUserDefined ||
      !currentUserData ||
      currentUserData.userId !== userId ||
      currentUserData.name !== name;
    currentUserDefined = true;
    currentUserData = { userId, name };
    if (!changed) return;
    for (const listener of [...currentUserListeners]) listener(userId, name);
  };

  const onCurrentUserReady = (listener: CurrentUserReadyListener): (() => void) => {
    currentUserListeners.add(listener);
    if (currentUserDefined && currentUserData) {
      listener(currentUserData.userId, currentUserData.name);
    }
    return () => {
      currentUserListeners.delete(listener);
    };
  };

  const serverNow = (): number => {
    try {
      return win.require?.('ServerTime')?.getMillis?.() ?? Date.now();
    } catch {
      return Date.now();
    }
  };

  const loadModules = (names: string[]): Promise<void> =>
    new Promise((resolve, reject) => {
      const timer = nativeSetTimeout(() => reject(new Error(`could not load ${names.join(', ')}`)), 10000);
      win.require?.('Bootloader')?.loadModules(
        names,
        () => {
          nativeClearTimeout(timer);
          resolve();
        },
        'fmess',
      );
    });

  const pause = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      nativeSetTimeout(resolve, ms);
    });

  const within = <T>(promise: Promise<T>, ms: number): Promise<T | null> =>
    new Promise<T | null>((resolve, reject) => {
      let settled = false;
      const timer = nativeSetTimeout(() => {
        if (settled) return;
        settled = true;
        resolve(null);
      }, ms);
      promise.then(
        (value) => {
          if (settled) return;
          settled = true;
          nativeClearTimeout(timer);
          resolve(value);
        },
        (err) => {
          if (settled) return;
          settled = true;
          nativeClearTimeout(timer);
          reject(err);
        },
      );
    });

  const waitFor = async <T>(check: () => T | null | undefined | false, ms: number): Promise<T | null> => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise<void>((resolve) => { nativeSetTimeout(resolve, 100); })) {
      const value = check();
      if (value) return value;
    }
    return null;
  };

  return {
    win,
    doc,
    nav,
    perf,
    loc,
    timers,
    setTimeout: nativeSetTimeout,
    clearTimeout: nativeClearTimeout,
    setInterval: nativeSetInterval,
    clearInterval: nativeClearInterval,
    requestAnimationFrame: nativeRequestAnimationFrame,
    cancelAnimationFrame: nativeCancelAnimationFrame,
    withRoot,
    invoke,
    getLocale: () => locale,
    setLocale: (next) => {
      locale = next;
    },
    say: (en, vi) => (locale === 'vi' ? vi : en),
    note: (kind, parts) => noteFn(kind, parts),
    installDebugInstrumentation,
    pushError,
    currentUserId,
    setSawFacebookLoader,
    setCurrentUserRegistered,
    setCurrentUserData,
    onCurrentUserReady,
    serverNow,
    loadModules,
    pause,
    within,
    waitFor,
  };
}
