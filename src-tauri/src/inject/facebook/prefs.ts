import { int64, int64Key, moduleFunction, type Runtime } from '../runtime.ts';
import { ATTR_DARK } from '../theme/contract.ts';

export interface MessengerPrefs {
  soundsOn: boolean;
  activeStatusOn: boolean | null;
  muteUntil: number;
  darkMode: string;
}

export interface SoundControllerEnv {
  HTMLMediaElementCtor?: typeof HTMLMediaElement;
  HTMLAudioElementCtor?: typeof HTMLAudioElement;
  AudioContextCtor?: typeof AudioContext;
  fetchFn?: typeof fetch;
  navigatorObj?: { platform: string };
  setTimeoutFn?: (fn: () => void, ms?: number) => unknown;
  clearTimeoutFn?: (id: unknown) => void;
  isMuted: () => boolean;
  getSoundsOn: () => boolean | undefined;
}

export interface SoundController {
  wrapSoundPlayer: (exports: Record<string, unknown>) => boolean;
  installAudioOverrides: () => void;
  shouldRing: (notification: { silent?: boolean }) => Promise<boolean>;
  getLastSound: () => { at: number; played: Promise<boolean> };
}

const MAX_SOUND_BUFFERS = 20;

export function createSoundController(env: SoundControllerEnv): SoundController {
  const MediaCtor = env.HTMLMediaElementCtor ?? HTMLMediaElement;
  const AudioCtor = env.HTMLAudioElementCtor ?? HTMLAudioElement;
  const CtxCtor = env.AudioContextCtor ?? AudioContext;
  const fetchFn = env.fetchFn ?? fetch;
  const nav = env.navigatorObj ?? navigator;
  const setTimeoutFn = env.setTimeoutFn ?? setTimeout;
  const clearTimeoutFn = env.clearTimeoutFn ?? (env.setTimeoutFn ? () => {} : (clearTimeout as (id: unknown) => void));

  const within = <T>(promise: Promise<T>, ms: number): Promise<T | null> =>
    new Promise<T | null>((resolve, reject) => {
      let settled = false;
      const timer = setTimeoutFn(() => {
        if (settled) return;
        settled = true;
        resolve(null);
      }, ms);
      promise.then(
        (value) => {
          if (settled) return;
          settled = true;
          clearTimeoutFn(timer);
          resolve(value);
        },
        (err) => {
          if (settled) return;
          settled = true;
          clearTimeoutFn(timer);
          reject(err);
        },
      );
    });

  let soundPlayerCalls = 0;
  let soundContext: AudioContext | null = null;
  let soundsPlaying = 0;
  const soundBuffers = new Map<string, Promise<AudioBuffer>>();
  const soundSources = new WeakMap<object, Set<AudioBufferSourceNode>>();
  const soundPauses = new WeakMap<object, number>();
  const pausesOf = (element: object): number => soundPauses.get(element) ?? 0;

  let lastSound: { at: number; played: Promise<boolean> } = { at: 0, played: Promise.resolve(false) };
  let quietSoundsUntil = 0;
  const ringsHere = /^Win/.test(nav.platform);

  const playSound = async (element: HTMLAudioElement): Promise<void> => {
    const pauses = pausesOf(element);
    const src = element.currentSrc || element.src;
    soundContext ??= new CtxCtor();
    let buffer = soundBuffers.get(src);
    if (buffer) {
      soundBuffers.delete(src);
      soundBuffers.set(src, buffer);
    } else {
      const pending = fetchFn(src)
        .then((response) => (response.ok ? response.arrayBuffer() : Promise.reject(new Error(`HTTP ${response.status}`))))
        .then((data) => soundContext!.decodeAudioData(data));
      buffer = pending;
      soundBuffers.set(src, pending);
      while (soundBuffers.size > MAX_SOUND_BUFFERS) {
        const oldest = soundBuffers.keys().next().value;
        if (oldest === undefined) break;
        soundBuffers.delete(oldest);
      }
      pending.catch(() => {
        if (soundBuffers.get(src) === pending) soundBuffers.delete(src);
      });
    }
    const awake = within(soundContext.resume(), 1000);
    const [data] = await Promise.all([buffer, awake]);
    if (pausesOf(element) !== pauses) return;
    if (soundContext.state !== 'running') throw new Error(`audio ${soundContext.state}`);
    const source = soundContext.createBufferSource();
    const gain = soundContext.createGain();
    source.buffer = data;
    gain.gain.value = element.muted ? 0 : element.volume;
    source.connect(gain).connect(soundContext.destination);
    let sources = soundSources.get(element);
    if (!sources) {
      sources = new Set();
      soundSources.set(element, sources);
    }
    sources.add(source);
    soundsPlaying += 1;
    source.onended = () => {
      sources!.delete(source);
      if (--soundsPlaying === 0) soundContext!.suspend().catch(() => {});
    };
    source.start();
  };

  const wrapSoundPlayer = (exports: Record<string, unknown>): boolean => {
    const play = exports.play;
    if (typeof play !== 'function') return false;
    exports.play = function (this: unknown, ...args: unknown[]) {
      soundPlayerCalls += 1;
      try {
        return play.apply(this, args);
      } finally {
        soundPlayerCalls -= 1;
      }
    };
    return true;
  };

  const installAudioOverrides = (): void => {
    const nativePlay = MediaCtor.prototype.play;
    const nativePause = MediaCtor.prototype.pause;
    MediaCtor.prototype.play = function (this: HTMLMediaElement, ...args: unknown[]) {
      const audio = this as HTMLAudioElement;
      const isSound = soundPlayerCalls > 0 && audio instanceof AudioCtor && Boolean(audio.src) && !audio.loop && !audio.srcObject;
      if (!isSound) return nativePlay.apply(this, args as []);
      if (env.isMuted() || Date.now() < quietSoundsUntil) return Promise.resolve();
      const pauses = pausesOf(audio);
      let played = false;
      const playing = playSound(audio)
        .then(() => {
          played = pausesOf(audio) === pauses;
        })
        .catch(() =>
          pausesOf(audio) === pauses
            ? nativePlay.apply(this, args as []).then(() => {
                played = true;
              })
            : undefined,
        );
      lastSound = {
        at: Date.now(),
        played: playing.then(
          () => played,
          () => false,
        ),
      };
      return playing;
    };
    MediaCtor.prototype.pause = function (this: HTMLMediaElement, ...args: unknown[]) {
      if (this instanceof AudioCtor) {
        soundPauses.set(this, pausesOf(this) + 1);
        for (const source of soundSources.get(this) ?? []) {
          try {
            source.stop();
          } catch {}
        }
      }
      return nativePause.apply(this, args as []);
    };
  };

  const shouldRing = async (notification: { silent?: boolean }): Promise<boolean> => {
    if (!ringsHere || notification.silent || env.getSoundsOn() === false || env.isMuted()) return false;
    const sound = lastSound;
    const rings = Date.now() - sound.at > 3000 || !(await within(sound.played, 1500));
    if (rings) quietSoundsUntil = Date.now() + 3000;
    return rings;
  };

  return {
    wrapSoundPlayer,
    installAudioOverrides,
    shouldRing,
    getLastSound: () => lastSound,
  };
}

export interface MessengerPrefsHandle {
  isMuted: () => boolean;
  getPrefs: () => MessengerPrefs | null;
  subscribe: (listener: (prefs: MessengerPrefs) => void) => () => void;
}

const FAST_PREF_MODULES = ['CometDarkMode', 'LSDatabaseSingleton'];
const PREF_MODULES = [
  'CometRelayEnvironment',
  'relay-runtime',
  'resolveActiveStatus',
  'CometDarkMode',
  'LSDatabaseSingleton',
];
const FULL_LOAD_DEFER_MS = 15_000;
const FOCUS_THROTTLE_MS = 60_000;
const POLL_INTERVAL_MS = 120_000;
const NOTIFICATION_PREF_DEBOUNCE_MS = 500;
const REQL_PREF_RETRY_MS = 3_000;
const REQL_PREF_MAX_TRIES = 10;

export function installMessengerPrefs(
  rt: Runtime,
  deps: { soundController: SoundController; setMutedGetter?: (fn: () => boolean) => void },
): MessengerPrefsHandle {
  const { win, doc } = rt;
  let messengerPrefs: MessengerPrefs | null = null;
  let reportedPrefs = '';
  let clearedLocalMute = false;
  let dialogLoaded = false;
  let dialogLoadPromise: Promise<void> | null = null;
  let fullLoadTimer: ReturnType<typeof rt.setTimeout> | 0 = 0;
  let lastFocusReportAt = 0;
  const listeners = new Set<(prefs: MessengerPrefs) => void>();

  const notifyListeners = (prefs: MessengerPrefs): void => {
    for (const fn of [...listeners]) {
      try {
        fn(prefs);
      } catch {}
    }
  };

  const isMuted = (): boolean => {
    const until = messengerPrefs?.muteUntil ?? 0;
    return until < 0 || until * 1000 > Date.now();
  };
  deps.setMutedGetter?.(isMuted);

  const clearFullLoadTimer = (): void => {
    if (!fullLoadTimer) return;
    rt.clearTimeout(fullLoadTimer);
    fullLoadTimer = 0;
  };

  const loadPreferences = (): Promise<void> => {
    clearFullLoadTimer();
    if (dialogLoaded) return Promise.resolve();
    if (!dialogLoadPromise) {
      dialogLoadPromise = (async () => {
        await rt.loadModules(['MWInboxSettingsDialog.entrypoint']);
        await win.require?.('MWInboxSettingsDialog.entrypoint').root.load();
        dialogLoaded = true;
      })().catch((err) => {
        dialogLoadPromise = null;
        throw err;
      });
    }
    return dialogLoadPromise;
  };

  const readFastMessengerPrefs = async (): Promise<MessengerPrefs | null> => {
    const me = rt.currentUserId();
    if (!me) return null;
    await rt.loadModules(FAST_PREF_MODULES);
    const [darkMode, database] = FAST_PREF_MODULES.map((name) => win.require?.(name));
    const db = await database.LSDatabaseSingleton;
    const notifications = await db.tables.notification_settings.get(int64Key(me));
    if (!notifications) return null;
    return {
      soundsOn: messengerPrefs?.soundsOn ?? true,
      activeStatusOn: messengerPrefs?.activeStatusOn ?? null,
      muteUntil: Number(int64(notifications.globalMuteUntil)),
      darkMode: darkMode.getDarkModeSetting(),
    };
  };

  const readMessengerPrefs = async (): Promise<MessengerPrefs | null> => {
    const me = rt.currentUserId();
    if (!me) return null;
    await loadPreferences();
    await rt.loadModules(PREF_MODULES);
    const [env, relay, resolveActiveStatus, darkMode, database] = PREF_MODULES.map((name) => win.require?.(name));
    const query = win.require?.('useCometHomeChatSettingsQuery.graphql');
    const { viewer } = (await relay.fetchQuery(env, query, {}, { fetchPolicy: 'store-or-network' }).toPromise()) ?? {};
    const db = await database.LSDatabaseSingleton;
    const notifications = await db.tables.notification_settings.get(int64Key(me));
    if (!notifications) return null;
    return {
      soundsOn: viewer?.chat_sounds_on ?? true,
      activeStatusOn: viewer
        ? (moduleFunction(resolveActiveStatus) as (...args: unknown[]) => boolean)(
            viewer.chat_visibility,
            viewer.chat_visibility_on_messenger,
            viewer.chat_visibility_on_facebook,
          )
        : null,
      muteUntil: Number(int64(notifications.globalMuteUntil)),
      darkMode: darkMode.getDarkModeSetting(),
    };
  };

  const clearLocalMute = async (): Promise<void> => {
    clearedLocalMute = true;
    await rt.loadModules(['MessengerNotificationsWriter']);
    win.require?.('MessengerNotificationsWriter').updateMute(rt.currentUserId(), 0);
  };

  const systemDark = matchMedia('(prefers-color-scheme: dark)');
  const syncDark = (): void => {
    const marks = doc.documentElement?.classList;
    const setting = messengerPrefs?.darkMode;
    const dark = marks?.contains('__fb-dark-mode')
      ? true
      : marks?.contains('__fb-light-mode')
        ? false
        : setting === 'ENABLED' ||
          (setting === 'DISABLED'
            ? false
            : setting === 'USE_SYSTEM'
              ? systemDark.matches
              : (win.__fmessDark ?? systemDark.matches));
    rt.withRoot((root) => {
      if (root.hasAttribute(ATTR_DARK) !== Boolean(dark)) root.toggleAttribute(ATTR_DARK, Boolean(dark));
    });
  };
  syncDark();
  systemDark.addEventListener('change', syncDark);
  rt.withRoot((root) => new MutationObserver(syncDark).observe(root, { attributes: true, attributeFilter: ['class'] }));

  const reportPrefs = async (reader: () => Promise<MessengerPrefs | null>): Promise<boolean> => {
    const prefs = await reader().catch(() => null);
    if (!prefs) return false;
    messengerPrefs = prefs;
    syncDark();
    notifyListeners(prefs);
    if (!isMuted() && !clearedLocalMute) clearLocalMute().catch(() => {});
    const json = JSON.stringify(prefs);
    if (json === reportedPrefs) return true;
    reportedPrefs = json;
    win.__TAURI_INTERNALS__?.invoke('sync_messenger_prefs', { prefs }).catch(() => {});
    return true;
  };

  const reportFastMessengerPrefs = (): Promise<boolean> => reportPrefs(readFastMessengerPrefs);
  const reportMessengerPrefs = (): Promise<boolean> => {
    clearFullLoadTimer();
    return reportPrefs(readMessengerPrefs);
  };

  if (win.__fmessDebug) {
    win.__fmessReadMessengerPrefs = readMessengerPrefs;
    win.__fmessReportMessengerPrefs = reportMessengerPrefs;
  }

  const reportFastOnceRead = async (tries = 0): Promise<void> => {
    if (!(await reportFastMessengerPrefs()) && tries < 20) rt.setTimeout(() => reportFastOnceRead(tries + 1), 3000);
  };
  const scheduleFullLoad = (): void => {
    if (dialogLoaded) return;
    clearFullLoadTimer();
    fullLoadTimer = rt.setTimeout(() => {
      fullLoadTimer = 0;
      const run = () => {
        void reportMessengerPrefs();
      };
      const ric = (
        win as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }
      ).requestIdleCallback;
      if (typeof ric === 'function') ric(run, { timeout: 5000 });
      else run();
    }, FULL_LOAD_DEFER_MS);
  };
  if (!win.opener) {
    let notificationUnsub: (() => void) | null = null;
    let notificationDebounceTimer: ReturnType<typeof rt.setTimeout> | 0 = 0;
    let fallbackPollTimer: ReturnType<typeof rt.setInterval> | 0 = 0;

    const stopFallbackPoll = (): void => {
      if (!fallbackPollTimer) return;
      rt.clearInterval(fallbackPollTimer);
      fallbackPollTimer = 0;
    };

    const startFallbackPoll = (): void => {
      if (fallbackPollTimer || notificationUnsub) return;
      fallbackPollTimer = rt.setInterval(() => {
        void (dialogLoaded ? reportMessengerPrefs() : reportFastMessengerPrefs());
      }, POLL_INTERVAL_MS);
    };

    // Keep notification/mute sync active even while hidden to tray.
    const scheduleNotificationPrefRefresh = (): void => {
      if (notificationDebounceTimer) rt.clearTimeout(notificationDebounceTimer);
      notificationDebounceTimer = rt.setTimeout(() => {
        notificationDebounceTimer = 0;
        void (dialogLoaded ? reportMessengerPrefs() : reportFastMessengerPrefs());
      }, NOTIFICATION_PREF_DEBOUNCE_MS);
    };

    const subscribeNotificationSettings = async (tries = 0): Promise<void> => {
      if (notificationUnsub) return;
      try {
        await rt.loadModules(['ReQL', 'LSDatabaseSingleton']);
        const ReQL = win.require?.('ReQL');
        const db = await win.require?.('LSDatabaseSingleton')?.LSDatabaseSingleton;
        const table = db?.tables?.notification_settings;
        if (!ReQL || !table) throw new Error('notification_settings unavailable');
        const sub = ReQL.fromTableAscending(table).subscribe(() => {
          scheduleNotificationPrefRefresh();
        });
        notificationUnsub =
          typeof sub === 'function'
            ? sub
            : sub && typeof (sub as { unsubscribe?: () => void }).unsubscribe === 'function'
              ? () => (sub as { unsubscribe: () => void }).unsubscribe()
              : () => {};
        stopFallbackPoll();
      } catch {
        if (tries + 1 < REQL_PREF_MAX_TRIES) {
          rt.setTimeout(() => void subscribeNotificationSettings(tries + 1), REQL_PREF_RETRY_MS);
        } else {
          startFallbackPoll();
        }
      }
    };

    const refreshOnReturn = (): void => {
      if (doc.hidden) return;
      const now = Date.now();
      if (now - lastFocusReportAt < FOCUS_THROTTLE_MS) return;
      lastFocusReportAt = now;
      void (dialogLoaded ? reportMessengerPrefs() : reportFastMessengerPrefs());
    };

    win.addEventListener('load', () => {
      rt.setTimeout(reportFastOnceRead, 2000);
      scheduleFullLoad();
      void subscribeNotificationSettings();
      rt.loadModules(['CometDarkMode'])
        .then(() =>
          win.require?.('CometDarkMode').onDarkModeChange(() =>
            void (dialogLoaded ? reportMessengerPrefs() : reportFastMessengerPrefs()),
          ),
        )
        .catch(() => {});
    });
    win.addEventListener('focus', refreshOnReturn);
    if (typeof doc.addEventListener === 'function') {
      doc.addEventListener('visibilitychange', refreshOnReturn, { passive: true });
    }
  }

  deps.soundController.installAudioOverrides();

  const muteFor = async (ms: number): Promise<void> => {
    const names = ['I64', 'ServerTime', 'LSDatabaseSingleton', 'LSFactory', 'MessengerNotificationsWriter'];
    await loadPreferences();
    await rt.loadModules(names);
    const [I64, serverTime, database, factory, writer] = names.map((name) => win.require?.(name));
    const update = win.require?.('LSOptimisticallyUpdateGlobalMuteUntilStoredProcedure');
    if (
      !I64 ||
      typeof serverTime?.getMillis !== 'function' ||
      !database?.LSDatabaseSingleton ||
      !factory ||
      typeof writer?.updateMute !== 'function' ||
      !update
    ) {
      throw new Error('muteFor modules unavailable');
    }
    const until = ms === 0 ? I64.zero : ms < 0 ? I64.neg_one : I64.of_float((serverTime.getMillis() + ms) / 1e3);
    const db = await database.LSDatabaseSingleton;
    await db.runInTransaction(
      (tx: unknown) =>
        (moduleFunction(update) as (store: unknown, args: unknown) => unknown)(
          (moduleFunction(factory) as (tx: unknown) => unknown)(tx),
          { globalMuteUntil: until },
        ),
      'readwrite',
    );
    writer.updateMute(rt.currentUserId(), ms === 0 ? 0 : I64.to_float(until));
  };

  win.__fmessSetMessengerPref = async (name: string, value: unknown): Promise<boolean> => {
    let succeeded = false;
    try {
      if (name === 'soundsOn') {
        const nextSoundsOn = Boolean(value);
        const hadPrefs = messengerPrefs !== null;
        const prevSoundsOn = messengerPrefs?.soundsOn;
        if (messengerPrefs) messengerPrefs = { ...messengerPrefs, soundsOn: nextSoundsOn };
        else messengerPrefs = { soundsOn: nextSoundsOn, activeStatusOn: null, muteUntil: 0, darkMode: 'USE_SYSTEM' };
        notifyListeners(messengerPrefs);
        try {
          await loadPreferences();
          await rt.loadModules(['CometRelayEnvironment']);
          const mutation = win.require?.('MWChatChangeSoundsSettingMutation');
          const env = win.require?.('CometRelayEnvironment');
          if (typeof mutation?.commit !== 'function' || !env) {
            throw new Error('MWChatChangeSoundsSettingMutation unavailable');
          }
          await mutation.commit(env, {
            sounds_on: nextSoundsOn,
          });
          succeeded = true;
        } catch (err) {
          if (hadPrefs && messengerPrefs && prevSoundsOn !== undefined) {
            messengerPrefs = { ...messengerPrefs, soundsOn: prevSoundsOn };
            notifyListeners(messengerPrefs);
          } else if (!hadPrefs) {
            messengerPrefs = null;
          }
          throw err;
        }
      } else if (name === 'darkMode') {
        const nextMode = String(value);
        const hadPrefs = messengerPrefs !== null;
        const prevMode = messengerPrefs?.darkMode;
        if (messengerPrefs) messengerPrefs = { ...messengerPrefs, darkMode: nextMode };
        else messengerPrefs = { soundsOn: true, activeStatusOn: null, muteUntil: 0, darkMode: nextMode };
        syncDark();
        notifyListeners(messengerPrefs);
        win.__TAURI_INTERNALS__?.invoke('sync_messenger_prefs', { prefs: messengerPrefs }).catch(() => {});
        try {
          if (win.__fmessSetDarkMode) {
            win.__fmessSetDarkMode(nextMode);
          } else {
            await rt.loadModules(['CometDarkMode']);
            const darkModeMod = win.require?.('CometDarkMode');
            if (typeof darkModeMod?.saveDarkModeSetting !== 'function') {
              throw new Error('CometDarkMode unavailable');
            }
            darkModeMod.saveDarkModeSetting(nextMode, { onRevert() {} });
          }
          succeeded = true;
        } catch (err) {
          if (hadPrefs && messengerPrefs && prevMode !== undefined) {
            messengerPrefs = { ...messengerPrefs, darkMode: prevMode };
            syncDark();
            notifyListeners(messengerPrefs);
          } else if (!hadPrefs) {
            messengerPrefs = null;
            syncDark();
          }
          throw err;
        }
      } else if (name === 'muteFor') {
        const ms = Number(value);
        if (!Number.isFinite(ms)) throw new Error('invalid muteFor duration');
        const hadPrefs = messengerPrefs !== null;
        const nextMuteUntil = ms === 0 ? 0 : ms < 0 ? -1 : Math.floor((Date.now() + ms) / 1000);
        const prevMuteUntil = messengerPrefs?.muteUntil;
        if (messengerPrefs) messengerPrefs = { ...messengerPrefs, muteUntil: nextMuteUntil };
        else messengerPrefs = { soundsOn: true, activeStatusOn: null, muteUntil: nextMuteUntil, darkMode: 'USE_SYSTEM' };
        notifyListeners(messengerPrefs);
        try {
          await muteFor(ms);
          succeeded = true;
        } catch (err) {
          if (hadPrefs && messengerPrefs && prevMuteUntil !== undefined) {
            messengerPrefs = { ...messengerPrefs, muteUntil: prevMuteUntil };
            notifyListeners(messengerPrefs);
          } else if (!hadPrefs) {
            messengerPrefs = null;
          }
          throw err;
        }
      }
    } catch (error) {
      console.warn('[Messa] could not change', name, error);
      succeeded = false;
    }
    reportedPrefs = '';
    rt.setTimeout(reportMessengerPrefs, 1000);
    return succeeded;
  };

  win.__fmessOpenMessengerPreferences = async (section?: string) => {
    void reportMessengerPrefs();
    const find = async <T>(test: () => T | null | undefined): Promise<T | null> => {
      for (let waited = 0; waited < 8000; waited += 200) {
        const found = test();
        if (found) return found;
        await rt.pause(200);
      }
      return null;
    };
    let header: Element | null = doc.querySelector('a[href="/messages/new/"]');
    while (header && !header.querySelector('h1')) header = header.parentElement;
    if (header) {
      const menuBtn = [...header.querySelectorAll<HTMLElement>('[role="button"]')].find(
        (el) => !el.closest('a') && el.id !== 'fmess-account',
      );
      menuBtn?.click();
    }
    const item = await find(() => {
      const items = [...doc.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menu"] [role="button"]')];
      return items.find((el) => /^(preferences|tùy chọn|tuỳ chọn)$/i.test((el.innerText || '').trim())) ?? items[0];
    });
    item?.click();
    if (section !== 'activeStatus') return;
    const dialog = await find(() =>
      [...doc.querySelectorAll<HTMLElement>('[role="dialog"]')].find((el) => el.querySelector('input[type="radio"]')),
    );
    if (!dialog) return;
    [...dialog.querySelectorAll<HTMLElement>('[role="button"]')].find((el) => (el.innerText || '').trim())?.click();
  };

  return {
    isMuted,
    getPrefs: () => messengerPrefs,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
