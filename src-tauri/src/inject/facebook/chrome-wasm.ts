import { preserveArity, readProperty } from './telemetry.ts';

// Haste's `__d` flag for ES-module exports (`special & 64` in Facebook's loader):
// the loader reads the module's default export from `exports.default`.
export const HASTE_ES_MODULE_EXPORTS = 64;

export const RESTORE_SYNC_WAKE_MS = 5 * 60_000;
export const RESTORE_SYNC_RENEW_THROTTLE_MS = 10_000;

export const RESTORE_SYNC_MODULE_NAME = 'MAWFTSRestoreSync';

type AnyFn = (...args: unknown[]) => unknown;
type MethodPatchSpec = readonly [method: string, blockedResult: () => unknown];

export type FacebookRestoreSyncKind = 'fts' | 'media';

export interface FacebookFTSRestoreSync {
  setKeepWhileLoop_FOR_TESTING_ONLY(value: boolean): unknown;
  setIsStarted(value: boolean): unknown;
  startSyncingLoop(): unknown;
}

export interface FacebookSearchInputDescriptor {
  hasAccessibleName: boolean;
  insideForm: boolean;
  role: string | null;
  type: string;
}

export interface FacebookMediaTriggerDescriptor {
  ariaExpanded: string | null;
  insideComposer: boolean;
  insideDetails: boolean;
  insideLog: boolean;
  insideMain: boolean;
  isInteractive: boolean;
  isTextInput: boolean;
}

export interface ChromeWasmDiagnostics {
  stubbedChrome: string[];
  wrappedChrome: string[];
  prewarmDeferred: string[];
  ftsRegistered: number;
  mediaRegistered: number;
  ftsPaused: number;
  ftsWoken: number;
  mediaPaused: number;
  mediaWoken: number;
}

const returnResolvedPromise = (): Promise<void> => Promise.resolve();

// Hidden Facebook-wide chrome roots whose entire React trees are unused in
// Messa. Stubbing with empty dependency lists prevents loading their transitive
// search, notification, promotion, push, and casting modules.
export const FULL_NULL_COMPONENT_MODULES: ReadonlySet<string> = new Set([
  'CometAppLoggedInNavigation.react',
  'CometBaseAppNavigation.react',
  'MWInboxQuickPromotionWrapper.react',
  'MAWSecureThreadQuickPromotion.react',
  'MWMessageSearchEBRestoreUpsell.react',
  'CometBrowserPushRoot.react',
  'CometCastingMiniplayerRoot.react',
]);

// Modules that co-export non-component symbols (such as Relay queries) alongside
// a dead-chrome component. Keep their original factory running and stub only the
// listed component export(s).
export const WRAPPED_NULL_COMPONENT_EXPORTS: ReadonlyMap<string, readonly string[]> = new Map([
  ['MWThreadListQP.react', ['MWThreadListQP']],
]);

// Messenger eagerly spawns a Media WASM Web Worker at boot even when no media
// is sent or transcoded. Deferring prewarm leaves all real worker execution
// entrypoints intact so the pool initializes lazily on actual media work.
export const DEFERRED_PREWARM_METHOD_SPECS: ReadonlyMap<string, readonly MethodPatchSpec[]> = new Map([
  ['WAMediaWasmWorkerClient', [['prewarmMediaWasmWorker', returnResolvedPromise]]],
]);

const RESTORE_SYNC_GETTERS: readonly (readonly [getterName: string, kind: FacebookRestoreSyncKind])[] = [
  ['getFTSRestoreSync', 'fts'],
  ['getMediaRestoreSync', 'media'],
];

const wrappedPrewarmMethods = new WeakSet<object>();
const wrappedRestoreSyncGetters = new WeakSet<object>();

export function nullComponent(): null {
  return null;
}

Object.defineProperty(nullComponent, 'displayName', {
  value: 'MessaNullFacebookComponent',
});
// CommonJS fallback: exporting `nullComponent` directly with `.default` keeps
// both default and namespace-interop consumers rendering null.
Object.defineProperty(nullComponent, 'default', {
  enumerable: true,
  value: nullComponent,
});

export function isHasteESModule(flags: unknown): boolean {
  return typeof flags === 'number' && (flags & HASTE_ES_MODULE_EXPORTS) !== 0;
}

export function createNullComponentFactory(
  factory: AnyFn,
  esModule: boolean,
  namedExports: readonly string[] = [],
): AnyFn {
  const stub = function (this: unknown, ...factoryArgs: unknown[]): undefined {
    // Haste exposes `module` and `exports` in the final two positions.
    let moduleRecord: Record<string, unknown> | undefined;
    let namespaceRecord: Record<string, unknown> | undefined;
    for (const candidate of factoryArgs.slice(-2)) {
      if (!candidate || typeof candidate !== 'object') continue;
      const record = candidate as Record<string, unknown>;
      if (Object.hasOwn(record, 'exports')) moduleRecord = record;
      else namespaceRecord = record;
    }
    try {
      if (namespaceRecord && (esModule || !moduleRecord)) {
        namespaceRecord.default = nullComponent;
        for (const exportName of namedExports) namespaceRecord[exportName] = nullComponent;
      } else if (moduleRecord) {
        if (namedExports.length > 0) {
          const exportsValue = (): null => null;
          Object.defineProperty(exportsValue, 'default', {
            enumerable: true,
            value: nullComponent,
          });
          for (const exportName of namedExports) {
            Object.defineProperty(exportsValue, exportName, {
              enumerable: true,
              value: nullComponent,
            });
          }
          moduleRecord.exports = exportsValue;
        } else {
          moduleRecord.exports = nullComponent;
        }
      }
    } catch {}
    // Returning a function would make Haste replace an ES namespace object with
    // the bare function, breaking `exports.default` lookups.
    return undefined;
  };
  return preserveArity(stub, factory);
}

/**
 * Assigns `value` to `record[key]`. When `allowGetterFallback` is true, also
 * replaces configurable getter-only descriptors used by some Haste ESM exports.
 */
export function assignMethod(
  record: Record<string, unknown>,
  key: string,
  value: unknown,
  allowGetterFallback = false,
): boolean {
  try {
    record[key] = value;
    if (readProperty(record, key) === value) return true;
  } catch {}
  if (!allowGetterFallback) return false;

  try {
    const descriptor = Object.getOwnPropertyDescriptor(record, key);
    if (descriptor?.configurable && typeof descriptor.get === 'function' && !descriptor.set) {
      Object.defineProperty(record, key, {
        configurable: true,
        enumerable: descriptor.enumerable ?? true,
        value,
        writable: true,
      });
      return readProperty(record, key) === value;
    }
  } catch {}

  return false;
}

export function patchNamedComponentExports(
  result: unknown,
  factoryArgs: unknown[],
  namedExports: readonly string[],
): boolean {
  const seen = new WeakSet<object>();
  let patched = false;

  const inspect = (value: unknown): void => {
    if (!value || (typeof value !== 'object' && typeof value !== 'function') || seen.has(value)) return;
    seen.add(value);
    const record = value as Record<string, unknown>;
    for (const exportName of namedExports) {
      if (typeof readProperty(record, exportName) === 'function') {
        if (assignMethod(record, exportName, nullComponent, true)) patched = true;
      }
    }
    const defaultExport = readProperty(record, 'default');
    if (defaultExport !== undefined && defaultExport !== value) {
      inspect(defaultExport);
    }
  };

  inspect(result);
  const firstExportIndex = Math.max(0, factoryArgs.length - 2);
  for (let index = firstExportIndex; index < factoryArgs.length; index += 1) {
    const candidate = factoryArgs[index];
    inspect(candidate);
    if (!candidate || typeof candidate !== 'object') continue;
    const record = candidate as Record<string, unknown>;
    if (Object.hasOwn(record, 'exports')) {
      inspect(readProperty(record, 'exports'));
    }
  }
  return patched;
}

function wrapPrewarmMethod(
  record: Record<string, unknown>,
  key: string,
  blockedResult: () => unknown,
): boolean {
  const original = readProperty(record, key);
  if (typeof original !== 'function') return false;
  if (wrappedPrewarmMethods.has(original)) return true;

  const wrapped = preserveArity(function () {
    return blockedResult();
  }, original);
  wrappedPrewarmMethods.add(wrapped);
  return assignMethod(record, key, wrapped, true);
}

function patchPrewarmTarget(
  value: unknown,
  specs: readonly MethodPatchSpec[],
  seen: WeakSet<object>,
  namedExportKey?: string,
): boolean {
  if (!value || (typeof value !== 'object' && typeof value !== 'function') || seen.has(value)) return false;
  seen.add(value);

  const record = value as Record<string, unknown>;
  let patched = false;
  for (const [method, blockedResult] of specs) {
    if (wrapPrewarmMethod(record, method, blockedResult)) patched = true;
  }

  if (typeof value === 'function') {
    const proto = readProperty(record, 'prototype');
    if (proto && typeof proto === 'object' && !seen.has(proto)) {
      seen.add(proto);
      for (const [method, blockedResult] of specs) {
        if (wrapPrewarmMethod(proto as Record<string, unknown>, method, blockedResult)) patched = true;
      }
    }
    return patched;
  }

  const defaultExport = readProperty(record, 'default');
  if (defaultExport !== undefined && defaultExport !== value) {
    if (patchPrewarmTarget(defaultExport, specs, seen, namedExportKey)) patched = true;
  }
  if (namedExportKey) {
    const namedExport = readProperty(record, namedExportKey);
    if (namedExport !== undefined && namedExport !== value) {
      if (patchPrewarmTarget(namedExport, specs, seen)) patched = true;
    }
  }
  return patched;
}

export function patchDeferredPrewarmExports(
  moduleName: string,
  result: unknown,
  factoryArgs: unknown[],
): boolean {
  const specs = DEFERRED_PREWARM_METHOD_SPECS.get(moduleName);
  if (!specs) return false;
  const seen = new WeakSet<object>();
  let patched = patchPrewarmTarget(result, specs, seen, moduleName);
  const firstExportIndex = Math.max(0, factoryArgs.length - 2);
  for (let index = firstExportIndex; index < factoryArgs.length; index += 1) {
    const candidate = factoryArgs[index];
    if (patchPrewarmTarget(candidate, specs, seen, moduleName)) patched = true;
    if (!candidate || typeof candidate !== 'object') continue;
    const record = candidate as Record<string, unknown>;
    if (Object.hasOwn(record, 'exports')) {
      if (patchPrewarmTarget(readProperty(record, 'exports'), specs, seen, moduleName)) patched = true;
    }
  }
  return patched;
}

function isFacebookFTSRestoreSync(value: unknown): value is FacebookFTSRestoreSync {
  if (!value || typeof value !== 'object') return false;
  const restore = value as Record<string, unknown>;
  return (
    typeof readProperty(restore, 'setKeepWhileLoop_FOR_TESTING_ONLY') === 'function' &&
    typeof readProperty(restore, 'setIsStarted') === 'function' &&
    typeof readProperty(restore, 'startSyncingLoop') === 'function'
  );
}

function collectRestoreSyncs(
  value: unknown,
  seen: WeakSet<object>,
  emitted: Map<FacebookRestoreSyncKind, FacebookFTSRestoreSync>,
  onRestoreSync: (restore: FacebookFTSRestoreSync, kind: FacebookRestoreSyncKind) => void,
): boolean {
  if (!value || typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);
  const record = value as Record<string, unknown>;
  let hooked = false;

  const notify = (candidate: unknown, kind: FacebookRestoreSyncKind): void => {
    if (!isFacebookFTSRestoreSync(candidate)) return;
    if (emitted.get('fts') === candidate || emitted.get('media') === candidate) return;
    emitted.set(kind, candidate);
    try {
      onRestoreSync(candidate, kind);
    } catch {}
  };

  for (const [getterName, kind] of RESTORE_SYNC_GETTERS) {
    const getter = readProperty(record, getterName);
    if (typeof getter !== 'function') continue;
    hooked = true;
    try {
      notify(Reflect.apply(getter, value, []), kind);
    } catch {}

    // Wrap the getter so lazily-created or post-worker-reset instances are
    // registered and paused before callers invoke them.
    if (!wrappedRestoreSyncGetters.has(getter)) {
      const originalGetter = getter as AnyFn;
      const wrappedGetter = preserveArity(function (this: unknown, ...args: unknown[]) {
        const restore = Reflect.apply(originalGetter, this, args);
        notify(restore, kind);
        return restore;
      }, originalGetter);
      wrappedRestoreSyncGetters.add(wrappedGetter);
      assignMethod(record, getterName, wrappedGetter, true);
    }
  }

  if (collectRestoreSyncs(readProperty(record, 'default'), seen, emitted, onRestoreSync)) {
    hooked = true;
  }
  return hooked;
}

export function captureRestoreSyncs(
  result: unknown,
  factoryArgs: unknown[],
  onRestoreSync: (restore: FacebookFTSRestoreSync, kind: FacebookRestoreSyncKind) => void,
): boolean {
  const seen = new WeakSet<object>();
  const emitted = new Map<FacebookRestoreSyncKind, FacebookFTSRestoreSync>();
  let hooked = collectRestoreSyncs(result, seen, emitted, onRestoreSync);
  const firstExportIndex = Math.max(0, factoryArgs.length - 2);
  for (let index = firstExportIndex; index < factoryArgs.length; index += 1) {
    const candidate = factoryArgs[index];
    if (collectRestoreSyncs(candidate, seen, emitted, onRestoreSync)) hooked = true;
    if (!candidate || typeof candidate !== 'object') continue;
    const record = candidate as Record<string, unknown>;
    if (Object.hasOwn(record, 'exports')) {
      if (collectRestoreSyncs(readProperty(record, 'exports'), seen, emitted, onRestoreSync)) hooked = true;
    }
  }
  return hooked;
}

export interface FTSIdleCoordinatorHooks {
  onRegister?: () => void;
  onPause?: () => void;
  onWake?: () => void;
}

/**
 * Keeps encrypted message-search and media-gallery restore loops paused at idle
 * until the user explicitly interacts with conversation search or details media.
 */
export class FacebookFTSIdleCoordinator {
  private active = false;
  private current: FacebookFTSRestoreSync | undefined;
  private readonly wrapped = new WeakSet<FacebookFTSRestoreSync>();
  private readonly hooks: FTSIdleCoordinatorHooks;

  constructor(hooks: FTSIdleCoordinatorHooks = {}) {
    this.hooks = hooks;
  }

  isActive(): boolean {
    return this.active;
  }

  register(restore: FacebookFTSRestoreSync): void {
    if (this.current === restore) return;
    const previous = this.current;
    this.current = restore;
    this.hooks.onRegister?.();
    if (previous && this.active) this.stop(previous);
    if (!this.wrapped.has(restore)) this.wrapStartSyncingLoop(restore);
    if (this.active) this.start(restore);
    else this.stop(restore);
  }

  wake(): void {
    if (this.active) return;
    this.active = true;
    if (this.current) this.start(this.current);
  }

  pause(): void {
    this.active = false;
    if (this.current) this.stop(this.current);
  }

  private wrapStartSyncingLoop(restore: FacebookFTSRestoreSync): void {
    const original = restore.startSyncingLoop as AnyFn;
    const isActive = (): boolean => this.active && this.current === restore;
    const wrapped = preserveArity(function (this: unknown, ...args: unknown[]) {
      if (!isActive()) return Promise.resolve();
      return Reflect.apply(original, this, args);
    }, original);
    try {
      restore.startSyncingLoop = wrapped;
      this.wrapped.add(restore);
    } catch {}
  }

  private start(restore: FacebookFTSRestoreSync): void {
    try {
      restore.setKeepWhileLoop_FOR_TESTING_ONLY(true);
      restore.startSyncingLoop();
      this.hooks.onWake?.();
    } catch {}
  }

  private stop(restore: FacebookFTSRestoreSync): void {
    try {
      restore.setKeepWhileLoop_FOR_TESTING_ONLY(false);
      restore.setIsStarted(false);
      this.hooks.onPause?.();
    } catch {}
  }
}

export function isConversationSearchInput({
  hasAccessibleName,
  insideForm,
  role,
  type,
}: FacebookSearchInputDescriptor): boolean {
  if (insideForm || !hasAccessibleName) return false;
  return role === 'searchbox' || type === 'search' || type === 'text' || type === '';
}

export function isMediaRestoreTrigger({
  ariaExpanded,
  insideComposer,
  insideDetails,
  insideLog,
  insideMain,
  isInteractive,
  isTextInput,
}: FacebookMediaTriggerDescriptor): boolean {
  if (!isInteractive || isTextInput) return false;
  if (insideDetails) return true;
  return insideMain && !insideLog && !insideComposer && ariaExpanded === 'false';
}

export function opensConversationInfo(ariaExpanded: string | null, detailsOpen: boolean): boolean {
  return ariaExpanded === null ? !detailsOpen : ariaExpanded === 'false';
}

export function createTimedWake(
  coordinator: Pick<FacebookFTSIdleCoordinator, 'wake' | 'pause'>,
  scheduleTimeout: (fn: () => void, ms?: number) => unknown,
  cancelTimeout: (id: unknown) => void,
  nowFn: () => number,
  wakeMs = RESTORE_SYNC_WAKE_MS,
  renewThrottleMs = RESTORE_SYNC_RENEW_THROTTLE_MS,
): (throttle?: boolean) => void {
  let pauseTimer: unknown;
  let hasTimer = false;
  let armedAt = 0;

  return (throttle = false): void => {
    const now = nowFn();
    if (throttle && hasTimer && now - armedAt < renewThrottleMs) return;
    coordinator.wake();
    if (hasTimer) cancelTimeout(pauseTimer);
    armedAt = now;
    hasTimer = true;
    pauseTimer = scheduleTimeout(() => {
      hasTimer = false;
      pauseTimer = undefined;
      coordinator.pause();
    }, wakeMs);
  };
}

function eventTargetElement(target: EventTarget | null): Element | null {
  if (!target || typeof target !== 'object') return null;
  if ('closest' in target && typeof (target as Element).closest === 'function') {
    return target as Element;
  }
  if ('parentElement' in target) {
    const parent = (target as Node).parentElement;
    if (parent && typeof parent.closest === 'function') return parent;
  }
  return null;
}

function isInsideDetailsPane(el: Element): boolean {
  return el.closest('[data-fmess-ui="details"], [role="complementary"]') !== null;
}

function isDetailsPaneOpen(doc: Document): boolean {
  return typeof doc.querySelector === 'function'
    ? doc.querySelector('[data-fmess-ui="details"], [role="complementary"]') !== null
    : false;
}

function isInsideComposer(el: Element): boolean {
  if (el.closest('[data-fmess-ui="composer"]') !== null) return true;
  const region = el.closest('[role="region"]');
  return (
    region !== null &&
    region.querySelector('[role="log"]') === null &&
    region.querySelector('[role="textbox"][contenteditable="true"]') !== null
  );
}

function isSearchInputElement(el: Element): boolean {
  const tag = el.tagName?.toUpperCase();
  if (tag !== 'INPUT') return false;
  const input = el as HTMLInputElement;
  const ariaLabel = input.getAttribute('aria-label') ?? '';
  const placeholder = input.getAttribute('placeholder') ?? input.placeholder ?? '';
  return isConversationSearchInput({
    hasAccessibleName: Boolean(ariaLabel.trim() || placeholder.trim()),
    insideForm: input.closest('form') !== null,
    role: input.getAttribute('role'),
    type: (input.getAttribute('type') ?? input.type ?? '').toLowerCase(),
  });
}

export function installRestoreSyncWakeListeners(
  doc: Document | null | undefined,
  wakeFts: (throttle?: boolean) => void,
  wakeMedia: (throttle?: boolean) => void,
): void {
  if (!doc || typeof doc.addEventListener !== 'function') return;

  const maybeWakeSearch = (event: Event): void => {
    if (!event.isTrusted) return;
    const target = eventTargetElement(event.target);
    if (target && isSearchInputElement(target)) {
      wakeFts();
    }
  };

  const maybeWakeInteractive = (event: Event): void => {
    if (!event.isTrusted) return;
    const target = eventTargetElement(event.target);
    if (!target) return;

    if (target.closest('[data-fmess-ui="details-search"]') !== null) {
      wakeFts();
      return;
    }

    const infoButton = target.closest('[data-fmess-ui="info"]');
    if (infoButton !== null) {
      if (opensConversationInfo(infoButton.getAttribute('aria-expanded'), isDetailsPaneOpen(doc))) {
        wakeMedia();
      }
      return;
    }

    const control = target.closest(
      'button, a, [role="button"], [role="tab"], [role="link"], [role="menuitem"]',
    );
    const anchor = control ?? target;
    if (
      isMediaRestoreTrigger({
        ariaExpanded: control?.getAttribute('aria-expanded') ?? null,
        insideComposer: isInsideComposer(anchor),
        insideDetails: isInsideDetailsPane(anchor),
        insideLog: anchor.closest('[role="log"]') !== null,
        insideMain: anchor.closest('[role="main"]') !== null,
        isInteractive: control !== null,
        isTextInput: target.closest('input, textarea, [role="searchbox"], [role="textbox"]') !== null,
      })
    ) {
      wakeMedia();
    }
  };

  doc.addEventListener('focusin', maybeWakeSearch, true);
  doc.addEventListener('input', maybeWakeSearch, true);
  doc.addEventListener('click', maybeWakeInteractive, true);
  doc.addEventListener(
    'keydown',
    (event) => {
      const key = (event as KeyboardEvent).key;
      if (key === 'Enter' || key === ' ') maybeWakeInteractive(event);
    },
    true,
  );
  doc.addEventListener(
    'scroll',
    (event) => {
      if (!event.isTrusted) return;
      const target = eventTargetElement(event.target);
      if (target && isInsideDetailsPane(target)) {
        wakeMedia(true);
      }
    },
    { capture: true, passive: true },
  );
}
