(() => {
  'use strict';

  const accountId = String(window.__fixtureAccount || '10001');
  const fixtureState = {
    activeThreadId: '200001',
    reply: null,
    editing: false,
    recording: false,
    reactionsOpen: false,
    pickerOpen: false,
    viewerSrc: null,
    searchQuery: '',
    searchOpen: false,
    detailsSearchQuery: '',
    menuThreadId: null,
    menuPos: { x: 0, y: 0 },
    nextMsgId: 900,
    cspViolations: [],
    lastSentMessage: null,
    deletedCount: 0,
    errorScreenCalls: 0,
    notificationsFired: 0,
  };

  window.addEventListener('securitypolicyviolation', (event) => {
    fixtureState.cspViolations.push({
      blockedURI: event.blockedURI,
      violatedDirective: event.violatedDirective,
      effectiveDirective: event.effectiveDirective,
    });
  });

  // ---------------------------------------------------------------------------
  // Int64 helpers (Lightspeed [high, low] tuples)
  // ---------------------------------------------------------------------------
  const toBigInt = (v) =>
    Array.isArray(v) ? (BigInt(v[0]) << 32n) + BigInt(v[1] >>> 0) : BigInt(v ?? 0);
  const fromBigInt = (b) => {
    const x = BigInt(b);
    return [Number(x >> 32n), Number(x & 0xffffffffn)];
  };
  const I64 = {
    zero: [0, 0],
    neg_one: [-1, 0xffffffff],
    of_string: (s) => fromBigInt(BigInt(s)),
    to_string: (v) => toBigInt(v).toString(),
    of_float: (n) => fromBigInt(BigInt(Math.trunc(n))),
    to_float: (v) => Number(toBigInt(v)),
    equal: (a, b) => toBigInt(a) === toBigInt(b),
  };

  // ---------------------------------------------------------------------------
  // Mini React-compatible runtime (sufficient for unmodified 17-pinned-chats.js)
  // ---------------------------------------------------------------------------
  const REACT_ELEMENT = Symbol.for('react.element');
  const FRAGMENT = Symbol.for('react.fragment');
  const SUSPENSE = Symbol.for('react.suspense');
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const fiberState = new Map();
  let activeFiber = null;
  let activeHookIdx = 0;
  let activeContextValues = new Map();
  let pendingEffects = [];
  let mountedFiberKeys = new Set();
  const fiberCleanups = new Map();
  let renderScheduled = false;
  let rootRenderer = null;

  function scheduleRender() {
    if (renderScheduled || !rootRenderer) return;
    renderScheduled = true;
    queueMicrotask(() => {
      renderScheduled = false;
      rootRenderer?.();
    });
  }

  function depsChanged(prev, next) {
    if (!prev || !next || prev.length !== next.length) return true;
    for (let i = 0; i < prev.length; i += 1) {
      if (!Object.is(prev[i], next[i])) return true;
    }
    return false;
  }

  function createElement(type, props, ...children) {
    const normalizedProps = { ...(props || {}) };
    const flat = [];
    const push = (item) => {
      if (item === null || item === undefined || item === false || item === true) return;
      if (Array.isArray(item)) {
        for (const c of item) push(c);
        return;
      }
      flat.push(item);
    };
    for (const c of children) push(c);
    if (flat.length === 1) normalizedProps.children = flat[0];
    else if (flat.length > 1) normalizedProps.children = flat;
    const key = normalizedProps.key !== undefined ? normalizedProps.key : null;
    if ('key' in normalizedProps) delete normalizedProps.key;
    return { $$typeof: REACT_ELEMENT, type, props: normalizedProps, key };
  }

  function createContext(defaultValue) {
    const ctx = {
      $$typeof: Symbol.for('react.context'),
      _currentValue: defaultValue,
    };
    ctx.Provider = function ContextProvider(props) {
      return { __fxContext: ctx, value: props.value, children: props.children };
    };
    return ctx;
  }

  function useContext(ctx) {
    return activeContextValues.has(ctx) ? activeContextValues.get(ctx) : ctx._currentValue;
  }

  function getHookSlot() {
    const idx = activeHookIdx++;
    if (!activeFiber) throw new Error('hook called outside component');
    if (activeFiber.hooks.length <= idx) {
      activeFiber.hooks.push({});
    }
    return activeFiber.hooks[idx];
  }

  function useMemo(factory, deps) {
    const slot = getHookSlot();
    if (!slot.has || depsChanged(slot.deps, deps)) {
      slot.value = factory();
      slot.deps = deps;
      slot.has = true;
    }
    return slot.value;
  }

  function useLayoutEffect(fn, deps) {
    const slot = getHookSlot();
    const key = activeFiber.key;
    const hookIdx = activeHookIdx - 1;
    if (!slot.has || depsChanged(slot.deps, deps)) {
      slot.deps = deps;
      slot.has = true;
      pendingEffects.push(() => {
        const cleanups = fiberCleanups.get(key) || new Map();
        const prev = cleanups.get(hookIdx);
        if (typeof prev === 'function') {
          try {
            prev();
          } catch {}
        }
        const next = fn();
        if (typeof next === 'function') cleanups.set(hookIdx, next);
        else cleanups.delete(hookIdx);
        fiberCleanups.set(key, cleanups);
      });
    }
  }

  function useSyncExternalStore(subscribe, getSnapshot) {
    const slot = getHookSlot();
    const snap = getSnapshot();
    slot.snapshot = snap;
    const fiber = activeFiber;
    const hookIdx = activeHookIdx - 1;
    const key = fiber.key;
    if (slot.subscribe !== subscribe) {
      slot.subscribe = subscribe;
      pendingEffects.push(() => {
        const cleanups = fiberCleanups.get(key) || new Map();
        const prev = cleanups.get(`sub:${hookIdx}`);
        if (typeof prev === 'function') prev();
        const onStoreChange = () => {
          try {
            const nextSnap = getSnapshot();
            if (!Object.is(slot.snapshot, nextSnap)) {
              slot.snapshot = nextSnap;
              scheduleRender();
            }
          } catch {
            scheduleRender();
          }
        };
        const unsub = subscribe(onStoreChange);
        cleanups.set(`sub:${hookIdx}`, typeof unsub === 'function' ? unsub : () => {});
        fiberCleanups.set(key, cleanups);
      });
    }
    return snap;
  }

  class Component {
    constructor(props) {
      this.props = props || {};
      this.state = {};
    }
    setState(partial) {
      const next = typeof partial === 'function' ? partial(this.state, this.props) : partial;
      this.state = { ...this.state, ...next };
      scheduleRender();
    }
    render() {
      return null;
    }
  }

  function getOrCreateFiber(key) {
    let fiber = fiberState.get(key);
    if (!fiber) {
      fiber = { key, hooks: [], instance: null };
      fiberState.set(key, fiber);
    }
    mountedFiberKeys.add(key);
    return fiber;
  }

  function setDomProp(el, name, value, isSvg) {
    if (name === 'children' || name === 'key' || name === 'ref') return;
    if (name === 'className') {
      if (isSvg) el.setAttribute('class', value || '');
      else el.className = value || '';
      return;
    }
    if (name === 'style' && value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) {
        if (v == null) el.style[k] = '';
        else el.style[k] = typeof v === 'number' && !/opacity|zIndex|fontWeight|lineHeight/i.test(k) ? `${v}px` : String(v);
      }
      return;
    }
    if (name.startsWith('on') && typeof value === 'function') {
      const eventName = name.slice(2).toLowerCase();
      el.addEventListener(eventName, value);
      return;
    }
    if (value === null || value === undefined || value === false) return;
    if (value === true) {
      el.setAttribute(name, name.startsWith('aria-') || name.startsWith('data-') ? 'true' : '');
      return;
    }
    const attr =
      name === 'strokeWidth'
        ? 'stroke-width'
        : name === 'strokeLinejoin'
          ? 'stroke-linejoin'
          : name === 'strokeLinecap'
            ? 'stroke-linecap'
            : name === 'tabIndex'
              ? 'tabindex'
              : name;
    el.setAttribute(attr, String(value));
  }

  function renderNode(vnode, pathKey, isSvg = false) {
    if (vnode === null || vnode === undefined || vnode === false || vnode === true) return null;
    if (typeof vnode === 'string' || typeof vnode === 'number') {
      return document.createTextNode(String(vnode));
    }
    if (Array.isArray(vnode)) {
      const frag = document.createDocumentFragment();
      vnode.forEach((child, idx) => {
        const key = child && child.key != null ? `${pathKey}.k:${child.key}` : `${pathKey}.${idx}`;
        const dom = renderNode(child, key, isSvg);
        if (dom) frag.appendChild(dom);
      });
      return frag;
    }
    if (vnode.__fxContext) {
      const prevMap = activeContextValues;
      const nextMap = new Map(prevMap);
      nextMap.set(vnode.__fxContext, vnode.value);
      activeContextValues = nextMap;
      try {
        return renderNode(vnode.children, `${pathKey}.ctx`, isSvg);
      } finally {
        activeContextValues = prevMap;
      }
    }
    if (typeof vnode !== 'object' || vnode.$$typeof !== REACT_ELEMENT) return null;

    const { type, props, key } = vnode;
    const nodeKey = key != null ? `${pathKey}/k:${key}` : pathKey;

    if (type === FRAGMENT || type === SUSPENSE) {
      return renderNode(props.children, `${nodeKey}.f`, isSvg);
    }

    if (typeof type === 'string') {
      const nextSvg = isSvg || type === 'svg';
      const el = nextSvg ? document.createElementNS(SVG_NS, type) : document.createElement(type);
      for (const [k, v] of Object.entries(props)) {
        setDomProp(el, k, v, nextSvg);
      }
      const childDom = renderNode(props.children, `${nodeKey}.c`, nextSvg);
      if (childDom) el.appendChild(childDom);
      return el;
    }

    if (typeof type === 'function') {
      const fiber = getOrCreateFiber(nodeKey);
      if (type.prototype && type.prototype.isReactComponent) {
        if (!fiber.instance) fiber.instance = new type(props);
        else fiber.instance.props = props;
        try {
          const out = fiber.instance.render();
          return renderNode(out, `${nodeKey}.r`, isSvg);
        } catch (err) {
          if (typeof type.getDerivedStateFromError === 'function') {
            fiber.instance.state = {
              ...fiber.instance.state,
              ...type.getDerivedStateFromError(err),
            };
          }
          if (typeof fiber.instance.componentDidCatch === 'function') {
            fiber.instance.componentDidCatch(err, { componentStack: '' });
          }
          const out = fiber.instance.render();
          return renderNode(out, `${nodeKey}.r`, isSvg);
        }
      }
      const prevFiber = activeFiber;
      const prevIdx = activeHookIdx;
      activeFiber = fiber;
      activeHookIdx = 0;
      let out = null;
      try {
        out = type(props);
      } finally {
        activeFiber = prevFiber;
        activeHookIdx = prevIdx;
      }
      return renderNode(out, `${nodeKey}.fn`, isSvg);
    }

    return null;
  }

  Component.prototype.isReactComponent = true;

  function renderReactRoot(container, element) {
    mountedFiberKeys = new Set();
    pendingEffects = [];
    const dom = renderNode(element, 'root', false);
    container.replaceChildren(dom || '');

    for (const [key, cleanups] of [...fiberCleanups.entries()]) {
      if (!mountedFiberKeys.has(key)) {
        for (const fn of cleanups.values()) {
          try {
            fn();
          } catch {}
        }
        fiberCleanups.delete(key);
        fiberState.delete(key);
      }
    }

    const effects = pendingEffects;
    pendingEffects = [];
    for (const eff of effects) eff();
  }

  const React = {
    Fragment: FRAGMENT,
    Suspense: SUSPENSE,
    Component,
    createElement,
    createContext,
    useContext,
    useMemo,
    useLayoutEffect,
    useSyncExternalStore,
  };

  // ---------------------------------------------------------------------------
  // Synthetic Lightspeed database (LSDatabaseSingleton + ReQL + ReQLSuspense)
  // ---------------------------------------------------------------------------
  const now = Date.now();
  const threadRows = [
    {
      threadKey: I64.of_string('200001'),
      threadTags: fromBigInt(16384n), // bit 14 = server-synced mobile pin
      folderName: 'inbox',
      parentThreadKey: I64.zero,
      lastActivityTimestampMs: fromBigInt(BigInt(now - 60_000)),
      lastReadWatermarkTimestampMs: fromBigInt(BigInt(now - 30_000)),
      muteExpireTimeMs: I64.zero,
      snippetSenderContactId: I64.of_string('300001'),
      authorityLevel: 80,
      threadType: 1,
      threadName: 'Alice Synced',
      snippet: 'See you at 3pm!',
      age: '1m',
      avatar: '/__fixture/assets/avatar-alice.svg',
      isUnread: false,
    },
    {
      threadKey: I64.of_string('200002'),
      threadTags: I64.zero,
      folderName: 'inbox',
      parentThreadKey: I64.zero,
      lastActivityTimestampMs: fromBigInt(BigInt(now - 120_000)),
      lastReadWatermarkTimestampMs: fromBigInt(BigInt(now - 60_000)),
      muteExpireTimeMs: I64.zero,
      snippetSenderContactId: I64.of_string('300002'),
      authorityLevel: 80,
      threadType: 1,
      threadName: 'Bob Local',
      snippet: 'Draft pushed to branch.',
      age: '2m',
      avatar: '/__fixture/assets/avatar-bob.svg',
      isUnread: false,
    },
    {
      threadKey: I64.of_string('200003'),
      threadTags: I64.zero,
      folderName: 'inbox',
      parentThreadKey: I64.zero,
      lastActivityTimestampMs: fromBigInt(BigInt(now - 180_000)),
      lastReadWatermarkTimestampMs: fromBigInt(BigInt(now - 600_000)),
      muteExpireTimeMs: I64.zero,
      snippetSenderContactId: I64.of_string('300003'),
      authorityLevel: 80,
      threadType: 1,
      threadName: 'Carol Unread',
      snippet: 'New photo in chat',
      age: '3m',
      avatar: '/__fixture/assets/avatar-carol.svg',
      isUnread: true,
    },
    {
      threadKey: I64.of_string('200004'),
      threadTags: I64.zero,
      folderName: 'inbox',
      parentThreadKey: I64.zero,
      lastActivityTimestampMs: fromBigInt(BigInt(now - 300_000)),
      lastReadWatermarkTimestampMs: fromBigInt(BigInt(now - 200_000)),
      muteExpireTimeMs: I64.zero,
      snippetSenderContactId: I64.of_string('300004'),
      authorityLevel: 80,
      threadType: 1,
      threadName: 'Dave Regular',
      snippet: 'Sounds good to me.',
      age: '5m',
      avatar: '/__fixture/assets/avatar-dave.svg',
      isUnread: false,
    },
    {
      threadKey: I64.of_string('200005'),
      threadTags: I64.zero,
      folderName: 'inbox',
      parentThreadKey: I64.zero,
      lastActivityTimestampMs: fromBigInt(BigInt(now - 600_000)),
      lastReadWatermarkTimestampMs: fromBigInt(BigInt(now - 500_000)),
      muteExpireTimeMs: I64.zero,
      snippetSenderContactId: I64.of_string('300005'),
      authorityLevel: 80,
      threadType: 1,
      threadName: 'Eve Regular',
      snippet: 'Thanks!',
      age: '10m',
      avatar: '/__fixture/assets/avatar-eve.svg',
      isUnread: false,
    },
  ];

  const messagesByThread = {
    '200001': [
      { id: 'm1', sender: 'Alice Synced', out: false, text: 'Hey! Check out this landscape shot.', avatar: '/__fixture/assets/avatar-alice.svg' },
      { id: 'm2', sender: 'Alice Synced', out: false, image: '/__fixture/assets/sample-photo.svg', avatar: '/__fixture/assets/avatar-alice.svg' },
      { id: 'm3', sender: 'Me', out: true, text: 'Looks crisp! See you at 3pm.' },
    ],
    '200002': [
      { id: 'm4', sender: 'Bob Local', out: false, text: 'Draft pushed to branch.', avatar: '/__fixture/assets/avatar-bob.svg' },
    ],
    '200003': [
      { id: 'm5', sender: 'Carol Unread', out: false, text: 'New photo in chat', avatar: '/__fixture/assets/avatar-carol.svg' },
    ],
    '200004': [
      { id: 'm6', sender: 'Dave Regular', out: false, text: 'Sounds good to me.', avatar: '/__fixture/assets/avatar-dave.svg' },
    ],
    '200005': [
      { id: 'm7', sender: 'Eve Regular', out: false, text: 'Thanks!', avatar: '/__fixture/assets/avatar-eve.svg' },
    ],
  };

  const threadSubscribers = new Set();
  const messageSubscribers = new Set();
  function notifyThreads(row = null, operation = 'put') {
    for (const cb of [...threadSubscribers]) {
      try {
        cb([], row ? { operation, value: { ...row } } : {});
      } catch {}
    }
    scheduleRender();
  }
  function notifyMessages(row, operation = 'add') {
    for (const cb of [...messageSubscribers]) {
      try {
        cb([], { operation, value: { ...row } });
      } catch {}
    }
  }

  function makeTable(rows, desc = false) {
    const getRows = () => {
      const copy = [...rows];
      copy.sort((a, b) => {
        const diff = toBigInt(a.lastActivityTimestampMs) - toBigInt(b.lastActivityTimestampMs);
        const cmp = diff < 0n ? -1 : diff > 0n ? 1 : 0;
        return desc ? -cmp : cmp;
      });
      return copy;
    };
    const makeQuery = (sourceRows) => ({
      take(n) {
        return makeQuery(() => sourceRows().slice(0, n));
      },
      getKeyRange(key) {
        const target = I64.to_string(key);
        return makeQuery(() => sourceRows().filter((r) => I64.to_string(r.threadKey) === target));
      },
      subscribe(cb) {
        threadSubscribers.add(cb);
        return () => threadSubscribers.delete(cb);
      },
      _rows: sourceRows,
    });
    return {
      index() {
        return makeTable(rows, desc);
      },
      _getRows: getRows,
      _makeQuery: (d) =>
        makeQuery(() => {
          const copy = [...rows];
          copy.sort((a, b) => {
            const diff = toBigInt(a.lastActivityTimestampMs) - toBigInt(b.lastActivityTimestampMs);
            const cmp = diff < 0n ? -1 : diff > 0n ? 1 : 0;
            return d ? -cmp : cmp;
          });
          return copy;
        }),
    };
  }

  const threadsTable = makeTable(threadRows, false);
  const lsMessageRows = [];
  const lsReactionRows = [];
  const lsAttachmentRows = [];
  const contactsRows = new Map([
    ['300001', { id: I64.of_string('300001'), name: 'Alice Synced', blockedByViewerStatus: I64.zero }],
    ['300002', { id: I64.of_string('300002'), name: 'Bob Local', blockedByViewerStatus: I64.zero }],
    ['300003', { id: I64.of_string('300003'), name: 'Carol Unread', blockedByViewerStatus: I64.zero }],
    ['300004', { id: I64.of_string('300004'), name: 'Dave Regular', blockedByViewerStatus: I64.zero }],
    ['300005', { id: I64.of_string('300005'), name: 'Eve Regular', blockedByViewerStatus: I64.zero }],
  ]);
  const participantsRows = new Map([
    ['200001:300001', { threadKey: I64.of_string('200001'), contactId: I64.of_string('300001'), nickname: null }],
    ['200002:300002', { threadKey: I64.of_string('200002'), contactId: I64.of_string('300002'), nickname: null }],
    ['200003:300003', { threadKey: I64.of_string('200003'), contactId: I64.of_string('300003'), nickname: null }],
    ['200004:300004', { threadKey: I64.of_string('200004'), contactId: I64.of_string('300004'), nickname: null }],
    ['200005:300005', { threadKey: I64.of_string('200005'), contactId: I64.of_string('300005'), nickname: null }],
  ]);

  function makeMessagesQuery(desc) {
    const build = (sourceRows) => ({
      take(n) {
        return build(() => sourceRows().slice(0, n));
      },
      getKeyRange(threadKey, timestampMs, messageId) {
        const tStr = threadKey !== undefined ? I64.to_string(threadKey) : null;
        const tsStr = timestampMs !== undefined ? I64.to_string(timestampMs) : null;
        const idStr = messageId !== undefined ? String(messageId) : null;
        return build(() =>
          sourceRows().filter((r) => {
            if (tStr !== null && I64.to_string(r.threadKey) !== tStr) return false;
            if (tsStr !== null && I64.to_string(r.timestampMs) !== tsStr) return false;
            if (idStr !== null && String(r.messageId) !== idStr) return false;
            return true;
          }),
        );
      },
      subscribe(cb) {
        messageSubscribers.add(cb);
        return () => messageSubscribers.delete(cb);
      },
      _rows: sourceRows,
    });
    return build(() => {
      const copy = [...lsMessageRows];
      copy.sort((a, b) => {
        const diff = toBigInt(a.primarySortKey ?? a.timestampMs) - toBigInt(b.primarySortKey ?? b.timestampMs);
        const cmp = diff < 0n ? -1 : diff > 0n ? 1 : 0;
        return desc ? -cmp : cmp;
      });
      return copy;
    });
  }

  let globalMuteUntil = I64.zero;
  let soundsOnPref = true;

  const db = {
    tables: {
      threads: {
        index: () => threadsTable.index(),
        _makeQuery: threadsTable._makeQuery,
      },
      messages: {
        _makeQuery: (desc) => makeMessagesQuery(desc),
      },
      reactions: {
        _makeQuery: () => ({
          getKeyRange: (threadKey) => {
            const tStr = I64.to_string(threadKey);
            return { _rows: () => lsReactionRows.filter((r) => I64.to_string(r.threadKey) === tStr) };
          },
          _rows: () => [...lsReactionRows],
        }),
      },
      attachments: {
        _makeQuery: () => ({
          getKeyRange: (threadKey, messageId) => {
            const tStr = I64.to_string(threadKey);
            const idStr = messageId !== undefined ? String(messageId) : null;
            return {
              _rows: () =>
                lsAttachmentRows.filter(
                  (r) => I64.to_string(r.threadKey) === tStr && (idStr === null || String(r.messageId) === idStr),
                ),
            };
          },
          _rows: () => [...lsAttachmentRows],
        }),
      },
      contacts: {
        _makeQuery: () => ({
          getKeyRange: (id) => ({
            _rows: () => {
              const row = contactsRows.get(I64.to_string(id));
              return row ? [row] : [];
            },
          }),
        }),
      },
      participants: {
        _makeQuery: () => ({
          getKeyRange: (threadKey, contactId) => ({
            _rows: () => {
              const row = participantsRows.get(`${I64.to_string(threadKey)}:${I64.to_string(contactId)}`);
              return row ? [row] : [];
            },
          }),
        }),
      },
      notification_settings: {
        get: async () => ({ globalMuteUntil }),
      },
    },
    runInTransaction: async (fn) => fn({}),
  };

  const ReQL = {
    fromTableAscending(table) {
      return table._makeQuery ? table._makeQuery(false) : { _rows: () => [], getKeyRange: () => ({ _rows: () => [] }), subscribe: () => () => {}, take: () => ({ _rows: () => [] }) };
    },
    fromTableDescending(table) {
      return table._makeQuery ? table._makeQuery(true) : { _rows: () => [], getKeyRange: () => ({ _rows: () => [] }), subscribe: () => () => {}, take: () => ({ _rows: () => [] }) };
    },
    toArrayAsync: async (query) => (query && typeof query._rows === 'function' ? query._rows() : []),
    firstAsync: async (query) => {
      const list = query && typeof query._rows === 'function' ? query._rows() : [];
      return list[0] ?? null;
    },
  };

  const ReQLSuspense = {
    useFirst(makeQuery) {
      const q = makeQuery();
      const list = q && typeof q._rows === 'function' ? q._rows() : [];
      return list[0] ?? null;
    },
  };

  // ---------------------------------------------------------------------------
  // Mock Facebook module loader (triggers 03-facebook-modules.js setter!)
  // ---------------------------------------------------------------------------
  const moduleDefs = new Map();
  const moduleCache = new Map();

  function requireModule(name) {
    if (moduleCache.has(name)) return moduleCache.get(name);
    const def = moduleDefs.get(name);
    if (!def) {
      if (name.startsWith('cr:')) return null;
      throw new Error(`Unknown fixture module: ${name}`);
    }
    const mod = { exports: {} };
    moduleCache.set(name, mod.exports);
    const ret = def.factory(window, requireModule, requireModule, requireModule, mod, mod.exports);
    if (ret !== undefined && Object.keys(mod.exports).length === 0) {
      moduleCache.set(name, ret);
      return ret;
    }
    moduleCache.set(name, mod.exports);
    return mod.exports;
  }

  function requireLazy(names, cb) {
    const mods = names.map((n) => requireModule(n));
    cb?.(...mods);
  }

  // Assign window.__d so Messa's 03-facebook-modules.js Object.defineProperty setter intercepts it!
  window.__d = function defineFixtureModule(name, deps, factory) {
    moduleDefs.set(name, { deps, factory });
  };
  window.require = requireModule;
  window.requireLazy = requireLazy;

  // Register core modules through window.__d
  window.__d('react', [], (_g, _r, _rd, _rl, m) => {
    m.exports = React;
  });

  window.__d('CurrentUserInitialData', [], (_g, _r, _rd, _rl, _m, exports) => {
    exports.USER_ID = accountId;
  });

  window.__d('ServerTime', [], (_g, _r, _rd, _rl, _m, exports) => {
    exports.getMillis = () => Date.now();
  });

  window.__d('I64', [], (_g, _r, _rd, _rl, m) => {
    m.exports = I64;
  });

  window.__d('LSAuthorityLevel', [], (_g, _r, _rd, _rl, _m, exports) => {
    exports.CLIENT_PARTIAL = 50;
  });

  window.__d('LSIntEnum', [], (_g, _r, _rd, _rl, _m, exports) => {
    exports.toNumber = (v) => (typeof v === 'number' ? v : Number(v ?? 0));
  });

  window.__d('gkx', [], (_g, _r, _rd, _rl, _m, exports) => {
    const fn = () => false;
    fn.add = () => {};
    exports.default = fn;
  });

  window.__d('SoundPlayer', [], (_g, _r, _rd, _rl, _m, exports) => {
    exports.play = () => {};
  });

  window.__d('getMWErrorDefinition', [], (_g, _r, _rd, _rl, _m, exports) => {
    exports.default = (error) => ({
      title: `Error: ${error?.name || 'error'}`,
      action: { label: 'Reload' },
    });
  });

  window.__d('useHideNotificationsToasts', [], (_g, _r, _rd, _rl, _m, exports) => {
    exports.default = () => false;
  });

  window.__d('MWDesktopNotifications', [], (_g, _r, _rd, _rl, _m, exports) => {
    exports.getNotificationBody = (message, attachments) => {
      const text = typeof message?.text === 'string' ? message.text.replace(/^vault:/, '') : '';
      return text || (attachments?.length ? 'Sent a photo.' : undefined);
    };
    exports.triggerLocalNotification = async (_db, message) => {
      fixtureState.notificationsFired += 1;
      const contact = message?.senderId ? contactsRows.get(I64.to_string(message.senderId)) : null;
      const title = message?.title || contact?.name || 'Synthetic Message';
      const body =
        message?.body ||
        (typeof message?.text === 'string' ? message.text.replace(/^vault:/, '') : '') ||
        'Hello from fixture';
      new window.Notification(title, {
        body,
        tag: message?.messageId || String(Date.now()),
        silent: Boolean(message?.silent),
      });
    };
  });

  window.__d('ReStoreVaulting', [], (_g, _r, _rd, _rl, _m, exports) => {
    exports.maybeUnvault = (text) => (typeof text === 'string' ? text.replace(/^vault:/, '') : text);
  });

  const darkModeContext = createContext({
    setDarkModeSetting(mode) {
      const dark = mode === 'ENABLED';
      document.documentElement.classList.toggle('__fb-dark-mode', dark);
      document.documentElement.classList.toggle('__fb-light-mode', !dark);
    },
  });

  window.__d('CometDarkModeContext', [], (_g, _r, _rd, _rl, m) => {
    m.exports = darkModeContext;
  });

  window.__d('CometDarkMode', [], (_g, _r, _rd, _rl, _m, exports) => {
    const listeners = new Set();
    let setting = 'DISABLED';
    exports.getDarkModeSetting = () => setting;
    exports.saveDarkModeSetting = (next) => {
      setting = next;
      for (const cb of listeners) cb();
    };
    exports.onDarkModeChange = (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    };
  });

  window.__d('makeCometDarkModeStateProvider.react', [], (_g, _r, _rd, _rl, _m, exports) => {
    exports.default = (options) =>
      function DarkModeProvider(props) {
        return createElement(darkModeContext.Provider, { value: options || darkModeContext._currentValue }, props.children);
      };
  });

  window.__d('Bootloader', [], (_g, _r, _rd, _rl, _m, exports) => {
    exports.loadModules = (names, cb) => {
      for (const n of names) {
        if (moduleDefs.has(n)) requireModule(n);
      }
      cb?.();
    };
  });

  window.__d('ReQL', [], (_g, _r, _rd, _rl, m) => {
    m.exports = ReQL;
  });

  window.__d('ReQLSuspense', [], (_g, _r, _rd, _rl, m) => {
    m.exports = ReQLSuspense;
  });

  window.__d('useReStore', [], (_g, _r, _rd, _rl, _m, exports) => {
    exports.default = () => db;
  });

  window.__d('LSDatabaseSingleton', [], (_g, _r, _rd, _rl, _m, exports) => {
    exports.LSDatabaseSingleton = Promise.resolve(db);
  });

  window.__d('MWInboxSettingsDialog.entrypoint', [], (_g, _r, _rd, _rl, _m, exports) => {
    exports.root = { load: () => Promise.resolve() };
  });

  window.__d('ServerTime', [], (_g, _r, _rd, _rl, _m, exports) => {
    exports.getMillis = () => Date.now();
  });

  window.__d('LSFactory', [], (_g, _r, _rd, _rl, _m, exports) => {
    exports.default = (tx) => tx;
  });

  window.__d('LSOptimisticallyUpdateGlobalMuteUntilStoredProcedure', [], (_g, _r, _rd, _rl, _m, exports) => {
    exports.default = (_store, args) => {
      if (args && args.globalMuteUntil) globalMuteUntil = args.globalMuteUntil;
    };
  });

  window.__d('MessengerNotificationsWriter', [], (_g, _r, _rd, _rl, _m, exports) => {
    exports.updateMute = (_userId, untilSec) => {
      if (typeof untilSec === 'number') {
        globalMuteUntil = untilSec === 0 ? I64.zero : untilSec < 0 ? I64.neg_one : I64.of_float(untilSec);
      }
    };
  });

  window.__d('CometRelayEnvironment', [], (_g, _r, _rd, _rl, m) => {
    m.exports = {};
  });

  window.__d('relay-runtime', [], (_g, _r, _rd, _rl, _m, exports) => {
    exports.fetchQuery = () => ({
      toPromise: () => Promise.resolve({ viewer: { chat_sounds_on: soundsOnPref } }),
    });
  });

  window.__d('resolveActiveStatus', [], (_g, _r, _rd, _rl, _m, exports) => {
    exports.default = () => true;
  });

  window.__d('useCometHomeChatSettingsQuery.graphql', [], (_g, _r, _rd, _rl, m) => {
    m.exports = {};
  });

  window.__d('MWChatChangeSoundsSettingMutation', [], (_g, _r, _rd, _rl, _m, exports) => {
    exports.commit = (_env, vars) => {
      if (vars && typeof vars.sounds_on === 'boolean') soundsOnPref = vars.sounds_on;
      return Promise.resolve();
    };
  });

  window.__d('MWLSPinnedThreadUtils', [], (_g, _r, _rd, _rl, _m, exports) => {
    exports.isPinnedThread = (tags) => (toBigInt(tags) & 16384n) !== 0n;
    exports.useFilterPinnedThreads = () => (thread) =>
      thread && (toBigInt(thread.threadTags) & 16384n) === 0n;
  });

  window.__d('MWPIsThreadUnread', [], (_g, _r, _rd, _rl, _m, exports) => {
    exports.isThreadUnreadForViewer = (chat) =>
      Boolean(chat?.isUnread) || toBigInt(chat?.lastActivityTimestampMs) > toBigInt(chat?.lastReadWatermarkTimestampMs);
  });

  window.__d('LSMessagingThreadTypeUtil', [], (_g, _r, _rd, _rl, _m, exports) => {
    exports.isGroup = (t) => t === 2;
    exports.isArmadilloSecure = (t) => t === 15;
  });

  const ThreadKeyContext = createContext(null);
  window.__d('MWThreadKey.react', [], (_g, _r, _rd, _rl, _m, exports) => {
    exports.MWThreadKeyProvider = function MWThreadKeyProvider(props) {
      return createElement(ThreadKeyContext.Provider, { value: props.id }, props.children);
    };
  });

  window.__d('CometTransientDialogProvider.react', [], (_g, _r, _rd, _rl, _m, exports) => {
    exports.default = function DialogProvider(props) {
      return props.children ?? null;
    };
  });

  window.__d('MWThreadListItem.react', [], (_g, _r, _rd, _rl, _m, exports) => {
    exports.default = function MWThreadListItem(props) {
      const thread = props.thread;
      const id = I64.to_string(thread.threadKey);
      const selected = Boolean(props.selected);
      const href = `/messages/t/${id}/`;
      return createElement(
        'div',
        {
          role: 'row',
          className: `fx-row${selected ? ' selected' : ''}`,
          'data-fmess-thread-id': id,
          'aria-label': thread.threadName,
        },
        createElement(
          'div',
          { role: 'gridcell' },
          createElement(
            'a',
            {
              href,
              role: 'link',
              onClick(ev) {
                ev.preventDefault();
                selectThread(id);
              },
            },
            createElement('img', {
              className: 'fx-avatar',
              src: thread.avatar,
              alt: thread.threadName,
            }),
            createElement(
              'div',
              { className: 'fx-row-text' },
              createElement('span', { className: 'fx-row-name', dir: 'auto' }, thread.threadName),
              thread.isUnread ? createElement('span', { className: 'fx-sr-only' }, 'Unread message:') : null,
              createElement(
                'div',
                { className: 'fx-row-meta' },
                createElement('span', { dir: 'auto' }, thread.snippet),
                createElement('span', { dir: 'auto' }, '·'),
                createElement('span', { dir: 'auto' }, thread.age),
              ),
            ),
          ),
        ),
        createElement(
          'div',
          {
            role: 'button',
            tabIndex: 0,
            'aria-haspopup': 'menu',
            'aria-label': 'More',
            className: 'fx-row-menu-btn',
            onClick(ev) {
              ev.stopPropagation();
              const rect = ev.currentTarget.getBoundingClientRect();
              openThreadMenu(id, rect.right, rect.bottom);
            },
          },
          '⋯',
        ),
      );
    };
  });

  // MWThreadList.react consumes cr:34927 (pinned section slot) and MWLSPinnedThreadUtils.
  // 17-pinned-chats.js wraps this factory via 03-facebook-modules.js when showPinnedChats is true.
  window.__d('MWThreadList.react', ['cr:34927', 'MWLSPinnedThreadUtils'], (_g, req, _rd, load, _m, exports) => {
    const PinnedSection = req('cr:34927');
    const pinnedUtils = req('MWLSPinnedThreadUtils');
    const ThreadListItem = load('MWThreadListItem.react').default;

    exports.default = function MWThreadList(props) {
      const filterFn = pinnedUtils.useFilterPinnedThreads();
      const chronological = threadRows.filter((t) => filterFn(t));
      return createElement(
        'div',
        { role: 'grid', className: 'fx-thread-grid', 'aria-label': 'Chats' },
        PinnedSection ? createElement(PinnedSection, props) : null,
        createElement(
          'div',
          { role: 'rowgroup', 'data-fx-chrono': 'true' },
          chronological.map((thread) =>
            createElement(ThreadListItem, {
              key: I64.to_string(thread.threadKey),
              thread,
              selected: props.selectedThreadKey != null && I64.equal(props.selectedThreadKey, thread.threadKey),
              lsEntryPoint: props.lsEntryPoint,
              lsSubEntryPoint: props.lsSubEntryPoint,
              messagingEntrypoint: props.messagingEntrypoint,
              onClose: props.onClose,
              showFollowUpReminder: false,
              size: 56,
            }),
          ),
        ),
      );
    };
  });

  // ---------------------------------------------------------------------------
  // Shell DOM construction (vanilla DOM keeps composer/search focus stable)
  // ---------------------------------------------------------------------------
  const root = document.getElementById('root');

  // Hidden 56px top banner (hidden by 07-layout.js when html[data-fmess-chats] is active)
  const banner = document.createElement('div');
  banner.setAttribute('role', 'banner');
  banner.textContent = 'Facebook Banner';

  const shell = document.createElement('div');
  shell.className = 'fx-shell';

  // Sidebar [role="navigation"]
  const sidebar = document.createElement('div');
  sidebar.setAttribute('role', 'navigation');
  sidebar.className = 'fx-sidebar';

  const sidebarHead = document.createElement('div');
  sidebarHead.className = 'fx-sidebar-head';
  const sidebarTitle = document.createElement('h1');
  sidebarTitle.textContent = 'Chats';
  const listMenuBtn = document.createElement('div');
  listMenuBtn.setAttribute('role', 'button');
  listMenuBtn.setAttribute('aria-haspopup', 'menu');
  listMenuBtn.setAttribute('tabindex', '0');
  listMenuBtn.className = 'fx-icon-btn';
  listMenuBtn.textContent = '⋯';
  sidebarHead.append(sidebarTitle, listMenuBtn);

  const searchWrap = document.createElement('div');
  searchWrap.className = 'fx-search-wrap';
  const searchInput = document.createElement('input');
  searchInput.type = 'search';
  searchInput.placeholder = 'Search Messenger';
  searchInput.setAttribute('aria-controls', 'fx-search-listbox');
  searchInput.setAttribute('aria-expanded', 'false');
  searchWrap.append(searchInput);

  const threadListHost = document.createElement('div');
  threadListHost.className = 'fx-thread-list-host';

  sidebar.append(sidebarHead, searchWrap, threadListHost);

  // Main chat pane [role="main"]
  const main = document.createElement('div');
  main.setAttribute('role', 'main');
  main.className = 'fx-main';

  const chatRow = document.createElement('div');
  chatRow.className = 'fx-chat-row';

  const chatCol = document.createElement('div');
  chatCol.className = 'fx-chat-col';

  // Header
  const chatHeader = document.createElement('div');
  chatHeader.className = 'fx-chat-header';
  const headerLeft = document.createElement('div');
  headerLeft.className = 'fx-chat-header-left';
  const headerAvatar = document.createElement('img');
  headerAvatar.className = 'fx-chat-header-avatar';
  const headerName = document.createElement('h2');
  headerName.setAttribute('dir', 'auto');
  headerName.style.margin = '0';
  headerName.style.fontSize = '16px';
  headerLeft.append(headerAvatar, headerName);

  const headerActions = document.createElement('div');
  headerActions.className = 'fx-chat-header-actions';
  const mkSvgBtn = (label, d, expanded) => {
    const btn = document.createElement('div');
    btn.setAttribute('role', 'button');
    btn.setAttribute('tabindex', '0');
    btn.setAttribute('aria-label', label);
    if (expanded !== undefined) btn.setAttribute('aria-expanded', String(expanded));
    btn.className = 'fx-icon-btn';
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '20');
    svg.setAttribute('height', '20');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    path.setAttribute('fill', 'currentColor');
    svg.append(path);
    btn.append(svg);
    return btn;
  };
  const audioBtn = mkSvgBtn('Call', 'M6 4h4l2 5-3 2a12 12 0 0 0 4 4l2-3 5 2v4c0 1-1 2-2 2C10 20 4 14 4 6c0-1 1-2 2-2Z');
  const videoBtn = mkSvgBtn('Video', 'M3 6h12a2 2 0 0 1 2 2v2l4-3v10l-4-3v2a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z');
  const infoBtn = mkSvgBtn('Info', 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm1 15h-2v-6h2v6Zm0-8h-2V7h2v2Z', true);
  headerActions.append(audioBtn, videoBtn, infoBtn);
  chatHeader.append(headerLeft, headerActions);

  // Message log [role="log"]
  const logEl = document.createElement('div');
  logEl.setAttribute('role', 'log');
  logEl.className = 'fx-log';

  // Composer [role="region"] (+ dynamic reply bar inserted right before it!)
  const ICON_PATHS = {
    voiceClip: 'M8 .5A3.5 3.5 0 0 0 4.5 4v4a3.5 3.5 0 1 0 7 0V4A3.5 3.5 0 0 0 8 .5Z',
    attach: 'M7 4.25a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0Z',
    sticker: 'M8.305 1h-.61c-1.368 0-2.5 1.132-2.5 2.5v9c0 1.368 1.132 2.5 2.5 2.5h5c1.368 0 2.5-1.132 2.5-2.5v-5L8.305 1Z',
    gif: 'M7.695 1h.61c1.367 0 2.5 1.132 2.5 2.5v9c0 1.368-1.132 2.5-2.5 2.5h-5c-1.368 0-2.5-1.132-2.5-2.5v-9C.195 2.132 1.327 1 2.695 1h5Z',
    moreActions: 'M8 .5a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15zM8.001 4a.75.75 0 0 1 .75.75v2.5h2.499a.75.75 0 0 1 0 1.5H8.75v2.5a.75.75 0 0 1-1.5 0v-2.5H4.75a.75.75 0 0 1 0-1.5h2.501v-2.5A.75.75 0 0 1 8.001 4z',
    recordCancel: 'M8 .5a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15zm2.78 4.72a.75.75 0 0 1 0 1.06L9.06 8l1.72 1.72a.75.75 0 1 1-1.06 1.06L8 9.06l-1.72 1.72a.75.75 0 1 1-1.06-1.06L6.94 8 5.22 6.28a.75.75 0 0 1 1.06-1.06L8 6.94l1.72-1.72a.75.75 0 0 1 1.06 0z',
    recordPause: 'M8 .5a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15zM5.75 5h.5a.75.75 0 0 1 .75.75v4.5a.75.75 0 0 1-.75.75h-.5a.75.75 0 0 1-.75-.75v-4.5A.75.75 0 0 1 5.75 5zm4 0h.5a.75.75 0 0 1 .75.75v4.5a.75.75 0 0 1-.75.75h-.5a.75.75 0 0 1-.75-.75v-4.5A.75.75 0 0 1 9.75 5z',
    emoji: 'M210.5,405 C209.121,405 208,406.121 208,407.5 C208,408.879 209.121,410 210.5,410 Z',
    like: 'M16,9.1c0,0.4-0.1,0.8-0.2,1.2L14.3,15c-0.2,0.6-0.8,1-1.4,1H6V8l3.2-5.3C9.6,2.1 10.4,2.4 10.4,3.1V7h4.1C15.3,7 16,7.9 16,9.1Z',
    send: 'M16.6915026,12.4744748 L3.50612381,13.2599618 C3.19218622,13.2599618 3.03521743,13.4170592 3.03521743,13.5741566 L1.15159189,20.0151496 C0.8376543,20.8006365 0.99,21.89 1.77946707,22.52 C2.41,22.99 3.50612381,23.1 4.13399899,22.8429026 L21.714504,14.0454487 C22.6563168,13.5741566 23.1272231,12.6315722 22.9702544,11.6889879 C22.8132856,11.0605983 22.3423792,10.4322088 21.714504,10.118014 L4.13399899,1.16346272 C3.34915502,0.9 2.40734225,1.00636533 1.77946707,1.4776575 C0.994623095,2.10604706 0.8376543,3.0486314 1.15159189,3.99121575 L3.03521743,10.4322088 C3.03521743,10.5893061 3.34915502,10.7464035 3.50612381,10.7464035 L16.6915026,11.5318905 C16.6915026,11.5318905 17.1624089,11.5318905 17.1624089,12.0031827 C17.1624089,12.4744748 16.6915026,12.4744748 16.6915026,12.4744748 Z',
    editCancel: 'm98.095 917.155 7.75 7.75-7.75 7.75',
    editEmoji: 'M458.25 1079.25a1.001 1.001 0 0 1 0-2 1 1 0 0 1 0 2z',
    editDone: 'm459.3 1078.26-3.718 4-1.882-1.88',
  };

  const makeSvgIcon = (d, viewBox = '0 0 16 16') => {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', viewBox);
    svg.setAttribute('width', '20');
    svg.setAttribute('height', '20');
    if (d) {
      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', d);
      path.setAttribute('fill', 'currentColor');
      svg.append(path);
    } else {
      const rect = document.createElementNS(SVG_NS, 'rect');
      rect.setAttribute('x', '4');
      rect.setAttribute('y', '4');
      rect.setAttribute('width', '8');
      rect.setAttribute('height', '8');
      rect.setAttribute('rx', '1.5');
      rect.setAttribute('fill', 'currentColor');
      svg.append(rect);
    }
    return svg;
  };

  const makeToolBtn = (label, d, viewBox = '0 0 16 16') => {
    const wrap = document.createElement('span');
    const btn = document.createElement('div');
    btn.setAttribute('role', 'button');
    btn.setAttribute('tabindex', '0');
    btn.setAttribute('aria-label', label);
    btn.className = 'fx-icon-btn';
    btn.append(makeSvgIcon(d, viewBox));
    wrap.append(btn);
    return { wrap, btn };
  };

  const composer = document.createElement('div');
  composer.setAttribute('role', 'region');
  composer.className = 'fx-composer';

  const composerTools = document.createElement('div');
  composerTools.className = 'fx-composer-tools';
  const renderComposerTools = () => {
    composerTools.replaceChildren();
    if (fixtureState.recording) {
      const cancelRec = makeToolBtn('Cancel recording', ICON_PATHS.recordCancel);
      cancelRec.btn.addEventListener('click', () => {
        fixtureState.recording = false;
        renderComposerTools();
      });
      const playRec = makeToolBtn('Play recording', ICON_PATHS.recordPause);
      const stopRec = makeToolBtn('Stop recording', null);
      composerTools.append(cancelRec.wrap, playRec.wrap, stopRec.wrap);
    } else {
      composerTools.append(
        makeToolBtn('Open more actions', ICON_PATHS.moreActions).wrap,
        makeToolBtn('Send a voice clip', ICON_PATHS.voiceClip).wrap,
        makeToolBtn('Attach a file', ICON_PATHS.attach).wrap,
        makeToolBtn('Choose a sticker', ICON_PATHS.sticker).wrap,
        makeToolBtn('Choose a GIF', ICON_PATHS.gif).wrap,
      );
    }
  };
  renderComposerTools();

  const composerField = document.createElement('div');
  composerField.className = 'fx-composer-field';
  const textbox = document.createElement('div');
  textbox.setAttribute('role', 'textbox');
  textbox.setAttribute('contenteditable', 'true');
  textbox.setAttribute('aria-label', 'Message');
  textbox.className = 'fx-textbox';

  const pickerTrigger = document.createElement('div');
  pickerTrigger.setAttribute('role', 'button');
  pickerTrigger.setAttribute('tabindex', '0');
  pickerTrigger.setAttribute('aria-label', 'Choose an emoji');
  pickerTrigger.setAttribute('aria-expanded', 'false');
  pickerTrigger.className = 'fx-icon-btn';
  pickerTrigger.append(makeSvgIcon(ICON_PATHS.emoji, '206 402 16 16'));
  composerField.append(textbox, pickerTrigger);

  const sendWrap = document.createElement('span');
  const sendBtn = document.createElement('div');
  sendBtn.setAttribute('role', 'button');
  sendBtn.setAttribute('tabindex', '0');
  sendBtn.setAttribute('aria-label', 'Like');
  sendBtn.className = 'fx-icon-btn';
  const syncSendButtonIcon = () => {
    const hasText = (textbox.textContent || '').trim().length > 0;
    sendBtn.setAttribute('aria-label', hasText ? 'Send' : 'Like');
    sendBtn.replaceChildren(
      makeSvgIcon(hasText ? ICON_PATHS.send : ICON_PATHS.like, hasText ? '0 0 24 24' : '0 0 18 18'),
    );
  };
  syncSendButtonIcon();
  sendWrap.append(sendBtn);

  const composerHolder = document.createElement('div');
  composerHolder.className = 'fx-composer-holder';
  composer.append(composerTools, composerField, sendWrap);
  composerHolder.append(composer);
  chatCol.append(chatHeader, logEl, composerHolder);

  // Details sidebar [role="complementary"]
  const detailsEl = document.createElement('div');
  detailsEl.setAttribute('role', 'complementary');
  detailsEl.className = 'fx-details';

  const detailsTop = document.createElement('div');
  detailsTop.className = 'fx-details-top';
  const detailsAvatar = document.createElement('img');
  detailsAvatar.className = 'fx-details-avatar';
  const detailsName = document.createElement('h2');
  detailsName.setAttribute('dir', 'auto');
  detailsName.style.margin = '0';
  detailsName.style.fontSize = '17px';

  const detailsActions = document.createElement('div');
  detailsActions.className = 'fx-details-actions';
  const detailsIconPaths = {
    Profile: 'M8 4a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z',
    Mute: 'M2.5 6a5.5 5.5 0 0 1 11 0v2.053c0 .446.15.88.425 1.23L14.5 10.5H1.5l1.575-1.217A2 2 0 0 0 2.5 8.053V6z',
    Search: 'M7.5 1a6.5 6.5 0 1 0 3.835 11.749l2.458 2.458 1.414-1.414-2.458-2.458A6.5 6.5 0 0 0 7.5 1z',
  };
  for (const label of ['Profile', 'Mute', 'Search']) {
    const col = document.createElement('div');
    col.className = 'fx-details-action';
    const b = document.createElement('div');
    b.setAttribute('role', 'button');
    b.setAttribute('tabindex', '0');
    b.className = 'fx-icon-btn';
    b.innerHTML = `<svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="${detailsIconPaths[label]}"/></svg>`;
    const l = document.createElement('span');
    l.setAttribute('dir', 'auto');
    l.textContent = label;
    col.append(b, l);
    detailsActions.append(col);
  }
  detailsTop.append(detailsAvatar, detailsName, detailsActions);

  const accordionWrap = document.createElement('div');
  for (const heading of ['Chat info', 'Media & files']) {
    const acc = document.createElement('div');
    acc.setAttribute('role', 'button');
    acc.setAttribute('tabindex', '0');
    acc.setAttribute('aria-expanded', 'false');
    acc.className = 'fx-details-accordion';
    const h3 = document.createElement('h3');
    h3.setAttribute('dir', 'auto');
    h3.textContent = heading;
    const chev = document.createElement('span');
    chev.textContent = '▾';
    acc.append(h3, chev);
    acc.addEventListener('click', () => {
      acc.setAttribute('aria-expanded', acc.getAttribute('aria-expanded') === 'true' ? 'false' : 'true');
    });
    accordionWrap.append(acc);
  }

  const detailsSearchWrap = document.createElement('div');
  detailsSearchWrap.className = 'fx-details-search-wrap';
  const detailsSearchInput = document.createElement('input');
  detailsSearchInput.type = 'search';
  detailsSearchInput.placeholder = 'Search in conversation';
  const detailsResults = document.createElement('div');
  detailsSearchWrap.append(detailsSearchInput, detailsResults);

  detailsEl.append(detailsTop, accordionWrap, detailsSearchWrap);
  chatRow.append(chatCol, detailsEl);
  infoBtn.addEventListener('click', () => {
    const open = detailsEl.parentElement === chatRow;
    if (open) {
      detailsEl.remove();
      infoBtn.setAttribute('aria-pressed', 'false');
    } else {
      chatRow.append(detailsEl);
      infoBtn.setAttribute('aria-pressed', 'true');
    }
  });
  main.append(chatRow);

  shell.append(sidebar, main);

  // Baseline hidden 0x0 dialog (mirrors Messenger's hidden dialog)
  const hiddenDialog = document.createElement('div');
  hiddenDialog.setAttribute('role', 'dialog');
  hiddenDialog.className = 'fx-hidden-dialog';

  root.append(banner, shell, hiddenDialog);

  // ---------------------------------------------------------------------------
  // Dynamic overlays (Search portal, Picker dialog, Lightbox viewer, Context menu)
  // ---------------------------------------------------------------------------
  let searchOverlayEl = null;
  let replyBarEl = null;
  let editPanelEl = null;
  let reactionsMenuEl = null;
  let pickerDialogEl = null;
  let viewerLayerEl = null;
  let contextMenuEl = null;

  function renderDetailsSearch() {
    detailsResults.replaceChildren();
    const q = fixtureState.detailsSearchQuery.trim().toLowerCase();
    const matches = q
      ? threadRows.filter((t) => `${t.threadName} ${t.snippet}`.toLowerCase().includes(q))
      : threadRows.slice(0, 2);
    for (const item of matches) {
      const btn = document.createElement('div');
      btn.setAttribute('role', 'button');
      btn.setAttribute('tabindex', '0');
      btn.className = 'fx-details-result';
      const img = document.createElement('img');
      img.src = item.avatar;
      img.style.width = '28px';
      img.style.height = '28px';
      img.style.borderRadius = '50%';
      const text = document.createElement('div');
      const h3 = document.createElement('h3');
      h3.setAttribute('dir', 'auto');
      h3.textContent = item.threadName;
      const snip = document.createElement('div');
      snip.setAttribute('dir', 'auto');
      snip.className = 'fx-details-result-snippet';
      snip.textContent = item.snippet;
      text.append(h3, snip);
      btn.append(img, text);
      detailsResults.append(btn);
    }
  }

  function renderSearchPortal() {
    const show = fixtureState.searchOpen && fixtureState.searchQuery.trim().length > 0;
    searchInput.setAttribute('aria-expanded', String(show));
    if (!show) {
      searchOverlayEl?.remove();
      searchOverlayEl = null;
      return;
    }
    if (!searchOverlayEl) {
      searchOverlayEl = document.createElement('div');
      searchOverlayEl.className = 'fx-search-overlay';
      const card = document.createElement('div');
      card.className = 'fx-search-card';
      const head = document.createElement('div');
      head.className = 'fx-search-card-head';
      head.textContent = 'Search results';
      const scroller = document.createElement('div');
      scroller.className = 'fx-search-scroller';
      const listbox = document.createElement('div');
      listbox.id = 'fx-search-listbox';
      listbox.setAttribute('role', 'listbox');
      scroller.append(listbox);
      card.append(head, scroller);
      searchOverlayEl.append(card);
      root.append(searchOverlayEl);
    }
    const listbox = searchOverlayEl.querySelector('#fx-search-listbox');
    listbox.replaceChildren();
    const q = fixtureState.searchQuery.trim().toLowerCase();
    const hits = threadRows.filter((t) => `${t.threadName} ${t.snippet}`.toLowerCase().includes(q));
    for (const row of hits) {
      const opt = document.createElement('div');
      opt.setAttribute('role', 'option');
      opt.className = 'fx-search-option';
      const img = document.createElement('img');
      img.src = row.avatar;
      const text = document.createElement('div');
      const name = document.createElement('div');
      name.setAttribute('dir', 'auto');
      name.textContent = row.threadName;
      const snip = document.createElement('div');
      snip.setAttribute('dir', 'auto');
      snip.style.fontSize = '12px';
      snip.style.color = 'var(--secondary-text)';
      snip.textContent = row.snippet;
      text.append(name, snip);
      opt.append(img, text);
      opt.addEventListener('click', () => {
        selectThread(I64.to_string(row.threadKey));
        closeSearch();
      });
      listbox.append(opt);
    }
  }

  function closeSearch() {
    fixtureState.searchOpen = false;
    fixtureState.searchQuery = '';
    searchInput.value = '';
    renderSearchPortal();
  }

  function renderReplyBar() {
    if (!fixtureState.reply) {
      replyBarEl?.remove();
      replyBarEl = null;
      return;
    }
    replyBarEl?.remove();
    const bar = document.createElement('div');
    bar.className = 'fx-reply-bar';
    const textWrap = document.createElement('div');
    textWrap.className = 'fx-reply-text';
    const titleWrap = document.createElement('div');
    titleWrap.className = 'fx-reply-title';
    const h3 = document.createElement('h3');
    h3.textContent = `Replying to ${fixtureState.reply.sender}`;
    titleWrap.append(h3);
    const quote = document.createElement('div');
    quote.className = 'fx-reply-quote';
    quote.setAttribute('dir', 'auto');
    quote.textContent = fixtureState.reply.quote;
    textWrap.append(titleWrap, quote);

    const closeBtn = document.createElement('div');
    closeBtn.setAttribute('role', 'button');
    closeBtn.setAttribute('tabindex', '0');
    closeBtn.setAttribute('aria-label', 'Cancel reply');
    closeBtn.className = 'fx-reply-close';
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => {
      fixtureState.reply = null;
      renderReplyBar();
      textbox.focus();
    });
    bar.append(textWrap, closeBtn);
    composerHolder.insertBefore(bar, composer);
    replyBarEl = bar;
  }

  function renderEditPanel(initialText = 'Original message') {
    if (!fixtureState.editing) {
      editPanelEl?.remove();
      editPanelEl = null;
      if (!composer.isConnected) composerHolder.append(composer);
      renderReplyBar();
      return;
    }
    replyBarEl?.remove();
    replyBarEl = null;
    composer.remove();
    editPanelEl?.remove();

    const cancel = makeToolBtn('Cancel edit', ICON_PATHS.editCancel, '94 913 16 16');
    cancel.btn.addEventListener('click', () => {
      fixtureState.editing = false;
      renderEditPanel();
    });
    const barTitleWrap = document.createElement('div');
    const barH3 = document.createElement('h3');
    barH3.textContent = 'Edit message';
    barTitleWrap.append(barH3);
    const barRight = document.createElement('div');
    barRight.append(cancel.wrap);
    const bar = document.createElement('div');
    bar.className = 'fx-edit-bar';
    bar.append(barTitleWrap, barRight);

    const editTextbox = document.createElement('div');
    editTextbox.setAttribute('role', 'textbox');
    editTextbox.setAttribute('contenteditable', 'true');
    editTextbox.setAttribute('aria-label', 'Edit message');
    editTextbox.className = 'fx-textbox';
    editTextbox.textContent = initialText;
    const tbWrap = document.createElement('div');
    tbWrap.append(editTextbox);

    const emojiBtn = document.createElement('div');
    emojiBtn.setAttribute('role', 'button');
    emojiBtn.setAttribute('tabindex', '0');
    emojiBtn.setAttribute('aria-label', 'Emoji');
    emojiBtn.className = 'fx-icon-btn';
    emojiBtn.append(makeSvgIcon(ICON_PATHS.editEmoji, '450 1072 16 16'));
    const emojiInner = document.createElement('div');
    emojiInner.append(emojiBtn);
    const emojiSpan = document.createElement('span');
    emojiSpan.append(emojiInner);
    const emojiWrap = document.createElement('div');
    emojiWrap.append(emojiSpan);

    const field = document.createElement('div');
    field.className = 'fx-edit-field';
    field.append(tbWrap, emojiWrap);
    const fieldWrap = document.createElement('div');
    fieldWrap.append(field);

    const doneBtn = document.createElement('div');
    doneBtn.setAttribute('role', 'button');
    doneBtn.setAttribute('tabindex', '0');
    doneBtn.setAttribute('aria-label', 'Done editing');
    doneBtn.className = 'fx-icon-btn';
    doneBtn.append(makeSvgIcon(ICON_PATHS.editDone, '450 1072 16 16'));
    doneBtn.addEventListener('click', () => {
      fixtureState.editing = false;
      renderEditPanel();
    });
    const doneInner = document.createElement('div');
    doneInner.append(doneBtn);
    const doneSpan = document.createElement('span');
    doneSpan.append(doneInner);
    const doneWrap = document.createElement('div');
    doneWrap.append(doneSpan);

    const row = document.createElement('div');
    row.className = 'fx-edit-row';
    row.append(fieldWrap, doneWrap);

    const box = document.createElement('div');
    box.append(row);

    const panel = document.createElement('div');
    panel.className = 'fx-edit-composer';
    panel.append(bar, box);

    composerHolder.append(panel);
    editPanelEl = panel;
    editTextbox.focus();
  }

  function renderReactionsMenu() {
    if (!fixtureState.reactionsOpen) {
      reactionsMenuEl?.remove();
      reactionsMenuEl = null;
      return;
    }
    if (reactionsMenuEl) return;
    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    menu.className = 'fx-reactions-menu';
    const emojis = [
      ['👍', '#3b82f6'],
      ['❤️', '#ef4444'],
      ['😂', '#f59e0b'],
      ['😮', '#f59e0b'],
      ['😢', '#3b82f6'],
      ['😡', '#dc2626'],
    ];
    for (const [alt, bg] of emojis) {
      const opt = document.createElement('div');
      opt.setAttribute('role', 'menuitemradio');
      opt.setAttribute('aria-checked', 'false');
      opt.setAttribute('tabindex', '0');
      const img = document.createElement('img');
      img.alt = alt;
      img.src = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="${bg}"/><text x="12" y="16" font-size="11" text-anchor="middle" fill="#fff">•</text></svg>`)}`;
      opt.append(img);
      menu.append(opt);
    }
    const moreBtn = document.createElement('div');
    moreBtn.setAttribute('role', 'button');
    moreBtn.setAttribute('tabindex', '0');
    moreBtn.setAttribute('aria-label', 'More reactions');
    moreBtn.className = 'fx-icon-btn';
    moreBtn.textContent = '+';
    menu.append(moreBtn);
    root.append(menu);
    reactionsMenuEl = menu;
  }

  function openPicker() {
    fixtureState.pickerOpen = true;
    pickerTrigger.setAttribute('aria-expanded', 'true');
    if (pickerDialogEl) return;
    pickerDialogEl = document.createElement('div');
    pickerDialogEl.setAttribute('role', 'dialog');
    pickerDialogEl.setAttribute('aria-label', 'Emoji picker');
    pickerDialogEl.className = 'fx-picker-dialog';
    const heading = document.createElement('h2');
    heading.style.margin = '0';
    heading.style.fontSize = '13px';
    heading.textContent = 'Emoji';
    const grid = document.createElement('div');
    grid.className = 'fx-picker-grid';
    for (const emoji of ['😀', '😂', '❤️', '👍', '🎉', '🔥', '🚀', '✨']) {
      const btn = document.createElement('div');
      btn.setAttribute('role', 'button');
      btn.setAttribute('tabindex', '0');
      btn.className = 'fx-picker-emoji';
      btn.textContent = emoji;
      btn.addEventListener('click', () => {
        textbox.textContent = `${textbox.textContent}${emoji}`;
        closePicker(false);
        textbox.focus();
      });
      grid.append(btn);
    }
    pickerDialogEl.append(heading, grid);
    root.append(pickerDialogEl);
    grid.firstElementChild?.focus();
  }

  function closePicker(simulateFocusBounce = true) {
    if (!fixtureState.pickerOpen) return;
    fixtureState.pickerOpen = false;
    pickerTrigger.setAttribute('aria-expanded', 'false');
    pickerDialogEl?.remove();
    pickerDialogEl = null;
    if (simulateFocusBounce) {
      // Simulate Facebook's delayed focus bounce back to the trigger (tests #88 bounce guard!).
      setTimeout(() => {
        if (!fixtureState.pickerOpen) pickerTrigger.focus();
      }, 30);
    }
  }

  function openViewer(src) {
    fixtureState.viewerSrc = src;
    if (viewerLayerEl) viewerLayerEl.remove();
    const layer = document.createElement('div');
    layer.className = 'fx-viewer-layer';
    layer.setAttribute('role', 'dialog');

    const backdrop = document.createElement('img');
    backdrop.src = src;
    backdrop.className = 'fx-viewer-backdrop';
    backdrop.alt = '';

    const bar = document.createElement('div');
    bar.className = 'fx-viewer-bar';
    const dl = document.createElement('a');
    dl.href = src;
    dl.setAttribute('download', 'sample-photo.svg');
    dl.textContent = 'Download';
    const close = document.createElement('div');
    close.setAttribute('role', 'button');
    close.setAttribute('tabindex', '0');
    close.setAttribute('aria-label', 'Close viewer');
    close.textContent = '×';
    close.addEventListener('click', closeViewer);
    bar.append(dl, close);

    const photo = document.createElement('img');
    photo.src = src;
    photo.className = 'fx-viewer-photo';
    photo.alt = 'Shared photo';

    layer.append(backdrop, bar, photo);
    document.body.append(layer);
    viewerLayerEl = layer;
  }

  function closeViewer() {
    fixtureState.viewerSrc = null;
    viewerLayerEl?.remove();
    viewerLayerEl = null;
  }

  function openThreadMenu(threadId, x, y) {
    fixtureState.menuThreadId = threadId;
    fixtureState.menuPos = { x, y };
    if (!contextMenuEl) {
      contextMenuEl = document.createElement('div');
      contextMenuEl.setAttribute('role', 'menu');
      contextMenuEl.className = 'fx-context-menu';
      root.append(contextMenuEl);
    }
    contextMenuEl.style.left = `${Math.min(x, window.innerWidth - 220)}px`;
    contextMenuEl.style.top = `${Math.min(y, window.innerHeight - 160)}px`;
    contextMenuEl.replaceChildren();
    for (const label of ['Mark as unread', 'Mute notifications']) {
      const item = document.createElement('div');
      item.setAttribute('role', 'menuitem');
      item.setAttribute('tabindex', '0');
      item.textContent = label;
      item.addEventListener('click', closeThreadMenu);
      contextMenuEl.append(item);
    }
  }

  function closeThreadMenu() {
    fixtureState.menuThreadId = null;
    contextMenuEl?.remove();
    contextMenuEl = null;
  }

  function renderChatPane() {
    const thread = threadRows.find((t) => I64.to_string(t.threadKey) === fixtureState.activeThreadId) || threadRows[0];
    headerAvatar.src = thread.avatar;
    headerName.textContent = thread.threadName;
    detailsAvatar.src = thread.avatar;
    detailsName.textContent = thread.threadName;

    logEl.replaceChildren();
    const list = messagesByThread[I64.to_string(thread.threadKey)] || [];
    for (const msg of list) {
      const row = document.createElement('div');
      row.className = `fx-msg${msg.out ? ' out' : ''}`;
      row.setAttribute('data-message-id', msg.id);

      if (!msg.out) {
        const av = document.createElement('img');
        av.src = msg.avatar || thread.avatar;
        av.className = 'fx-msg-avatar';
        av.alt = msg.sender;
        row.append(av);
      }

      if (msg.image) {
        const img = document.createElement('img');
        img.src = msg.image;
        img.className = 'fx-inline-photo';
        img.alt = 'Photo';
        img.addEventListener('click', () => openViewer(msg.image));
        row.append(img);
      } else {
        const bubble = document.createElement('div');
        bubble.className = 'fx-bubble';
        const span = document.createElement('span');
        span.setAttribute('dir', 'auto');
        span.textContent = msg.text;
        bubble.append(span);
        row.append(bubble);
      }

      const actions = document.createElement('div');
      actions.className = 'fx-msg-actions';
      const replyBtn = document.createElement('div');
      replyBtn.setAttribute('role', 'button');
      replyBtn.setAttribute('tabindex', '0');
      replyBtn.className = 'fx-msg-action-btn';
      replyBtn.textContent = 'Reply';
      replyBtn.addEventListener('click', () => {
        fixtureState.reply = {
          sender: msg.sender,
          quote: msg.text || 'Photo',
        };
        renderReplyBar();
        textbox.focus();
      });
      actions.append(replyBtn);

      if (msg.out) {
        const delBtn = document.createElement('div');
        delBtn.setAttribute('role', 'button');
        delBtn.setAttribute('tabindex', '0');
        delBtn.className = 'fx-msg-action-btn';
        delBtn.setAttribute('data-fx-delete', msg.id);
        delBtn.textContent = 'Delete';
        delBtn.addEventListener('click', () => {
          const arr = messagesByThread[I64.to_string(thread.threadKey)];
          const idx = arr.findIndex((m) => m.id === msg.id);
          if (idx >= 0) {
            arr.splice(idx, 1);
            fixtureState.deletedCount += 1;
            renderChatPane();
          }
        });
        actions.append(delBtn);
      }

      row.append(actions);
      logEl.append(row);
    }
    logEl.scrollTop = logEl.scrollHeight;
  }

  function sendMessage() {
    const text = (textbox.textContent || '').trim();
    if (!text) return;
    const id = `m${fixtureState.nextMsgId++}`;
    const list = (messagesByThread[fixtureState.activeThreadId] ||= []);
    list.push({ id, sender: 'Me', out: true, text });
    fixtureState.lastSentMessage = { id, text };
    textbox.textContent = '';
    syncSendButtonIcon();
    if (fixtureState.reply) {
      fixtureState.reply = null;
      renderReplyBar();
    }
    renderChatPane();
  }

  function selectThread(threadId) {
    fixtureState.activeThreadId = String(threadId);
    const targetPath = `/messages/t/${threadId}/`;
    if (location.pathname !== targetPath) {
      history.pushState({}, '', targetPath);
    }
    renderChatPane();
    scheduleRender();
  }

  // Event wiring
  searchInput.addEventListener('focus', () => {
    fixtureState.searchOpen = true;
    renderSearchPortal();
  });
  searchInput.addEventListener('input', () => {
    fixtureState.searchQuery = searchInput.value;
    fixtureState.searchOpen = fixtureState.searchQuery.trim().length > 0;
    renderSearchPortal();
  });
  searchInput.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closeSearch();
    }
  });

  detailsSearchInput.addEventListener('input', () => {
    fixtureState.detailsSearchQuery = detailsSearchInput.value;
    renderDetailsSearch();
  });

  pickerTrigger.addEventListener('click', (event) => {
    event.stopPropagation();
    if (fixtureState.pickerOpen) closePicker(false);
    else openPicker();
  });

  textbox.addEventListener('input', syncSendButtonIcon);
  textbox.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      sendMessage();
    }
  });
  sendBtn.addEventListener('click', sendMessage);

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (contextMenuEl) {
      closeThreadMenu();
      return;
    }
    if (viewerLayerEl) {
      closeViewer();
      return;
    }
    if (fixtureState.pickerOpen) {
      closePicker(true);
    }
  });

  document.addEventListener('click', (event) => {
    if (contextMenuEl && !contextMenuEl.contains(event.target)) {
      closeThreadMenu();
    }
  });

  // Mount MWThreadList.react through require() so 03-facebook-modules.js + 17-pinned-chats.js hook it!
  const ThreadList = requireModule('MWThreadList.react').default;
  rootRenderer = () => {
    renderReactRoot(
      threadListHost,
      createElement(ThreadList, {
        lsEntryPoint: 'inboxThreadList',
        lsSubEntryPoint: 'main',
        messagingEntrypoint: 'inbox',
        filter: null,
        customThreadFilter: null,
        parentThreadKey: I64.zero,
        selectedThreadKey: I64.of_string(fixtureState.activeThreadId),
        onClose: () => {},
      }),
    );
  };

  // Match URL thread id if loaded at /messages/t/<id>
  const urlMatch = location.pathname.match(/\/messages\/(?:e2ee\/)?t\/(\d+)/);
  if (urlMatch && threadRows.some((t) => I64.to_string(t.threadKey) === urlMatch[1])) {
    fixtureState.activeThreadId = urlMatch[1];
  }

  window.addEventListener('popstate', () => {
    const match = location.pathname.match(/\/messages\/(?:e2ee\/)?t\/(\d+)/);
    if (match && threadRows.some((t) => I64.to_string(t.threadKey) === match[1])) {
      fixtureState.activeThreadId = match[1];
      renderChatPane();
      scheduleRender();
    }
  });

  renderChatPane();
  renderDetailsSearch();
  rootRenderer();

  // Public test helper surface
  window.__fixture = {
    state: fixtureState,
    threads: threadRows,
    selectThread,
    openPicker,
    closePicker,
    openViewer,
    closeViewer,
    startReply(sender = 'Alice Synced', quote = 'Original quote') {
      fixtureState.reply = { sender, quote };
      renderReplyBar();
      textbox.focus();
    },
    stopReply() {
      fixtureState.reply = null;
      renderReplyBar();
      textbox.focus();
    },
    startEdit(initialText = 'Original message') {
      fixtureState.editing = true;
      renderEditPanel(initialText);
    },
    stopEdit() {
      fixtureState.editing = false;
      renderEditPanel();
      textbox.focus();
    },
    startRecording() {
      fixtureState.recording = true;
      renderComposerTools();
    },
    stopRecording() {
      fixtureState.recording = false;
      renderComposerTools();
    },
    openReactions() {
      fixtureState.reactionsOpen = true;
      renderReactionsMenu();
    },
    closeReactions() {
      fixtureState.reactionsOpen = false;
      renderReactionsMenu();
    },
    syncSendButtonIcon,
    setServerPinned(threadId, pinned) {
      const row = threadRows.find((t) => I64.to_string(t.threadKey) === String(threadId));
      if (!row) return false;
      const cur = toBigInt(row.threadTags);
      row.threadTags = fromBigInt(pinned ? cur | 16384n : cur & ~16384n);
      notifyThreads();
      return true;
    },
    triggerNotification({ title = 'Alice Synced', body = 'Synthetic ping', tag = `fx-${Date.now()}`, silent = false } = {}) {
      fixtureState.notificationsFired += 1;
      new window.Notification(title, { body, tag, silent: Boolean(silent) });
      return { tag, notificationsFired: fixtureState.notificationsFired };
    },
    chatNews: {
      setFocused(focused) {
        document.hasFocus = () => Boolean(focused);
      },
      muteThread(threadId, muteExpireTimeMs) {
        const row = threadRows.find((t) => I64.to_string(t.threadKey) === String(threadId));
        if (!row) return false;
        row.muteExpireTimeMs = muteExpireTimeMs < 0 ? I64.neg_one : fromBigInt(BigInt(muteExpireTimeMs));
        notifyThreads(row, 'put');
        return true;
      },
      readThread(threadId, at = Date.now()) {
        const row = threadRows.find((t) => I64.to_string(t.threadKey) === String(threadId));
        if (!row) return false;
        row.lastReadWatermarkTimestampMs = fromBigInt(BigInt(at));
        row.isUnread = false;
        notifyThreads(row, 'put');
        return true;
      },
      pushMessage({
        threadId = '200001',
        senderId,
        messageId = `mid.fx.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`,
        text = 'Hello',
        at = Date.now(),
        encrypted = false,
        isAdminMessage = false,
        displayedContentTypes = 1,
        mentionTypes = null,
        attachments = [],
        updateThread = true,
        triggerMessenger = false,
      } = {}) {
        const row = threadRows.find((t) => I64.to_string(t.threadKey) === String(threadId));
        const sender = String(senderId ?? (row ? I64.to_string(row.snippetSenderContactId) : '300001'));
        const tsMs = encrypted ? Math.floor(at / 1000) * 1000 : at;
        const msg = {
          threadKey: I64.of_string(String(threadId)),
          timestampMs: fromBigInt(BigInt(tsMs)),
          primarySortKey: fromBigInt(BigInt(at)),
          messageId: String(messageId),
          senderId: I64.of_string(sender),
          text,
          displayedContentTypes: fromBigInt(BigInt(displayedContentTypes)),
          isAdminMessage: Boolean(isAdminMessage),
          mentionTypes,
        };
        for (const att of attachments) {
          lsAttachmentRows.push({
            threadKey: msg.threadKey,
            messageId: msg.messageId,
            attachmentFbid: att.attachmentFbid ?? String(lsAttachmentRows.length + 1),
            xmaDataclass: att.xmaDataclass,
          });
        }
        const existingIdx = lsMessageRows.findIndex((m) => m.messageId === msg.messageId);
        if (existingIdx < 0) lsMessageRows.push(msg);
        else lsMessageRows[existingIdx] = msg;
        notifyMessages(msg, existingIdx < 0 ? 'add' : 'put');
        if (triggerMessenger) {
          const desktop = requireModule('MWDesktopNotifications');
          void desktop.triggerLocalNotification(db, msg, {});
        }
        if (updateThread && row) {
          row.lastActivityTimestampMs = fromBigInt(BigInt(at));
          row.snippetSenderContactId = I64.of_string(sender);
          row.snippet = text;
          row.isUnread = sender !== accountId;
          notifyThreads(row, 'put');
        }
        return { messageId: msg.messageId, at };
      },
      pushReaction({
        threadId = '200004',
        senderId = '300004',
        snippet = 'vault:Reacted ❤ to your message',
        at = Date.now(),
        messageId = `mid.rx.${Date.now()}`,
      } = {}) {
        const row = threadRows.find((t) => I64.to_string(t.threadKey) === String(threadId));
        if (!row) return null;
        lsReactionRows.push({
          threadKey: I64.of_string(String(threadId)),
          messageId,
          actorId: I64.of_string(String(senderId)),
          reactionCreationTimestampMs: fromBigInt(BigInt(at)),
        });
        row.lastActivityTimestampMs = fromBigInt(BigInt(at));
        row.snippetSenderContactId = I64.of_string(String(senderId));
        row.snippet = snippet;
        row.isUnread = true;
        notifyThreads(row, 'put');
        return { threadId: String(threadId), key: `${threadId}:${Math.floor(at / 1000)}` };
      },
    },
    triggerErrorScreen(name = 'SyntheticLoadError') {
      fixtureState.errorScreenCalls += 1;
      const getErr = requireModule('getMWErrorDefinition').default;
      return getErr({ name });
    },
  };
})();
