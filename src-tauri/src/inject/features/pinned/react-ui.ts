import { moduleFunction, type Runtime } from '../../runtime.ts';
import { ATTR_PIN_SOURCE, ATTR_PINNED_ROW, ATTR_THREAD_ID } from '../../theme/contract.ts';
import { PIN_SVG_PATH, PINNED_UTILS_MODULE, type EffectivePin, type PinSessionApi } from './session.ts';

const PINNED_SECTION_SLOT = 'cr:34927';

type AnyFn = (...args: unknown[]) => unknown;

const hasMethods = <const K extends string>(
  value: unknown,
  names: readonly K[],
): value is Record<K, AnyFn> & Record<string, unknown> =>
  Boolean(
    value &&
      (typeof value === 'object' || typeof value === 'function') &&
      names.every((name) => typeof (value as Record<string, unknown>)[name] === 'function'),
  );

const listExports = (result: unknown, args: unknown[]): Record<string, unknown> | null => {
  for (const candidate of [result, ...args.slice(-2)]) {
    const candObj = candidate as { exports?: unknown } | null | undefined;
    for (const value of [candidate, candObj?.exports]) {
      if (value && typeof value === 'object' && typeof (value as Record<string, unknown>).default === 'function') {
        return value as Record<string, unknown>;
      }
    }
  }
  return null;
};

const sameArity = <T extends AnyFn>(fn: T, original: AnyFn): T => {
  try {
    Object.defineProperty(fn, 'length', { value: original.length });
  } catch {}
  return fn;
};

export interface PinnedReactUi {
  createPinnedParts: (load: (name: string) => unknown) => {
    Section: unknown;
    utils: (original: Record<string, unknown>) => Record<string, unknown>;
    wrapList: (List: unknown) => unknown;
  } | null;
  wrapFactory: (factory: AnyFn) => AnyFn;
}

export function createPinnedReactUi(rt: Runtime, session: PinSessionApi): PinnedReactUi {
  const { win, loc } = rt;

  const pinTooltip = (source: 'synced' | 'local'): string =>
    source === 'synced'
      ? rt.say('Pinned (synced across devices)', 'Đã ghim (đồng bộ các thiết bị)')
      : rt.say('Pinned on this device only', 'Chỉ ghim trên thiết bị này');

  function createPinnedParts(load: (name: string) => unknown) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const react = load('react') as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const i64 = load('I64') as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const queries = load('ReQL') as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const suspense = load('ReQLSuspense') as any;
    const useReStore = moduleFunction(load('useReStore')) as () => { tables?: { threads?: unknown } };
    const ThreadListItem = moduleFunction(load('MWThreadListItem.react'));
    const ThreadKeyProvider = (load('MWThreadKey.react') as { MWThreadKeyProvider?: unknown } | null)?.MWThreadKeyProvider;
    const DialogProvider = moduleFunction(load('CometTransientDialogProvider.react'));
    if (
      !hasMethods(react, ['createElement', 'createContext', 'useContext', 'useLayoutEffect', 'useSyncExternalStore', 'useMemo']) ||
      !react.Suspense ||
      typeof react.Component !== 'function' ||
      !hasMethods(i64, ['of_string', 'to_string', 'equal']) ||
      !hasMethods(queries, ['fromTableAscending']) ||
      !hasMethods(suspense, ['useFirst']) ||
      typeof useReStore !== 'function' ||
      !ThreadListItem ||
      !ThreadKeyProvider ||
      !DialogProvider
    ) {
      return null;
    }

    const h = react.createElement;
    const { Suspense, useContext, useLayoutEffect, useMemo, useSyncExternalStore } = react;
    let authority: { CLIENT_PARTIAL?: number } | null = null;
    let intEnum: Record<string, AnyFn> | null = null;
    try {
      const rawAuth = load('LSAuthorityLevel') as { default?: { CLIENT_PARTIAL?: number }; CLIENT_PARTIAL?: number } | null;
      authority = rawAuth?.default ?? rawAuth ?? null;
      intEnum = (load('LSIntEnum') as Record<string, AnyFn> | null) ?? null;
    } catch {}
    const partial = authority?.CLIENT_PARTIAL;
    const complete = (thread: { authorityLevel?: unknown }) =>
      typeof partial !== 'number' || !hasMethods(intEnum, ['toNumber']) || (intEnum.toNumber(thread.authorityLevel) as number) > partial;

    let routerContext: { Provider?: unknown } | null = null;
    try {
      routerContext = moduleFunction(win.require?.('CometRouterDispatcherContext')) as { Provider?: unknown } | null;
    } catch {}
    const router = routerContext?.Provider ? routerContext : react.createContext(null);
    const ListView = react.createContext(false) as { Provider: unknown };

    const failureListeners = new Set<() => void>();
    const subscribeFailure = (listener: () => void) => {
      failureListeners.add(listener);
      return () => failureListeners.delete(listener);
    };
    const hasFailed = () => session.isFailed();

    const BaseComponent = react.Component as unknown as new (props: { children?: unknown }) => {
      props: { children?: unknown };
      state: { failed: boolean };
    };
    class Boundary extends BaseComponent {
      constructor(props: { children?: unknown }) {
        super(props);
        this.props = props;
        this.state = { failed: false };
      }
      static getDerivedStateFromError() {
        return { failed: true };
      }
      componentDidCatch(error: unknown) {
        rt.note('pinned', [error]);
        if (session.isFailed()) return;
        session.markFailed();
        for (const listener of [...failureListeners]) listener();
      }
      render() {
        return this.state.failed ? null : (this.props.children ?? null);
      }
    }

    function PinBadge(props: { source: 'synced' | 'local' }) {
      const source = props.source;
      const tip = pinTooltip(source);
      const isSynced = source === 'synced';
      return h(
        'span',
        {
          className: 'fmess-pin-badge',
          [ATTR_PIN_SOURCE]: source,
          title: tip,
          'aria-label': tip,
        },
        h(
          'svg',
          { viewBox: '0 0 24 24', width: 13, height: 13, 'aria-hidden': 'true' },
          h('path', {
            d: PIN_SVG_PATH,
            fill: isSynced ? 'currentColor' : 'none',
            stroke: isSynced ? 'none' : 'currentColor',
            strokeWidth: isSynced ? 0 : 1.75,
            strokeLinejoin: 'round',
          }),
        ),
      );
    }

    function FallbackRow(props: { pin: EffectivePin }) {
      const pin = props.pin;
      const dispatcher = useContext(router) as { go?: (path: string, opts: Record<string, unknown>) => void } | null;
      const path = `/messages/t/${pin.id}/`;
      const label = rt.say('Pinned chat', 'Đoạn chat đã ghim');
      const open = (event: MouseEvent) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        if (!hasMethods(dispatcher, ['go'])) return;
        event.preventDefault();
        try {
          dispatcher.go!(path, {});
        } catch {
          loc.assign(path);
        }
      };
      return h(
        'div',
        {
          role: 'row',
          className: 'fmess-pinned-fallback',
          [ATTR_PINNED_ROW]: pin.source,
          [ATTR_THREAD_ID]: pin.id,
        },
        h(
          'div',
          { role: 'gridcell' },
          h(
            'a',
            {
              href: path,
              role: 'link',
              'aria-label': label,
              onClick: open,
            },
            h(
              'svg',
              { className: 'fmess-pinned-fallback-avatar', viewBox: '0 0 40 40', 'aria-hidden': 'true' },
              h('circle', { cx: 20, cy: 20, r: 20 }),
              h('path', {
                d: 'M20 11a4 4 0 1 1 0 8 4 4 0 0 1 0-8Zm0 10c4.4 0 8 2.2 8 5v2H12v-2c0-2.8 3.6-5 8-5Z',
                fill: 'currentColor',
                opacity: 0.55,
              }),
            ),
            h('span', { dir: 'auto' }, label),
          ),
        ),
        h(PinBadge, { source: pin.source }),
      );
    }

    function PinnedRow(props: { pin: EffectivePin; list: Record<string, unknown> }) {
      const { pin, list } = props;
      const db = useReStore();
      const thread = suspense.useFirst(
        () => queries.fromTableAscending(db?.tables?.threads).getKeyRange(i64.of_string(pin.id)),
        [db, pin.id],
        'FMessPinnedChats.row',
      );
      const renderSession = session.getCurrentSession();
      useLayoutEffect(() => {
        if (!renderSession) return;
        const id = pin.id;
        renderSession.settledRows.set(id, (renderSession.settledRows.get(id) ?? 0) + 1);
        session.notifySplashReady();
        return () => {
          const next = (renderSession.settledRows.get(id) ?? 0) - 1;
          if (next > 0) renderSession.settledRows.set(id, next);
          else renderSession.settledRows.delete(id);
          session.notifySplashReady();
        };
      }, [pin.id, renderSession]);
      if (!thread || !complete(thread)) return h(FallbackRow, { pin });
      if (thread.folderName && thread.folderName !== 'inbox') return null;
      if (list.parentThreadKey != null && !i64.equal(thread.parentThreadKey, list.parentThreadKey)) return null;
      const selected = list.selectedThreadKey != null && i64.equal(list.selectedThreadKey, thread.threadKey);
      return h(
        'div',
        {
          className: 'fmess-pinned-row',
          [ATTR_PINNED_ROW]: pin.source,
          [ATTR_THREAD_ID]: pin.id,
        },
        h(
          ThreadKeyProvider,
          { id: thread.threadKey },
          h(
            DialogProvider,
            null,
            h(ThreadListItem, {
              lsEntryPoint: list.lsEntryPoint,
              lsSubEntryPoint: list.lsSubEntryPoint,
              messagingEntrypoint: list.messagingEntrypoint,
              onClose: list.onClose,
              selected,
              showFollowUpReminder: false,
              size: 56,
              thread,
            }),
          ),
        ),
        h(PinBadge, { source: pin.source }),
      );
    }

    function FMessPinnedChats(props: Record<string, unknown>) {
      const shown = useContext(ListView) as boolean;
      const pins = useSyncExternalStore(session.pinnedStore.subscribe, session.pinnedStore.getSnapshot) as EffectivePin[];
      const broken = useSyncExternalStore(subscribeFailure, hasFailed) as boolean;
      if (!shown || broken || pins.length === 0) return null;
      return h(
        Boundary,
        null,
        h(
          'div',
          { className: 'fmess-pinned-chats', 'data-fmess-ui': 'pinned-chats', role: 'rowgroup' },
          ...pins.map((pin) => h(Suspense, { key: pin.id, fallback: null }, h(PinnedRow, { pin, list: props }))),
        ),
      );
    }

    const utilsCache = new WeakMap<object, Record<string, unknown>>();
    return {
      Section: FMessPinnedChats,
      utils(original: Record<string, unknown>) {
        if (!original || typeof original !== 'object' || typeof original.useFilterPinnedThreads !== 'function') {
          return original;
        }
        let patched = utilsCache.get(original);
        if (!patched) {
          const originalFilterHook = original.useFilterPinnedThreads as AnyFn;
          function useFMessFilterPinnedThreads(this: unknown, ...args: unknown[]) {
            const baseFilter = originalFilterHook.apply(this, args) as ((thread: { threadKey?: unknown }) => boolean) | null;
            const shown = useContext(ListView) as boolean;
            const ids = useSyncExternalStore(session.pinnedStore.subscribe, session.pinnedStore.getIds) as Set<string>;
            const broken = useSyncExternalStore(subscribeFailure, hasFailed) as boolean;
            return useMemo(() => {
              if (!shown || broken || !ids.size || typeof baseFilter !== 'function') return baseFilter;
              return (thread: { threadKey?: unknown }) => {
                if (!baseFilter(thread)) return false;
                try {
                  const key = thread?.threadKey;
                  return key == null || !ids.has(String(i64.to_string(key)));
                } catch {
                  return true;
                }
              };
            }, [baseFilter, shown, broken, ids]);
          }
          patched = { ...original, useFilterPinnedThreads: useFMessFilterPinnedThreads };
          utilsCache.set(original, patched);
        }
        return patched;
      },
      wrapList(List: unknown) {
        return function FMessThreadList(props: Record<string, unknown>) {
          const shown = session.isPinnedListView(props, (value) => String(i64.to_string(value)));
          if (shown) session.markInboxMounted();
          else session.markNonInboxMounted();
          return h(ListView.Provider, { value: shown }, h(List, props));
        };
      },
    };
  }

  const wrapFactory = (factory: AnyFn): AnyFn =>
    sameArity(function (this: unknown, ...args: unknown[]) {
      session.recomputePinnedSnapshot();
      session.startServerPinnedSync();
      const req = args[1];
      const load = args[3];
      if (typeof req !== 'function' || typeof load !== 'function') {
        session.markFailed();
        return Reflect.apply(factory, this, args);
      }
      let parts: ReturnType<typeof createPinnedParts> = null;
      try {
        parts = createPinnedParts(load as (name: string) => unknown);
        if (!parts) session.markFailed();
      } catch (error) {
        session.markFailed();
        rt.note('pinned', [error]);
      }
      args[1] = sameArity(function (this: unknown, ...names: unknown[]) {
        if (parts && names[0] === PINNED_SECTION_SLOT) return parts.Section;
        const value = Reflect.apply(req as AnyFn, this, names);
        return parts && names[0] === PINNED_UTILS_MODULE ? parts.utils(value as Record<string, unknown>) : value;
      }, req as AnyFn);
      args[3] = sameArity(function (this: unknown, ...names: unknown[]) {
        if (parts && names[0] === PINNED_SECTION_SLOT) return parts.Section;
        const value = Reflect.apply(load as AnyFn, this, names);
        return parts && names[0] === PINNED_UTILS_MODULE ? parts.utils(value as Record<string, unknown>) : value;
      }, load as AnyFn);
      const result = Reflect.apply(factory, this, args);
      try {
        const exports = parts && listExports(result, args);
        if (parts && exports) exports.default = parts.wrapList(exports.default);
        else if (parts) session.markFailed();
      } catch (error) {
        session.markFailed();
        rt.note('pinned', [error]);
      }
      return result;
    }, factory);

  return {
    createPinnedParts,
    wrapFactory,
  };
}
