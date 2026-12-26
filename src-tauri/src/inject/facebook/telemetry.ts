export const RESOURCE_TIMING_BUFFER_CAP = 50;

export interface ResourceTimingPerformanceLike {
  setResourceTimingBufferSize?: (maxSize: number) => void;
  clearResourceTimings?: () => void;
  addEventListener?: (type: string, listener: (event: Pick<Event, 'isTrusted'>) => void) => void;
}

type DeferredScheduler = (fn: () => void, ms?: number) => unknown;
type AnyFn = (...args: unknown[]) => unknown;
type TelemetryMethodSpec = readonly [method: string, blockedResult: () => unknown];

const returnUndefined = (): undefined => undefined;
const returnFalse = (): false => false;
const returnEmptyArray = (): unknown[] => [];
const returnResolvedPromise = (): Promise<void> => Promise.resolve();
const noop = (): void => {};
const returnNoop = (): (() => void) => noop;

const ODS_METHODS = ['bumpEntityKey', 'bumpFraction', 'flush', 'setEntitySample'] as const;
const FALCO_METHODS = ['log', 'logAsync', 'logCritical', 'logImmediately'] as const;
const HYPERION_METHODS = ['init', 'initSurfaces'] as const;
const TYPING_PERF_METHODS = ['init', 'track', 'start', 'measure'] as const;
const RESPONSIVE_TRACKER_METHODS = ['init', 'postEvent', 'postEventLightweight', 'start'] as const;
const ZENON_LOG_METHODS = [
  'logCallStartEvents',
  'uploadLogs',
  'uploadLSLogs',
  'uploadPendingLogs',
  'maybeUploadLogs',
  'upload',
  'startUploadingLogs',
] as const;

const TELEMETRY_METHOD_SPECS = new Map<string, readonly TelemetryMethodSpec[]>([
  ['Banzai', [['post', returnUndefined]]],
  [
    'BanzaiLazyQueue',
    [
      ['queuePost', returnUndefined],
      ['flushQueue', returnEmptyArray],
    ],
  ],
  ['ODS', ODS_METHODS.map((method) => [method, returnUndefined] as const)],
  ['TimeSpentImmediateActiveSecondsLogger', [['maybeReportActiveSecond', returnUndefined]]],
  ['TimeSpentImmediateActiveSecondsLoggerComet', [['maybeReportActiveSecond', returnUndefined]]],
  [
    'RSTWebWorkerClientMainThreadImpl',
    [
      ['startRSTFromMainThread', returnUndefined],
      ['startRSTAfterPageLoadFromMainThread', returnUndefined],
    ],
  ],
  [
    'ResponsiveTrackerMainThread',
    RESPONSIVE_TRACKER_METHODS.map((method) => [method, returnUndefined] as const),
  ],
  ['DOMMutationTracker', [['init', returnUndefined]]],
  ['ImageMutationTracker', [['init', returnUndefined]]],
  ['ScrollPerfTracker', [['init', returnUndefined]]],
  ['TypingPerfMetric', TYPING_PERF_METHODS.map((method) => [method, returnNoop] as const)],
  [
    'TypingPerfTracker',
    [
      ['init', returnUndefined],
      ['trackTypingPerf', returnNoop],
      ['unregisterTypingPerf', returnUndefined],
    ],
  ],
  ['ZenonLSLogsUploader', ZENON_LOG_METHODS.map((method) => [method, returnResolvedPromise] as const)],
]);

export const TELEMETRY_MODULE_NAMES: ReadonlySet<string> = new Set([
  ...TELEMETRY_METHOD_SPECS.keys(),
  'FalcoLoggerInternal',
  'hyperionAutoLogging',
]);

const wrappedTelemetryMethods = new WeakSet<object>();
const wrappedFalcoFactories = new WeakSet<object>();

export function preserveArity<T extends AnyFn>(wrapper: T, original: { length: number }): T {
  try {
    Object.defineProperty(wrapper, 'length', { value: original.length });
  } catch {}
  return wrapper;
}

export function readProperty(record: Record<string, unknown>, key: string): unknown {
  try {
    return record[key];
  } catch {
    return undefined;
  }
}

function wrapTelemetryMethod(
  record: Record<string, unknown>,
  key: string,
  blockedResult: () => unknown = returnUndefined,
): boolean {
  const original = readProperty(record, key);
  if (typeof original !== 'function') return false;
  if (wrappedTelemetryMethods.has(original)) return true;

  const wrapped = preserveArity(function () {
    return blockedResult();
  }, original);
  wrappedTelemetryMethods.add(wrapped);
  try {
    record[key] = wrapped;
    return readProperty(record, key) === wrapped;
  } catch {
    return false;
  }
}

function patchFalcoLogger(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  let patched = false;
  for (const method of FALCO_METHODS) {
    if (wrapTelemetryMethod(record, method, returnUndefined)) patched = true;
  }
  return patched;
}

function wrapFalcoFactory(record: Record<string, unknown>): boolean {
  const original = readProperty(record, 'create');
  if (typeof original !== 'function') return false;
  if (wrappedFalcoFactories.has(original)) return true;

  const wrapped = preserveArity(function (this: unknown, ...args: unknown[]) {
    const logger = Reflect.apply(original as AnyFn, this, args);
    patchFalcoLogger(logger);
    return logger;
  }, original);
  wrappedFalcoFactories.add(wrapped);
  try {
    record.create = wrapped;
    return readProperty(record, 'create') === wrapped;
  } catch {
    return false;
  }
}

function patchHyperionAutoLogging(record: Record<string, unknown>): boolean {
  const autoLogging = readProperty(record, 'AutoLogging');
  if (!autoLogging || typeof autoLogging !== 'object') return false;
  const target = autoLogging as Record<string, unknown>;

  let patched = false;
  let needsProxy = false;
  for (const method of HYPERION_METHODS) {
    if (typeof readProperty(target, method) !== 'function') continue;
    if (wrapTelemetryMethod(target, method, returnFalse)) {
      patched = true;
    } else {
      needsProxy = true;
    }
  }
  if (!needsProxy) return patched;

  // AutoLogging is Object.freeze()'d while its parent Haste exports object is
  // writable. Shadow it with forwarding accessors + Proxy so sibling methods
  // still run with the original target receiver and survive freezing.
  try {
    const overrides = new Map<PropertyKey, AnyFn>();
    for (const method of HYPERION_METHODS) {
      const original = readProperty(target, method);
      if (typeof original !== 'function' || wrappedTelemetryMethods.has(original)) continue;
      const wrapped = preserveArity(function () {
        return false;
      }, original);
      wrappedTelemetryMethods.add(wrapped);
      overrides.set(method, wrapped);
    }
    if (overrides.size === 0) return patched;

    const boundMethods = new WeakMap<AnyFn, AnyFn>();
    const wrapMethod = (fn: AnyFn): AnyFn => {
      let bound = boundMethods.get(fn);
      if (!bound) {
        bound = function (this: unknown, ...args: unknown[]) {
          return Reflect.apply(fn, this === proxy ? target : this, args);
        };
        boundMethods.set(fn, bound);
      }
      return bound;
    };

    const shadow = Object.create(Object.getPrototypeOf(target) as object | null) as Record<
      PropertyKey,
      unknown
    >;
    const read = (prop: PropertyKey): unknown => {
      const overridden = overrides.get(prop);
      if (overridden !== undefined) return overridden;
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === 'function' ? wrapMethod(value as AnyFn) : value;
    };
    for (const prop of Reflect.ownKeys(target)) {
      Object.defineProperty(shadow, prop, {
        enumerable: Object.getOwnPropertyDescriptor(target, prop)?.enumerable,
        get: () => read(prop),
      });
    }
    const proxy: Record<string, unknown> = new Proxy(shadow, {
      get: (_, prop) => read(prop),
    }) as Record<string, unknown>;
    if (!Object.isExtensible(target)) Object.preventExtensions(shadow);
    record.AutoLogging = proxy;
    return readProperty(record, 'AutoLogging') === proxy || patched;
  } catch {
    return patched;
  }
}

function patchMethodsOnObject(
  record: Record<string, unknown>,
  specs: readonly TelemetryMethodSpec[],
): boolean {
  let patched = false;
  for (const [method, blockedResult] of specs) {
    if (wrapTelemetryMethod(record, method, blockedResult)) patched = true;
  }
  return patched;
}

function patchTelemetryTarget(
  value: unknown,
  specs: readonly TelemetryMethodSpec[],
  seen: WeakSet<object>,
  namedExportKey?: string,
): boolean {
  if (!value || (typeof value !== 'object' && typeof value !== 'function')) return false;
  if (seen.has(value)) return false;
  seen.add(value);

  const record = value as Record<string, unknown>;
  let patched = patchMethodsOnObject(record, specs);

  if (typeof value === 'function') {
    const proto = readProperty(record, 'prototype');
    if (proto && typeof proto === 'object' && !seen.has(proto)) {
      seen.add(proto);
      if (patchMethodsOnObject(proto as Record<string, unknown>, specs)) patched = true;
    }
    return patched;
  }

  const defaultExport = readProperty(record, 'default');
  if (defaultExport !== undefined && defaultExport !== value) {
    if (patchTelemetryTarget(defaultExport, specs, seen, namedExportKey)) patched = true;
  }
  if (namedExportKey) {
    const namedExport = readProperty(record, namedExportKey);
    if (namedExport !== undefined && namedExport !== value) {
      if (patchTelemetryTarget(namedExport, specs, seen)) patched = true;
    }
  }
  return patched;
}

function patchTelemetryValue(moduleName: string, value: unknown, seen: WeakSet<object>): boolean {
  const specs = TELEMETRY_METHOD_SPECS.get(moduleName);
  if (specs) {
    return patchTelemetryTarget(value, specs, seen, moduleName);
  }
  if (!value || typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);
  const record = value as Record<string, unknown>;

  let patched = false;
  if (moduleName === 'FalcoLoggerInternal') {
    patched = wrapFalcoFactory(record);
  } else if (moduleName === 'hyperionAutoLogging') {
    patched = patchHyperionAutoLogging(record);
  }

  const defaultExport = readProperty(record, 'default');
  if (defaultExport && defaultExport !== value && typeof defaultExport === 'object') {
    if (patchTelemetryValue(moduleName, defaultExport, seen)) patched = true;
  }
  return patched;
}

/**
 * Inspects only the factory return value and the final two Haste arguments
 * (`module` and `exports`) so dependency arguments are never mutated.
 */
export function patchTelemetryExports(
  moduleName: string,
  result: unknown,
  factoryArgs: unknown[],
): boolean {
  const seen = new WeakSet<object>();
  let patched = patchTelemetryValue(moduleName, result, seen);
  const firstExportIndex = Math.max(0, factoryArgs.length - 2);
  for (let index = firstExportIndex; index < factoryArgs.length; index += 1) {
    const candidate = factoryArgs[index];
    if (patchTelemetryValue(moduleName, candidate, seen)) patched = true;
    if (!candidate || typeof candidate !== 'object') continue;
    const record = candidate as Record<string, unknown>;
    if (Object.hasOwn(record, 'exports')) {
      if (patchTelemetryValue(moduleName, readProperty(record, 'exports'), seen)) patched = true;
    }
  }
  return patched;
}

/**
 * Caps PerformanceResourceTiming at 50 entries immediately, clamps post-boot
 * raises via WebIDL unsigned long coercion, and clears on buffer-full events
 * via a deferred macrotask so long sessions do not retain unbounded entries.
 */
export function installResourceTimingBufferCap(
  perf: ResourceTimingPerformanceLike | null | undefined,
  schedule: DeferredScheduler = (fn, ms) => globalThis.setTimeout(fn, ms),
): void {
  if (!perf) return;

  let clearPending = false;
  let requestedSize: number | undefined;

  const hasOwnSetSize = Object.hasOwn(perf, 'setResourceTimingBufferSize');
  const proto = Object.getPrototypeOf(perf) as ResourceTimingPerformanceLike | null;
  const patchTarget =
    hasOwnSetSize && typeof perf.setResourceTimingBufferSize === 'function'
      ? perf
      : proto &&
          proto !== Object.prototype &&
          Object.hasOwn(proto, 'setResourceTimingBufferSize') &&
          typeof proto.setResourceTimingBufferSize === 'function'
        ? proto
        : perf;
  const nativeSetSize =
    typeof patchTarget.setResourceTimingBufferSize === 'function'
      ? patchTarget.setResourceTimingBufferSize
      : typeof perf.setResourceTimingBufferSize === 'function'
        ? perf.setResourceTimingBufferSize
        : undefined;

  if (nativeSetSize) {
    try {
      Reflect.apply(nativeSetSize, perf, [RESOURCE_TIMING_BUFFER_CAP]);
    } catch {}
    try {
      patchTarget.setResourceTimingBufferSize = function (this: unknown, ...args: unknown[]) {
        if (this !== perf || args.length === 0) return Reflect.apply(nativeSetSize, this, args);
        // WebIDL unsigned long coercion (`+x >>> 0`) wraps negatives (e.g. -1 -> 4294967295)
        // so they cannot bypass Math.min(requested, cap).
        const requested = +(args[0] as number) >>> 0;
        const effective = Math.min(requested, RESOURCE_TIMING_BUFFER_CAP);
        Reflect.apply(nativeSetSize, perf, [effective]);
        requestedSize = requested;
      };
    } catch {}
  }

  try {
    perf.clearResourceTimings?.();
  } catch {}

  try {
    perf.addEventListener?.('resourcetimingbufferfull', (event) => {
      try {
        if (!event.isTrusted || clearPending || requestedSize === 0) return;
        clearPending = true;
        schedule(() => {
          clearPending = false;
          if (requestedSize === 0) return;
          try {
            perf.clearResourceTimings?.();
          } catch {}
        }, 0);
      } catch {}
    });
  } catch {}
}
