import type { Runtime } from '../../runtime.ts';
import { createPinnedMenu } from './menu.ts';
import { createPinnedReactUi } from './react-ui.ts';
import {
  computeEffectivePins,
  createPinSession,
  emptyAccountPins,
  isServerPinnedThread,
  mergeVisibleOrder,
  normalizeAccountPins,
  type AccountPins,
  type EffectivePin,
  type PinnedChatsController,
  type PinnedChatsDeps,
  type PinnedMenuSpec,
  type ServerPinnedThread,
} from './session.ts';

export {
  computeEffectivePins,
  isServerPinnedThread,
  mergeVisibleOrder,
  normalizeAccountPins,
  type AccountPins,
  type EffectivePin,
  type PinnedChatsController,
  type PinnedChatsDeps,
  type PinnedMenuSpec,
  type ServerPinnedThread,
};

export function createPinnedChatsController(rt: Runtime, deps: PinnedChatsDeps): PinnedChatsController {
  const { win } = rt;

  if (!deps.enabled || win.opener) {
    return {
      active: false,
      splashReady: () => true,
      onCurrentUserReady: () => {},
      wrapFactory: (factory) => factory,
      applySettings: () => {},
    };
  }

  const ElementCtor = deps.ElementCtor ?? Element;
  const NodeCtor = deps.NodeCtor ?? Node;
  const KeyboardEventCtor = deps.KeyboardEventCtor ?? KeyboardEvent;
  const ObserverCtor = deps.MutationObserverCtor ?? MutationObserver;

  let refreshOpenMenuIfNeeded = (): void => {};
  let resetMenuUi = (): void => {};

  const session = createPinSession(rt, {
    onSnapshotChanged: () => refreshOpenMenuIfNeeded(),
    onAccountReset: () => resetMenuUi(),
    onSplashReadyChange: () => deps.onSplashReadyChange?.(),
  });

  const reactUi = createPinnedReactUi(rt, session);
  const menu = createPinnedMenu(rt, deps, session, {
    ElementCtor,
    NodeCtor,
    KeyboardEventCtor,
    ObserverCtor,
  });

  refreshOpenMenuIfNeeded = menu.refreshOpenMenuIfNeeded;
  resetMenuUi = menu.resetMenuUi;

  menu.installListenersAndStyles();

  if (win.__fmessDebug) {
    win.__fmessPinned = {
      state: () => {
        const current = session.getCurrentSession();
        return {
          account: current?.account ?? session.currentPinnedAccount(),
          serverPinned: current?.server ?? [],
          local: current?.local ?? emptyAccountPins(),
          effective: session.getSnapshot(),
        };
      },
      pin: session.pinThread,
      unpin: session.unpinThread,
      move: session.movePinnedThread,
    };
  }

  session.reconcileAccount();

  return {
    active: true,
    splashReady: session.splashReady,
    onCurrentUserReady: () => {
      session.reconcileAccount();
      session.notifySplashReady();
    },
    wrapFactory: reactUi.wrapFactory,
    applySettings: session.applySettings,
    pinnedStore: session.pinnedStore,
    computeEffectivePins,
    normalizeAccountPins,
    mergeVisibleOrder,
    pinThread: session.pinThread,
    unpinThread: session.unpinThread,
    movePinnedThread: session.movePinnedThread,
    isPinnedListView: session.isPinnedListView,
    isServerPinnedThread,
    createPinnedParts: reactUi.createPinnedParts,
    pinMenuSpecFor: menu.pinMenuSpecFor,
    noteThreadMenuOpen: menu.noteThreadMenuOpen,
    injectIntoNativeMenu: menu.injectIntoNativeMenu,
    clearInjectedMenuItems: menu.clearInjectedMenuItems,
    setServerPins: session.setServerPins,
    recompute: session.recomputePinnedSnapshot,
  };
}
