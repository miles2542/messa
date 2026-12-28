export interface FMessThemeConfig {
  css?: string;
  light?: boolean;
}

export interface FMessFontFace {
  family: string;
  src: string;
  weight: string;
  style?: string;
}

export interface FMessDndResume {
  resumeAtMs: number;
  restoreMuteUntil: number;
}

export interface FMessStockAccentConfig {
  baseHex?: string | null;
  tintIntensity?: 'subtle' | 'balanced' | 'vivid' | string | null;
  bubbleScope?: 'default-chats' | 'all-chats' | 'off' | string | null;
  applyToMessaMenus?: boolean | null;
  applyToSettings?: boolean | null;
  buttonsIconsHex?: string | null;
  linksHighlightsHex?: string | null;
  bubblesHex?: string | null;
}

export interface FMessSettings {
  lang?: string;
  motion?: 'on' | 'off' | null;
  sidebarCollapseMode?: 'rail' | 'peek' | null;
  sidebarCollapsed?: boolean;
  hideSidebarToggle?: boolean;
  shortcutHintDelayMs?: number | null;
  notifications?: boolean;
  blockTyping?: boolean;
  hideAvatars?: boolean;
  redactMode?: boolean;
  spellCheck?: boolean;
  showPinnedChats?: boolean;
  warmChats?: boolean;
  e2eeLinkPreviews?: boolean;
  paneWidths?: Record<string, number | null | undefined>;
  theme?: FMessThemeConfig | null;
  font?: string | null;
  fontFaces?: FMessFontFace[];
  shortcutBindings?: Record<string, string>;
  quickToggles?: string[] | null;
  dndResume?: FMessDndResume | null;
  composerFormatting?: boolean;
  composerAutoWrapSymbols?: string[];
  stockAccent?: FMessStockAccentConfig | null;
}

export interface FMessListenerLogEntry {
  type: string;
  target: string;
  passive: boolean | null;
  capture: boolean;
  at: number;
  stack: string;
}

export interface FMessSocketLogEntry {
  where: string;
  created: number;
  opened: number | null;
  closed: number | null;
  code: number | null;
  lastIn: number | null;
  ins: number;
  lastOut: number | null;
  outs: number;
}

export interface FMessDownloadReport {
  ok: boolean;
  name?: string | null;
  id?: unknown;
}

export interface FMessPerfStats {
  markAttempts: number;
  markWrites: number;
  markRemoves: number;
  coreMarkRuns: number;
  themeMarkRuns: number;
  geometryReads: number;
  surfaceSyncs: number;
  themeHookStyleReads: number;
  scrollbarHitTests: number;
  scrollbarIndicatorWrites: number;
}

export interface FMessPinnedApi {
  state: () => {
    account: string | null;
    serverPinned: Array<{ id: string; lastActivity: number }>;
    local: { pinned: string[]; hidden: string[]; order: string[] };
    effective: Array<{ id: string; source: 'synced' | 'local' }>;
  };
  pin: (threadId: string) => boolean;
  unpin: (threadId: string) => boolean;
  move: (threadId: string, delta: number) => boolean;
}

export interface TauriInternals {
  invoke: <T = unknown>(command: string, args?: Record<string, unknown>) => Promise<T>;
}

declare global {
  interface WebSocket {
    __fmessEntry?: FMessSocketLogEntry;
  }

  interface Window {
    __fmessInstalled?: boolean;
    __fmessDebug?: boolean;
    __fmessIsPopup?: boolean;
    __fmessSettings?: FMessSettings;
    __fmessDark?: boolean;
    __fmessCustomIcon?: boolean;
    __fmessSplashLogo?: string;
    __fmessListenerLog?: FMessListenerLogEntry[];
    __fmessPerfStats?: FMessPerfStats;
    __fmessErrors?: string[];
    __fmessSockets?: FMessSocketLogEntry[];
    __fmessSetDarkMode?: (mode: string) => void;
    __fmessReadMessengerPrefs?: () => Promise<unknown>;
    __fmessReportMessengerPrefs?: () => Promise<boolean>;
    __fmessSetMessengerPref?: (name: string, value: unknown) => Promise<boolean>;
    __fmessActionToast?: {
      show: (message: string, opts?: { icon?: 'sound-on' | 'sound-off' | 'mute' | 'unmute' | 'dnd' | 'check'; durationMs?: number }) => void;
      hide: () => void;
    };
    __fmessOpenMessengerPreferences?: (section?: string) => Promise<void>;
    __fmessShortcut?: (name: string, arg?: number) => unknown;
    __fmessNotificationClicked?: (id: number, thread?: string) => void;
    __fmessReply?: (id: number, thread: string, text: string) => Promise<boolean>;
    __fmessReturnDraft?: (previousBox: Element | null, stillHere?: () => boolean) => Promise<void>;
    __fmessLogOut?: () => boolean;
    __fmessDownloaded?: (report: FMessDownloadReport) => void;
    __fmessCheckAwake?: (now?: number) => Promise<void>;
    __fmessGatewaySockets?: () => Record<string, { open: boolean; worked: boolean; since: number }>;
    __fmessPinned?: FMessPinnedApi;
    __fmessApplySettings?: (next: Partial<FMessSettings>) => void;
    __messaSetUpdateAvailable?: (version: string | null) => void;
    __d?: (name: string, deps: unknown, factory: (...args: unknown[]) => unknown, ...rest: unknown[]) => unknown;
    __TAURI_INTERNALS__?: TauriInternals;
    __messaTest?: Record<string, unknown>;
    Notification: typeof Notification;
    ServiceWorkerRegistration?: typeof ServiceWorkerRegistration;
    WebSocket: typeof WebSocket;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    require?: (name: string) => any;
    requireLazy?: (modules: string[], callback: (...mods: unknown[]) => void) => void;
    navigation?: EventTarget;
    [key: `fmess:${string}`]: unknown;
  }
}
