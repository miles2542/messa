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
  isMuted: () => boolean;
  getSoundsOn: () => boolean | undefined;
}

export interface SoundController {
  wrapSoundPlayer: (exports: Record<string, unknown>) => boolean;
  installAudioOverrides: () => void;
  shouldRing: (notification: { silent?: boolean }) => Promise<boolean>;
  getLastSound: () => { at: number; played: Promise<boolean> };
}

export function createSoundController(env: SoundControllerEnv): SoundController {
  const MediaCtor = env.HTMLMediaElementCtor ?? HTMLMediaElement;
  const AudioCtor = env.HTMLAudioElementCtor ?? HTMLAudioElement;
  const CtxCtor = env.AudioContextCtor ?? AudioContext;
  const fetchFn = env.fetchFn ?? fetch;
  const nav = env.navigatorObj ?? navigator;
  const setTimeoutFn = env.setTimeoutFn ?? setTimeout;

  const within = <T>(promise: Promise<T>, ms: number): Promise<T | null> =>
    Promise.race([
      promise,
      new Promise<null>((resolve) => {
        setTimeoutFn(() => resolve(null), ms);
      }),
    ]);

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
    if (!buffer) {
      buffer = fetchFn(src)
        .then((response) => (response.ok ? response.arrayBuffer() : Promise.reject(new Error(`HTTP ${response.status}`))))
        .then((data) => soundContext!.decodeAudioData(data));
      soundBuffers.set(src, buffer);
      buffer.catch(() => soundBuffers.delete(src));
    }
    const awake = Promise.race([
      soundContext.resume(),
      new Promise<void>((resolve) => {
        setTimeoutFn(resolve, 1000);
      }),
    ]);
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
}

const PREF_MODULES = [
  'CometRelayEnvironment',
  'relay-runtime',
  'resolveActiveStatus',
  'CometDarkMode',
  'LSDatabaseSingleton',
];

export function installMessengerPrefs(
  rt: Runtime,
  deps: { soundController: SoundController; setMutedGetter?: (fn: () => boolean) => void },
): MessengerPrefsHandle {
  const { win, doc } = rt;
  let messengerPrefs: MessengerPrefs | null = null;
  let reportedPrefs = '';
  let clearedLocalMute = false;

  const isMuted = (): boolean => {
    const until = messengerPrefs?.muteUntil ?? 0;
    return until < 0 || until * 1000 > Date.now();
  };
  deps.setMutedGetter?.(isMuted);

  const loadPreferences = async (): Promise<void> => {
    await rt.loadModules(['MWInboxSettingsDialog.entrypoint']);
    await win.require?.('MWInboxSettingsDialog.entrypoint').root.load();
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

  const reportMessengerPrefs = async (): Promise<boolean> => {
    const prefs = await readMessengerPrefs().catch(() => null);
    if (!prefs) return false;
    messengerPrefs = prefs;
    syncDark();
    if (!isMuted() && !clearedLocalMute) clearLocalMute().catch(() => {});
    const json = JSON.stringify(prefs);
    if (json === reportedPrefs) return true;
    reportedPrefs = json;
    win.__TAURI_INTERNALS__?.invoke('sync_messenger_prefs', { prefs }).catch(() => {});
    return true;
  };

  if (win.__fmessDebug) {
    win.__fmessReadMessengerPrefs = readMessengerPrefs;
    win.__fmessReportMessengerPrefs = reportMessengerPrefs;
  }

  const reportOnceRead = async (tries = 0): Promise<void> => {
    if (!(await reportMessengerPrefs()) && tries < 20) rt.setTimeout(() => reportOnceRead(tries + 1), 3000);
  };
  if (!win.opener) {
    win.addEventListener('load', () => {
      rt.setTimeout(reportOnceRead, 2000);
      rt.loadModules(['CometDarkMode'])
        .then(() => win.require?.('CometDarkMode').onDarkModeChange(() => reportMessengerPrefs()))
        .catch(() => {});
    });
    win.addEventListener('focus', () => {
      reportMessengerPrefs();
    });
    rt.setInterval(() => {
      reportMessengerPrefs();
    }, 30000);
  }

  deps.soundController.installAudioOverrides();

  const muteFor = async (ms: number): Promise<void> => {
    const names = ['I64', 'ServerTime', 'LSDatabaseSingleton', 'LSFactory', 'MessengerNotificationsWriter'];
    await loadPreferences();
    await rt.loadModules(names);
    const [I64, serverTime, database, factory, writer] = names.map((name) => win.require?.(name));
    const update = win.require?.('LSOptimisticallyUpdateGlobalMuteUntilStoredProcedure');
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

  win.__fmessSetMessengerPref = async (name: string, value: unknown) => {
    try {
      if (name === 'soundsOn') {
        await loadPreferences();
        await rt.loadModules(['CometRelayEnvironment']);
        await win.require?.('MWChatChangeSoundsSettingMutation').commit(win.require?.('CometRelayEnvironment'), {
          sounds_on: Boolean(value),
        });
      } else if (name === 'darkMode') {
        if (win.__fmessSetDarkMode) {
          win.__fmessSetDarkMode(String(value));
        } else {
          await rt.loadModules(['CometDarkMode']);
          win.require?.('CometDarkMode').saveDarkModeSetting(value, { onRevert() {} });
        }
      } else if (name === 'muteFor') {
        await muteFor(Number(value));
      }
    } catch (error) {
      console.warn('[Messa] could not change', name, error);
    }
    reportedPrefs = '';
    rt.setTimeout(reportMessengerPrefs, 1000);
  };

  win.__fmessOpenMessengerPreferences = async (section?: string) => {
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
  };
}
