import type { Runtime } from '../runtime.ts';
import {
  captureRestoreSyncs,
  createNullComponentFactory,
  createTimedWake,
  DEFERRED_PREWARM_METHOD_SPECS,
  FacebookFTSIdleCoordinator,
  FULL_NULL_COMPONENT_MODULES,
  installRestoreSyncWakeListeners,
  isHasteESModule,
  patchDeferredPrewarmExports,
  patchNamedComponentExports,
  RESTORE_SYNC_MODULE_NAME,
  WRAPPED_NULL_COMPONENT_EXPORTS,
  type ChromeWasmDiagnostics,
} from './chrome-wasm.ts';
import {
  installResourceTimingBufferCap,
  patchTelemetryExports,
  preserveArity,
  TELEMETRY_MODULE_NAMES,
} from './telemetry.ts';

export interface FacebookModulesDeps {
  showPinnedChats: boolean;
  wrapSoundPlayer: (exports: Record<string, unknown>) => boolean;
  onRecover: (reason: string) => void;
  onCurrentUserReady?: (userId: string, name: string) => void;
  onDesktopNotificationsModule?: (
    compose: (db: unknown, message: unknown, options: Record<string, unknown>) => Promise<unknown>,
    describe: ((message: unknown, attachments: unknown[], chat: unknown) => string | undefined) | null,
  ) => void;
  letMessengerTell?: (message: unknown) => Promise<boolean>;
  noteSender?: (db: unknown, message: unknown) => Promise<void>;
  wrapPinnedThreadListFactory: (factory: (...args: unknown[]) => unknown) => (...args: unknown[]) => unknown;
  wrapExternalLinkUtil?: (exports: Record<string, unknown>) => boolean;
  wrapOembedIframeContainer?: (exports: Record<string, unknown>) => boolean;
}

const extractCurrentUser = (obj: Record<string, unknown>): { userId: string; name: string } | null => {
  const candidates = [
    obj,
    obj.default && typeof obj.default === 'object' ? (obj.default as Record<string, unknown>) : null,
    obj.exports && typeof obj.exports === 'object' ? (obj.exports as Record<string, unknown>) : null,
  ];
  for (const candidate of candidates) {
    if (!candidate || !Object.hasOwn(candidate, 'USER_ID')) continue;
    const rawId = candidate.USER_ID;
    if (rawId === undefined || rawId === null) continue;
    const userId = String(rawId);
    if (!userId) continue;
    return {
      userId,
      name: typeof candidate.NAME === 'string' ? candidate.NAME : '',
    };
  }
  return null;
};

type ModulePatchFn = (exports: Record<string, unknown>) => boolean;
type ModuleFactory = (...args: unknown[]) => unknown;

const FACTORY_REWRITES: Record<string, Array<[RegExp, string]>> = {
  useMWLSChatPopperUpper: [
    [
      /(\w+)\("VisibilityAPI"\)\.isVisibilityHidden\(\)===!0/,
      '($1("VisibilityAPI").isVisibilityHidden()===!0||!document.hasFocus())',
    ],
    [/\w+\("isMessengerPWA"\)\(\)&&\w+\("justknobx"\)\._\("1465"\)/, '!0'],
  ],
};

export function installFacebookModules(rt: Runtime, deps: FacebookModulesDeps): void {
  const { win, doc } = rt;
  installResourceTimingBufferCap(rt.perf, rt.setTimeout);

  const getChromeWasmDiagnostics = (): ChromeWasmDiagnostics | null => {
    if (!win.__fmessDebug) return null;
    const bag = win as unknown as { __fmessChromeWasmStats?: ChromeWasmDiagnostics };
    return (bag.__fmessChromeWasmStats ??= {
      stubbedChrome: [],
      wrappedChrome: [],
      prewarmDeferred: [],
      ftsRegistered: 0,
      mediaRegistered: 0,
      ftsPaused: 0,
      ftsWoken: 0,
      mediaPaused: 0,
      mediaWoken: 0,
    });
  };
  const recordUnique = (list: string[] | undefined, name: string): void => {
    if (list && !list.includes(name)) list.push(name);
  };

  const ftsRestoreCoordinator = new FacebookFTSIdleCoordinator({
    onRegister: () => {
      const diag = getChromeWasmDiagnostics();
      if (diag) diag.ftsRegistered += 1;
    },
    onPause: () => {
      const diag = getChromeWasmDiagnostics();
      if (diag) diag.ftsPaused += 1;
    },
    onWake: () => {
      const diag = getChromeWasmDiagnostics();
      if (diag) diag.ftsWoken += 1;
    },
  });
  const mediaRestoreCoordinator = new FacebookFTSIdleCoordinator({
    onRegister: () => {
      const diag = getChromeWasmDiagnostics();
      if (diag) diag.mediaRegistered += 1;
    },
    onPause: () => {
      const diag = getChromeWasmDiagnostics();
      if (diag) diag.mediaPaused += 1;
    },
    onWake: () => {
      const diag = getChromeWasmDiagnostics();
      if (diag) diag.mediaWoken += 1;
    },
  });

  const nowFn = (): number => (typeof rt.perf?.now === 'function' ? rt.perf.now() : Date.now());
  const wakeFts = createTimedWake(
    ftsRestoreCoordinator,
    (fn, ms) => rt.setTimeout(fn, ms),
    (id) => rt.clearTimeout(id as Parameters<typeof rt.clearTimeout>[0]),
    nowFn,
  );
  const wakeMedia = createTimedWake(
    mediaRestoreCoordinator,
    (fn, ms) => rt.setTimeout(fn, ms),
    (id) => rt.clearTimeout(id as Parameters<typeof rt.clearTimeout>[0]),
    nowFn,
  );
  installRestoreSyncWakeListeners(doc, wakeFts, wakeMedia);

  const MODULE_PATCHES: Record<string, ModulePatchFn> = {
    CurrentUserInitialData(exports) {
      const user = extractCurrentUser(exports);
      if (!user) return false;
      rt.setCurrentUserData(user.userId, user.name);
      deps.onCurrentUserReady?.(user.userId, user.name);
      return true;
    },
    SoundPlayer(exports) {
      return deps.wrapSoundPlayer(exports);
    },
    getMWErrorDefinition(exports) {
      const define = exports.default;
      if (typeof define !== 'function') return false;
      exports.default = function (this: unknown, error: unknown, ...rest: unknown[]) {
        const definition = define.call(this, error, ...rest) as { action?: unknown } | undefined;
        try {
          if (definition?.action) {
            const name = (error as { name?: unknown } | null | undefined)?.name ?? 'error';
            rt.pushError(`recover: Messenger's error screen (${String(name)}) @${Date.now()}`);
            deps.onRecover('chats error');
          }
        } catch {}
        return definition;
      };
      return true;
    },
    useHideNotificationsToasts(exports) {
      if (typeof exports.default !== 'function') return false;
      exports.default = () => true;
      return true;
    },
    MWDesktopNotifications(exports) {
      const trigger = exports.triggerLocalNotification;
      if (typeof trigger !== 'function') return false;
      const describe =
        typeof exports.getNotificationBody === 'function'
          ? (exports.getNotificationBody as (message: unknown, attachments: unknown[], chat: unknown) => string | undefined)
          : null;
      deps.onDesktopNotificationsModule?.(
        trigger as (db: unknown, message: unknown, options: Record<string, unknown>) => Promise<unknown>,
        describe,
      );
      exports.triggerLocalNotification = async function (
        this: unknown,
        db: unknown,
        message: unknown,
        ...rest: unknown[]
      ) {
        if (deps.letMessengerTell && !(await deps.letMessengerTell(message))) return;
        await deps.noteSender?.(db, message).catch(() => {});
        return trigger.call(this, db, message, ...rest);
      };
      return true;
    },
    'makeCometDarkModeStateProvider.react'(exports) {
      const make = exports.default;
      if (typeof make !== 'function' || make.length !== 1) return false;
      exports.default = (options: unknown) => {
        const Provider = make(options);
        const React = win.require?.('react');
        const contextModule = win.require?.('CometDarkModeContext');
        const context = contextModule?.$$typeof ? contextModule : contextModule?.default;
        const ReadSetter = () => {
          win.__fmessSetDarkMode = React.useContext(context).setDarkModeSetting;
          return null;
        };
        return (props: { children?: unknown }) =>
          React.createElement(Provider, props, React.createElement(ReadSetter), props.children);
      };
      return true;
    },
    MAWExternalLinkUtil(exports) {
      return deps.wrapExternalLinkUtil?.(exports) ?? false;
    },
    'MAWOembedIframeContainer.react'(exports) {
      return deps.wrapOembedIframeContainer?.(exports) ?? false;
    },
  };

  const FACTORY_WRAPPERS: Record<string, (factory: ModuleFactory) => ModuleFactory> = deps.showPinnedChats
    ? {
        'MWThreadList.react': (factory) => deps.wrapPinnedThreadListFactory(factory),
      }
    : {};

  const rewrittenFactories: Record<string, ModuleFactory> = {};
  const rewriteFactory = (name: string, factory: ModuleFactory): void => {
    const rewrites = FACTORY_REWRITES[name];
    if (!rewrites) return;
    let source = factory.toString();
    for (const [pattern, replacement] of rewrites) {
      if (source.match(new RegExp(pattern.source, 'g'))?.length !== 1) return;
      source = source.replace(pattern, replacement);
    }
    const key = `fmess:${name}` as const;
    const script = doc.createElement('script');
    script.src = URL.createObjectURL(
      new Blob([`window[${JSON.stringify(key)}] = (${source});`], { type: 'text/javascript' }),
    );
    script.onload = () => {
      rewrittenFactories[name] = win[key] as ModuleFactory;
      delete win[key];
      URL.revokeObjectURL(script.src);
      script.remove();
    };
    script.onerror = () => {
      URL.revokeObjectURL(script.src);
      script.remove();
    };
    (doc.head || doc.documentElement).append(script);
  };

  let subscribedCurrentUserLazy = false;
  const subscribeCurrentUserLazy = (loader?: Window['requireLazy']): void => {
    const lazy = loader ?? win.requireLazy;
    if (subscribedCurrentUserLazy || typeof lazy !== 'function') return;
    subscribedCurrentUserLazy = true;
    try {
      lazy(['CurrentUserInitialData'], (mod: unknown) => {
        rt.setCurrentUserRegistered(true);
        if (mod && typeof mod === 'object') {
          MODULE_PATCHES.CurrentUserInitialData?.(mod as Record<string, unknown>);
        }
      });
    } catch {
      subscribedCurrentUserLazy = false;
    }
  };

  let requireLazyFn: Window['requireLazy'];
  Object.defineProperty(win, 'requireLazy', {
    configurable: true,
    get: () => requireLazyFn,
    set(loaderLazy: NonNullable<Window['requireLazy']>) {
      requireLazyFn = loaderLazy;
      if (typeof loaderLazy === 'function') {
        rt.setSawFacebookLoader(true);
        subscribeCurrentUserLazy(loaderLazy);
      }
    },
  });

  let defineModule: Window['__d'];
  Object.defineProperty(win, '__d', {
    configurable: true,
    get: () => defineModule,
    set(loaderDefine: NonNullable<Window['__d']>) {
      rt.setSawFacebookLoader(true);
      subscribeCurrentUserLazy();
      defineModule = function (
        this: unknown,
        name: string,
        depsList: unknown,
        factory: ModuleFactory,
        ...rest: unknown[]
      ) {
        if (name === 'CurrentUserInitialData') {
          rt.setCurrentUserRegistered(true);
          if (factory && typeof factory === 'object') {
            MODULE_PATCHES.CurrentUserInitialData?.(factory as Record<string, unknown>);
          }
        } else if (factory && typeof factory === 'object' && TELEMETRY_MODULE_NAMES.has(name)) {
          try {
            const patched = patchTelemetryExports(name, factory, []);
            if (patched && win.__fmessDebug) {
              const bag = win as unknown as { __fmessTelemetryPatched?: string[] };
              const list = (bag.__fmessTelemetryPatched ??= []);
              if (!list.includes(name)) list.push(name);
            }
          } catch {}
        } else if (factory && typeof factory === 'object' && DEFERRED_PREWARM_METHOD_SPECS.has(name)) {
          try {
            if (patchDeferredPrewarmExports(name, factory, [])) {
              recordUnique(getChromeWasmDiagnostics()?.prewarmDeferred, name);
            }
          } catch {}
        } else if (factory && typeof factory === 'object' && name === RESTORE_SYNC_MODULE_NAME) {
          try {
            captureRestoreSyncs(factory, [], (restore, kind) => {
              if (kind === 'media') mediaRestoreCoordinator.register(restore);
              else ftsRestoreCoordinator.register(restore);
            });
          } catch {}
        }
        if (typeof factory === 'function' && Object.hasOwn(FACTORY_REWRITES, name)) {
          const originalFactory = factory;
          rewriteFactory(name, originalFactory);
          factory = function (this: unknown, ...args: unknown[]) {
            return (rewrittenFactories[name] ?? originalFactory).apply(this, args);
          };
        } else if (typeof factory === 'function' && Object.hasOwn(FACTORY_WRAPPERS, name)) {
          const wrapper = FACTORY_WRAPPERS[name];
          if (wrapper) factory = wrapper(factory);
        } else if (typeof factory === 'function' && Object.hasOwn(MODULE_PATCHES, name)) {
          const patch = MODULE_PATCHES[name];
          if (patch) {
            const originalFactory = factory;
            factory = function (this: unknown, ...args: unknown[]) {
              const result = originalFactory.apply(this, args);
              args.some((arg) => arg && typeof arg === 'object' && arg !== win && patch(arg as Record<string, unknown>));
              return result;
            };
            // The loader passes a factory's extra arguments (fbt, for one) only when it declares them.
            Object.defineProperty(factory, 'length', { value: originalFactory.length });
          }
        } else if (typeof factory === 'function' && FULL_NULL_COMPONENT_MODULES.has(name)) {
          if (Array.isArray(depsList)) depsList = [];
          factory = createNullComponentFactory(factory, isHasteESModule(rest[0]));
          recordUnique(getChromeWasmDiagnostics()?.stubbedChrome, name);
        } else if (typeof factory === 'function' && WRAPPED_NULL_COMPONENT_EXPORTS.has(name)) {
          const namedExports = WRAPPED_NULL_COMPONENT_EXPORTS.get(name)!;
          const originalFactory = factory;
          factory = preserveArity(function (this: unknown, ...args: unknown[]) {
            const result = originalFactory.apply(this, args);
            try {
              if (patchNamedComponentExports(result, args, namedExports)) {
                recordUnique(getChromeWasmDiagnostics()?.wrappedChrome, name);
              }
            } catch {}
            return result;
          }, originalFactory);
        } else if (typeof factory === 'function' && DEFERRED_PREWARM_METHOD_SPECS.has(name)) {
          const originalFactory = factory;
          factory = preserveArity(function (this: unknown, ...args: unknown[]) {
            const result = originalFactory.apply(this, args);
            try {
              if (patchDeferredPrewarmExports(name, result, args)) {
                recordUnique(getChromeWasmDiagnostics()?.prewarmDeferred, name);
              }
            } catch {}
            return result;
          }, originalFactory);
        } else if (typeof factory === 'function' && name === RESTORE_SYNC_MODULE_NAME) {
          const originalFactory = factory;
          factory = preserveArity(function (this: unknown, ...args: unknown[]) {
            const result = originalFactory.apply(this, args);
            try {
              captureRestoreSyncs(result, args, (restore, kind) => {
                if (kind === 'media') mediaRestoreCoordinator.register(restore);
                else ftsRestoreCoordinator.register(restore);
              });
            } catch {}
            return result;
          }, originalFactory);
        } else if (typeof factory === 'function' && TELEMETRY_MODULE_NAMES.has(name)) {
          const originalFactory = factory;
          factory = function (this: unknown, ...args: unknown[]) {
            const result = originalFactory.apply(this, args);
            try {
              const patched = patchTelemetryExports(name, result, args);
              if (patched && win.__fmessDebug) {
                const bag = win as unknown as { __fmessTelemetryPatched?: string[] };
                const list = (bag.__fmessTelemetryPatched ??= []);
                if (!list.includes(name)) list.push(name);
              }
            } catch {}
            return result;
          };
          try {
            Object.defineProperty(factory, 'length', { value: originalFactory.length });
          } catch {}
        }
        return loaderDefine.call(this, name, depsList, factory, ...rest);
      };
    },
  });
}
