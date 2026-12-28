// Messa page script: keeps the window on Messenger chats, integrates native
// desktop features, and applies user themes/settings at document start.
import { createActivityTracker } from './dom/activity.ts';
import { createMarker } from './dom/marks.ts';
import { chatLinks, isVisible } from './dom/queries.ts';
import { createSurfaceTracker } from './dom/surfaces.ts';
import { installAccount, type QuickSettingKey } from './facebook/account.ts';
import { installFacebookModules } from './facebook/modules.ts';
import { createSoundController, installMessengerPrefs } from './facebook/prefs.ts';
import {
  computeOverdueResumeMuteMs,
  normalizeQuickToggles,
  type DarkModePref,
  type DndResume,
  type QuickToggleId,
} from './facebook/quick-toggles.ts';
import { installAccent } from './features/accent.ts';
import { installActionToast } from './features/action-toast.ts';
import {
  installChatNews,
  type ComposeNotificationFn,
  type DescribeMessageFn,
} from './features/chat-news.ts';
import { hasBlockingOverlay, installComposerFocus } from './features/composer-focus.ts';
import {
  applyComposerFormat,
  findActiveFormattingTextbox,
  handleAutoWrapKeyDown,
  normalizeAutoWrapSymbols,
  type AutoWrapSymbol,
} from './features/composer-format.ts';
import { installContextMenu } from './features/contextmenu.ts';
import { installDownloads } from './features/downloads.ts';
import { installLinkPreviews } from './features/link-previews.ts';
import { createMruSwitcher } from './features/mru-switcher.ts';
import { installNotificationReply } from './features/notification-reply.ts';
import { installNotifications } from './features/notifications.ts';
import { installPanes } from './features/panes.ts';
import { installPasskeys } from './features/passkeys.ts';
import { createPinnedChatsController } from './features/pinned/index.ts';
import { installPrivacy } from './features/privacy.ts';
import { installReadAhead } from './features/read-ahead.ts';
import { installRecover } from './features/recover.ts';
import { installRoutes } from './features/routes.ts';
import { installScrollbars } from './features/scrollbars.ts';
import { installSelection } from './features/selection.ts';
import { installShortcutHints } from './features/shortcut-hints.ts';
import { createShortcutModal } from './features/shortcut-modal.ts';
import { createShortcutStore, formatChordInline } from './features/shortcut-registry.ts';
import { getSearchResultTargets, installShortcuts, isSearchCardVisible } from './features/shortcuts.ts';
import { installSidebar } from './features/sidebar.ts';
import { installSplash } from './features/splash.ts';
import { installTitlebar } from './features/titlebar.ts';
import { installUnreadBadge } from './features/unread-badge.ts';
import { createViewer } from './features/viewer.ts';
import { installLayout } from './features/layout.ts';
import type { FMessSettings } from './globals.ts';
import { createRuntime } from './runtime.ts';
import { installTheme } from './theme/apply.ts';
import { ATTR_LIST_PANE, ATTR_UI, ID_PINNED_FALLBACK_MENU } from './theme/contract.ts';
import { installThemeHooks } from './theme/hooks.ts';

function readInitialShowPinned(settings: FMessSettings): boolean {
  let show = Boolean(settings.showPinnedChats);
  try {
    const changed = sessionStorage.getItem('fmess.showPinnedChats');
    if (changed !== null) show = changed === '1';
  } catch {}
  return show;
}

function boot(): void {
  if (window.top !== window || window.__fmessInstalled) return;
  const loc = window.location;
  const isLocalAppPage =
    loc?.protocol === 'tauri:' || /(^|\.)tauri\.localhost$/.test(loc?.hostname || '');
  if (isLocalAppPage) return;
  window.__fmessInstalled = true;

  // Capture bound native timers immediately before any Facebook script runs.
  const rt = createRuntime();
  const activity = createActivityTracker(rt);

  // SharedWorker breaks in WebView2 across page reloads (Edge issue #4852),
  // leaving chats on an infinite spinner. Suppressing it forces Messenger's
  // worker (MAWSetupWorker) into its dedicated Worker fallback.
  if (/^Win/.test(rt.nav.platform)) {
    try {
      Object.defineProperty(rt.win, 'SharedWorker', {
        value: undefined,
        configurable: false,
        writable: false,
      });
    } catch {}
  }

  rt.installDebugInstrumentation();

  const settings: FMessSettings = rt.win.__fmessSettings ?? {};
  const applyMotionPref = (motion: FMessSettings['motion']): void => {
    rt.withRoot((root) => {
      if (motion === 'on' || motion === 'off') {
        root.setAttribute('data-fmess-motion', motion);
      } else {
        root.removeAttribute('data-fmess-motion');
      }
    });
  };
  applyMotionPref(settings.motion);
  const showPinnedChats = readInitialShowPinned(settings);
  rt.setLocale(settings.lang);

  // Late-bound cross-feature hooks wired synchronously below (zero circular imports).
  let pinnedSplashReady: () => boolean = () => true;
  let wrapPinnedFactory: (factory: (...args: unknown[]) => unknown) => (...args: unknown[]) => unknown = (f) => f;
  let onRecover: (reason: string) => void = () => {};
  let isMuted: () => boolean = () => false;
  let getSoundsOn: () => boolean | undefined = () => undefined;
  const pendingDesktop: Array<[ComposeNotificationFn, DescribeMessageFn | null]> = [];
  let onDesktopNotificationsModule: (compose: ComposeNotificationFn, describe: DescribeMessageFn | null) => void = (
    compose,
    describe,
  ) => {
    pendingDesktop.push([compose, describe]);
  };
  let letMessengerTell: (message: unknown) => Promise<boolean> = async () => true;
  let noteSender: (db: unknown, message: unknown) => Promise<void> = async () => {};
  let onChatNewsRouteChange: () => void = () => {};
  let clearOpenChatNotifications: () => void = () => {};
  let onListReady: () => void = () => {};
  let onRouteChange: () => void = () => {};
  let onMruRouteChange: (pathname: string) => void = () => {};
  let onSearchInputChange: (placeholder: string) => void = () => {};
  let syncAccountButton: (force?: boolean) => void = () => {};
  let syncAccountMenu: () => void = () => {};
  let syncSidebarUi: () => void = () => {};
  let onSidebarRouteChange: () => void = () => {};
  let onLinkPreviewsRouteChange: () => void = () => {};
  let onAccentRouteChange: () => void = () => {};
  let wrapExternalLinkUtil: (exports: Record<string, unknown>) => boolean = () => false;
  let wrapOembedIframeContainer: (exports: Record<string, unknown>) => boolean = () => false;
  let toggleAccountMenu: () => void = () => {};
  let getUnreadLinks: (links: HTMLAnchorElement[]) => Promise<HTMLAnchorElement[]> | HTMLAnchorElement[] = () => [];
  let viewerIsOpen: () => boolean = () => false;
  let viewerTick: () => void = () => {};
  let viewerToggle: (open: boolean) => void = () => {};

  const soundController = createSoundController({
    navigatorObj: rt.nav,
    setTimeoutFn: (fn, ms) => rt.setTimeout(fn, ms),
    isMuted: () => isMuted(),
    getSoundsOn: () => getSoundsOn(),
  });

  // 1. Splash screen
  const splash = installSplash(rt, { isPinnedReady: () => pinnedSplashReady() });

  // 2. Facebook module loader hook (synchronous __d interception)
  installFacebookModules(rt, {
    showPinnedChats,
    wrapSoundPlayer: (exports) => soundController.wrapSoundPlayer(exports),
    onRecover: (reason) => onRecover(reason),
    onDesktopNotificationsModule: (compose, describe) => onDesktopNotificationsModule(compose, describe),
    letMessengerTell: (message) => letMessengerTell(message),
    noteSender: (db, message) => noteSender(db, message),
    wrapPinnedThreadListFactory: (factory) => wrapPinnedFactory(factory),
    wrapExternalLinkUtil: (exports) => wrapExternalLinkUtil(exports),
    wrapOembedIframeContainer: (exports) => wrapOembedIframeContainer(exports),
  });

  // 3. Privacy (block typing, hide avatars, redact mode)
  const privacy = installPrivacy(rt, settings);

  // 4. Messenger preferences & Web Audio sound overrides
  const prefs = installMessengerPrefs(rt, {
    soundController,
    setMutedGetter: (fn) => {
      isMuted = fn;
    },
  });
  isMuted = prefs.isMuted;
  getSoundsOn = () => prefs.getPrefs()?.soundsOn;

  // 5. Route tracking & external link handling
  const routes = installRoutes(rt, {
    isViewerOpen: () => viewerIsOpen(),
    onViewerTick: () => viewerTick(),
    onViewerToggle: (open) => viewerToggle(open),
    onClearOpenChatNotifications: () => clearOpenChatNotifications(),
    onRouteChange: () => onRouteChange(),
  });

  // 6. Desktop layout CSS & native title bar chrome sync
  installLayout(rt);
  const titlebar = installTitlebar(rt);

  // 7. Panes, DOM markers, and unified surface tracking
  const panes = installPanes(rt, settings, {
    onChatsPage: routes.onChatsPage,
    onCompactChange: () => syncSidebarUi(),
  });
  const marker = createMarker({
    doc: rt.doc,
    win: rt.win,
    requestAnimationFrameFn: rt.requestAnimationFrame,
    onSearchInputChange: (placeholder) => onSearchInputChange(placeholder),
  });
  const surfaces = createSurfaceTracker(rt, {
    onChatsPage: routes.onChatsPage,
    onDialogMutation: () => routes.checkViewer(),
    onUpdate(snapshot, meta) {
      if (meta.changed || meta.forced) panes.attachEdges(snapshot);
      if (snapshot.list) onListReady();
      marker.markUi(snapshot.main, snapshot.list, snapshot.log, snapshot.details, {
        hasMenu: meta.hasMenu,
      });
      panes.syncCompact(snapshot);
      syncAccountButton(meta.listChanged || meta.forced);
      syncSidebarUi();
    },
  });
  onRouteChange = () => {
    activity.markSwitch();
    surfaces.invalidateRow();
    surfaces.scheduleSync();
    panes.syncCompact();
    onMruRouteChange(rt.loc.pathname);
    onSidebarRouteChange();
    onLinkPreviewsRouteChange();
    onAccentRouteChange();
    onChatNewsRouteChange();
  };

  // 8. Context menus, selection/spellcheck/double-click reply & E2EE link previews
  installContextMenu(rt, { onChatsPage: routes.onChatsPage });
  const selection = installSelection(rt, settings);
  const linkPreviews = installLinkPreviews(rt);
  wrapExternalLinkUtil = linkPreviews.wrapExternalLinkUtil;
  wrapOembedIframeContainer = linkPreviews.wrapOembedIframeContainer;
  onLinkPreviewsRouteChange = linkPreviews.onRouteChange;

  // 9. Overlay scrollbars
  const scrollbars = installScrollbars(rt);

  // 10. Photo/video viewer & zoom
  const viewer = createViewer(rt);
  viewerIsOpen = viewer.isViewerOpen;
  viewerTick = () => {
    viewer.placeViewerClose();
    viewer.dropStaleZoom();
  };
  viewerToggle = (open) => {
    viewer.setViewerOpen(open);
    if (!open) viewer.resetZoom();
    viewer.listenForViewerWheel(open);
  };
  // Sync once root exists in case the page opened directly on /messenger_media.
  rt.withRoot(routes.syncRoute);

  // 11. Shortcut store, modal, left sidebar collapse, composer auto-refocus, MRU switcher & keyboard shortcuts
  let composerFormattingEnabled = settings.composerFormatting !== false;
  let autoWrapSymbols: Set<AutoWrapSymbol> = normalizeAutoWrapSymbols(settings.composerAutoWrapSymbols);

  const shortcutStore = createShortcutStore(settings.shortcutBindings, (nextBindings) => {
    if (rt.win.__fmessSettings) rt.win.__fmessSettings.shortcutBindings = nextBindings;
    rt.invoke('set_shortcut_bindings', { bindings: nextBindings }).catch(() => {});
  });
  const shortcutModal = createShortcutModal(rt, shortcutStore, {
    isComposerFormattingEnabled: () => composerFormattingEnabled,
  });
  const sidebar = installSidebar(rt, settings, {
    onChatsPage: routes.onChatsPage,
    onScheduleSearchSync: marker.scheduleSearchSync,
    onBeforeCollapse: () => panes.cancelDrag('list'),
    getToggleShortcutLabel: () => formatChordInline(shortcutStore.getChord('toggle-sidebar')),
  });
  shortcutStore.subscribe(() => sidebar.syncUi());
  syncSidebarUi = sidebar.syncUi;
  onSidebarRouteChange = sidebar.onRouteChange;

  const composerFocus = installComposerFocus(rt, {
    onChatsPage: routes.onChatsPage,
    isViewerOpen: viewer.isViewerOpen,
    isModalOpen: shortcutModal.isOpen,
  });

  const mruSwitcher = createMruSwitcher(rt, {
    onChatsPage: routes.onChatsPage,
    isViewerOpen: () => viewer.isViewerOpen() || shortcutModal.isOpen(),
    getPrivacyState: () => privacy.state,
  });
  onMruRouteChange = mruSwitcher.recordRoute;
  mruSwitcher.recordRoute(rt.loc.pathname);

  const setQuickSetting = (key: QuickSettingKey, value: boolean): void => {
    if (key === 'redactMode') {
      privacy.setRedactMode(value);
      mruSwitcher.syncPrivacy();
    } else if (key === 'blockTyping') {
      privacy.setBlockTyping(value);
    } else if (key === 'hideAvatars') {
      privacy.setHideAvatars(value);
      mruSwitcher.syncPrivacy();
    }
    if (rt.win.__fmessSettings) rt.win.__fmessSettings[key] = value;
    syncAccountMenu();
    rt.invoke('set_privacy_toggle', { key, value }).catch(() => {});
  };

  const actionToast = installActionToast(rt, { isViewerOpen: viewer.isViewerOpen });
  if (rt.win.__fmessDebug) rt.win.__fmessActionToast = actionToast;

  const formatDndToast = (ms: number, paused = false): string => {
    if (ms === 0) {
      return paused
        ? rt.say('Do Not Disturb paused', 'Đã tạm dừng Không làm phiền')
        : rt.say('Do Not Disturb off', 'Đã tắt Không làm phiền');
    }
    if (ms < 0) return rt.say('Do Not Disturb on', 'Đã bật Không làm phiền');
    const minutes = Math.max(1, Math.round(ms / 60_000));
    if (minutes < 60) {
      return rt.say(
        `Do Not Disturb on for ${minutes} min`,
        `Đã bật Không làm phiền trong ${minutes} phút`,
      );
    }
    const hours = Math.floor(minutes / 60);
    const remMin = minutes % 60;
    if (remMin > 0) {
      return rt.say(
        `Do Not Disturb on for ${hours}h ${remMin}m`,
        `Đã bật Không làm phiền trong ${hours} giờ ${remMin} phút`,
      );
    }
    if (hours === 1) return rt.say('Do Not Disturb on for 1 hour', 'Đã bật Không làm phiền trong 1 giờ');
    return rt.say(
      `Do Not Disturb on for ${hours} hours`,
      `Đã bật Không làm phiền trong ${hours} giờ`,
    );
  };

  let hideShortcutBadges: () => void = () => {};

  const shortcuts = installShortcuts(rt, {
    store: shortcutStore,
    onChatsPage: routes.onChatsPage,
    isViewerOpen: viewer.isViewerOpen,
    isModalOpen: shortcutModal.isOpen,
    onMruTab: mruSwitcher.handleTabKeyDown,
    onToggleSidebar: sidebar.toggle,
    onBeforeSearch: () => {
      const switched = panes.showCompactList();
      const expanded = sidebar.expandForSearch();
      return switched || expanded;
    },
    onAfterSearchSelect: () => {
      panes.openCompactChat();
      sidebar.collapseSearchIfExpanded();
    },
    onCompactEscape: panes.handleCompactEscape,
    onHideShortcutBadges: () => hideShortcutBadges(),
    onFocusComposer: composerFocus.focusComposer,
    onViewerZoom: (dir) => {
      if (dir === 'in') viewer.zoomIn();
      else if (dir === 'out') viewer.zoomOut();
      else viewer.resetZoom(true);
    },
    onToggleAccountMenu: () => toggleAccountMenu(),
    onToggleRedact: () => setQuickSetting('redactMode', !Boolean(rt.win.__fmessSettings?.redactMode)),
    onToggleSounds: () => {
      const next = !(prefs.getPrefs()?.soundsOn ?? true);
      void rt.win.__fmessSetMessengerPref?.('soundsOn', next).then((ok) => {
        if (!ok) return;
        actionToast.show(
          next
            ? rt.say('Notification sounds on', 'Đã bật âm thanh thông báo')
            : rt.say('Notification sounds off', 'Đã tắt âm thanh thông báo'),
          { icon: next ? 'sound-on' : 'sound-off' },
        );
      });
    },
    onChatMuteResult: (muted) => {
      actionToast.show(
        muted
          ? rt.say('Chat muted', 'Đã tắt thông báo đoạn chat')
          : rt.say('Chat unmuted', 'Đã bật thông báo đoạn chat'),
        { icon: muted ? 'mute' : 'unmute' },
      );
    },
    onToggleShortcutModal: shortcutModal.toggle,
    isComposerFocused: () => Boolean(findActiveFormattingTextbox(rt.doc)),
    isComposerFormattingEnabled: () => composerFormattingEnabled,
    onFormatComposer: (kind) => applyComposerFormat(rt, kind),
    onComposerKeyDown: (event) => handleAutoWrapKeyDown(rt, event, autoWrapSymbols),
    getUnreadLinks: (links) => getUnreadLinks(links),
  });

  const hasShortcutHintsBlockingOverlay = (): boolean => {
    const doc = rt.doc;
    const searchCard = doc.querySelector<HTMLElement>(`[${ATTR_UI}="search-card"]`);
    const searchOpen = Boolean(searchCard && isVisible(searchCard));
    if (!searchOpen) return hasBlockingOverlay(doc);
    if (doc.querySelector('#fmess-account-menu[data-open="1"]')) return true;
    if (doc.querySelector('#fmess-mru-switcher[data-open="1"]')) return true;
    if (doc.querySelector('#fmess-shortcut-modal[data-open="1"]')) return true;
    if (doc.getElementById(ID_PINNED_FALLBACK_MENU)) return true;
    const overlays = doc.querySelectorAll(
      `[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [${ATTR_UI}="edit-composer"]`,
    );
    for (const el of overlays) {
      if (
        el.closest?.(
          '#fmess-account-menu[data-open="0"], #fmess-shortcut-modal[data-open="0"], #fmess-mru-switcher[data-open="0"]',
        )
      ) {
        continue;
      }
      if (el.getAttribute('role') === 'listbox' && searchCard?.contains(el)) continue;
      if (isVisible(el)) return true;
    }
    return false;
  };

  const shortcutHints = installShortcutHints(rt, shortcutStore, {
    onChatsPage: routes.onChatsPage,
    holdDelayMs: settings.shortcutHintDelayMs,
    isOverlayActive: () =>
      rt.doc.hidden ||
      viewer.isViewerOpen() ||
      shortcutModal.isOpen() ||
      mruSwitcher.isActive() ||
      hasShortcutHintsBlockingOverlay(),
    resolveJumpTargets: () => {
      if (isSearchCardVisible(rt.doc)) {
        const targets = getSearchResultTargets(rt.doc);
        if (!targets.length) return { targets: [], suppressed: true };
        const scroller = rt.doc.querySelector<HTMLElement>(`[${ATTR_UI}="search-scroller"]`);
        const card = rt.doc.querySelector<HTMLElement>(`[${ATTR_UI}="search-card"]`);
        const clipEl = scroller && isVisible(scroller) ? scroller : card;
        return { targets, clipRect: clipEl ? clipEl.getBoundingClientRect() : null };
      }
      return { targets: chatLinks(rt.doc) };
    },
  });
  hideShortcutBadges = shortcutHints.hideBadges;

  // 12. Notifications & single-source chat-news engine
  const notifications = installNotifications(rt, {
    settings,
    isMuted: prefs.isMuted,
    shouldRing: soundController.shouldRing,
    getLastSound: soundController.getLastSound,
  });
  const chatNews = installChatNews(rt, {
    isMuted: prefs.isMuted,
    onChatsPage: routes.onChatsPage,
    notifications,
  });
  for (const [compose, describe] of pendingDesktop.splice(0)) {
    chatNews.onDesktopNotificationsModule(compose, describe);
  }
  onDesktopNotificationsModule = chatNews.onDesktopNotificationsModule;
  letMessengerTell = chatNews.letMessengerTell;
  noteSender = chatNews.noteSender;
  onChatNewsRouteChange = chatNews.onRouteChange;
  getUnreadLinks = (links) => notifications.unreadChats(links);

  // 13. Taskbar unread badge
  installUnreadBadge(rt, {
    activity,
    onChatsPage: routes.onChatsPage,
    getLastScrollAt: scrollbars.getLastScrollAt,
    unreadChats: notifications.unreadChats,
  });

  // 14. Read-ahead preloading
  const readAhead = installReadAhead(rt, settings, {
    activity,
    onChatsPage: routes.onChatsPage,
  });
  onListReady = readAhead.onListReady;
  if (rt.doc.querySelector(`[${ATTR_LIST_PANE}]`)) readAhead.onListReady();

  // 15. Pinned chats (zero wrappers/reads/timers when disabled)
  const pinned = createPinnedChatsController(rt, {
    enabled: showPinnedChats,
    onChatsPage: routes.onChatsPage,
    onSplashReadyChange: () => splash.notifyReady(),
  });
  pinnedSplashReady = pinned.splashReady;
  wrapPinnedFactory = pinned.wrapFactory;
  rt.onCurrentUserReady(() => pinned.onCurrentUserReady());

  // 16. Account button & menu
  const account = installAccount(rt, {
    onChatsPage: routes.onChatsPage,
    setAccountName: privacy.setAccountName,
    onOpenShortcuts: shortcutModal.open,
    getShortcutLabel: (id) => formatChordInline(shortcutStore.getChord(id)),
    quickToggles: {
      getRedactMode: () => Boolean(rt.win.__fmessSettings?.redactMode),
      getBlockTyping: () => Boolean(rt.win.__fmessSettings?.blockTyping),
      getHideAvatars: () => Boolean(rt.win.__fmessSettings?.hideAvatars),
      getNotifications: () => rt.win.__fmessSettings?.notifications !== false,
      getSoundsOn: () => prefs.getPrefs()?.soundsOn,
      getMuteUntil: () => prefs.getPrefs()?.muteUntil,
      getDarkMode: () => prefs.getPrefs()?.darkMode,
      getDndResume: () => rt.win.__fmessSettings?.dndResume ?? null,
      getVisibleToggles: () => {
        const raw = rt.win.__fmessSettings?.quickToggles;
        return Array.isArray(raw) && raw.length > 0 ? normalizeQuickToggles(raw) : null;
      },
      setSetting: setQuickSetting,
      setSoundsOn(value) {
        void rt.win.__fmessSetMessengerPref?.('soundsOn', value);
      },
      setDarkMode(mode: DarkModePref) {
        void rt.win.__fmessSetMessengerPref?.('darkMode', mode);
      },
      setMuteFor(ms: number) {
        void rt.win.__fmessSetMessengerPref?.('muteFor', ms).then((ok) => {
          if (!ok) return;
          const paused = ms === 0 && Boolean(rt.win.__fmessSettings?.dndResume);
          actionToast.show(formatDndToast(ms, paused), { icon: 'dnd' });
        });
      },
      setDndResume(resume: DndResume | null) {
        if (rt.win.__fmessSettings) rt.win.__fmessSettings.dndResume = resume;
        rt.invoke('set_dnd_resume', { resume }).catch(() => {});
      },
      setVisibleToggles(ids: QuickToggleId[]) {
        if (rt.win.__fmessSettings) rt.win.__fmessSettings.quickToggles = [...ids];
        rt.invoke('set_quick_toggles', { toggles: ids }).catch(() => {});
      },
    },
  });
  syncAccountButton = account.syncButton;
  syncAccountMenu = account.syncMenu;
  toggleAccountMenu = account.toggleMenuFromKeyboard;
  prefs.subscribe(() => account.syncMenu());

  let overdueResumeChecked = false;
  const applyOverdueDndResume = (): void => {
    if (overdueResumeChecked || rt.win.opener) return;
    const resume = rt.win.__fmessSettings?.dndResume;
    if (!resume || resume.resumeAtMs > Date.now()) return;
    overdueResumeChecked = true;
    const muteMs = computeOverdueResumeMuteMs(resume, Date.now());
    if (rt.win.__fmessSettings) rt.win.__fmessSettings.dndResume = null;
    rt.invoke('set_dnd_resume', { resume: null }).catch(() => {});
    if (muteMs !== null) {
      void rt.win.__fmessSetMessengerPref?.('muteFor', muteMs).then((ok) => {
        if (!ok) return;
        actionToast.show(rt.say('Do Not Disturb resumed', 'Đã bật lại Không làm phiền'), { icon: 'dnd' });
      });
    }
  };
  rt.onCurrentUserReady(() => {
    account.syncButton(true);
    applyOverdueDndResume();
  });
  if (!rt.win.opener) {
    rt.win.addEventListener('load', () => rt.setTimeout(applyOverdueDndResume, 2500));
  }

  // 17. Theme hooks (buttons, search box, quick reactions)
  const themeHooks = installThemeHooks(rt, {
    onSearch: shortcuts.search,
    getCurrentAccount: account.currentAccount,
    openAccountMenuAt: account.openMenuAt,
    onScheduleSearchSync: marker.scheduleSearchSync,
    onToggleSidebar: sidebar.toggle,
  });
  onSearchInputChange = (placeholder) => themeHooks.syncSearchBox(placeholder);

  // 18. Notification clicks & inline reply
  const reply = installNotificationReply(rt, {
    shown: notifications.shown,
    createNotification: notifications.createNotification,
    openThread: notifications.openThread,
  });
  clearOpenChatNotifications = reply.clearOpenChatNotifications;

  // 19. Downloads, passkeys, and auto-recovery
  installDownloads(rt);
  installPasskeys(rt);
  const recoverHandle = installRecover(rt);
  onRecover = recoverHandle.recover;

  // 20. Theme & font stylesheet application + stock accent + settings coordinator
  let onAccentThemeChange: (active: boolean) => void = () => {};
  const themeApply = installTheme(rt, settings, {
    onThemeApplied(active) {
      marker.setThemeActive(active);
      themeHooks.setActive(active);
      onAccentThemeChange(active);
      if (active) surfaces.sync(true);
      titlebar.sync();
    },
    onScheduleSearchSync: marker.scheduleSearchSync,
  });
  const accent = installAccent(rt, settings, { hasTheme: Boolean(themeApply.getTheme()?.css) });
  onAccentThemeChange = accent.setHasTheme;
  onAccentRouteChange = accent.scanChatHosts;

  rt.win.__fmessApplySettings = (next: Partial<FMessSettings>) => {
    if (!next || typeof next !== 'object') return;
    if ('showPinnedChats' in next) {
      try {
        if (typeof next.showPinnedChats === 'boolean') {
          sessionStorage.setItem('fmess.showPinnedChats', next.showPinnedChats ? '1' : '0');
        }
      } catch {}
    }
    if ('blockTyping' in next) privacy.setBlockTyping(Boolean(next.blockTyping));
    if ('notifications' in next) notifications.setNotificationsEnabled(next.notifications !== false);
    if ('lang' in next) {
      rt.setLocale(next.lang);
      sidebar.syncUi();
      if (shortcutModal.isOpen()) shortcutModal.render();
    }
    if ('motion' in next) applyMotionPref(next.motion);
    if ('sidebarCollapseMode' in next) sidebar.setMode(next.sidebarCollapseMode);
    if ('hideSidebarToggle' in next) sidebar.setHideToggle(Boolean(next.hideSidebarToggle));
    if ('shortcutHintDelayMs' in next) shortcutHints.setHoldDelayMs(next.shortcutHintDelayMs);
    if ('sidebarCollapsed' in next && typeof next.sidebarCollapsed === 'boolean') {
      sidebar.syncCollapsedFromSettings(next.sidebarCollapsed);
    }
    if ('shortcutBindings' in next) shortcutStore.replaceOverrides(next.shortcutBindings);
    if ('composerFormatting' in next) {
      composerFormattingEnabled = next.composerFormatting !== false;
      if (shortcutModal.isOpen()) shortcutModal.render();
    }
    if ('composerAutoWrapSymbols' in next) {
      autoWrapSymbols = normalizeAutoWrapSymbols(next.composerAutoWrapSymbols);
    }
    if ('hideAvatars' in next) {
      privacy.setHideAvatars(Boolean(next.hideAvatars));
      mruSwitcher.syncPrivacy();
    }
    if ('redactMode' in next) {
      privacy.setRedactMode(Boolean(next.redactMode));
      mruSwitcher.syncPrivacy();
    }
    if ('spellCheck' in next) selection.setSpellCheck(next.spellCheck !== false);
    if ('paneWidths' in next) panes.setWidths(next.paneWidths);
    if ('theme' in next) {
      const currentTheme = themeApply.getTheme();
      if (next.theme?.css !== currentTheme?.css || Boolean(next.theme?.light) !== Boolean(currentTheme?.light)) {
        themeApply.applyTheme(next.theme);
      }
    }
    if ('stockAccent' in next) {
      accent.apply(next.stockAccent);
    }
    if ('font' in next || 'fontFaces' in next) {
      const mergedFont = 'font' in next ? next.font : rt.win.__fmessSettings?.font;
      const mergedFaces = 'fontFaces' in next ? next.fontFaces : rt.win.__fmessSettings?.fontFaces;
      themeApply.applyFont(mergedFont, mergedFaces);
    }
    if (rt.win.__fmessSettings) {
      Object.assign(rt.win.__fmessSettings, next);
    }
    if (
      'redactMode' in next ||
      'blockTyping' in next ||
      'hideAvatars' in next ||
      'notifications' in next ||
      'quickToggles' in next ||
      'dndResume' in next ||
      'lang' in next
    ) {
      account.syncMenu();
    }
    if ('showPinnedChats' in next) {
      try {
        pinned.applySettings();
      } catch {}
    }
  };
}

boot();
