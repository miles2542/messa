// Single source of truth for Messa's keyboard shortcuts: definitions, chord
// normalization, display formatting, conflict checks, and user overrides.

export type ShortcutSectionId = 'chats' | 'compose' | 'controls' | 'view';

export type ShortcutActionId =
  | 'search'
  | 'new-message'
  | 'focus-composer'
  | 'search-in-chat'
  | 'switch-recent'
  | 'jump-chat'
  | 'prev-chat'
  | 'next-chat'
  | 'prev-unread'
  | 'next-unread'
  | 'voice-clip'
  | 'attach-file'
  | 'sticker-picker'
  | 'gif-picker'
  | 'emoji-picker'
  | 'toggle-info'
  | 'mute-chat'
  | 'format-bold'
  | 'format-italic'
  | 'format-strikethrough'
  | 'format-code'
  | 'format-code-block'
  | 'format-excerpt'
  | 'account-menu'
  | 'toggle-redact'
  | 'toggle-sounds'
  | 'open-settings'
  | 'shortcut-modal'
  | 'open-chats'
  | 'toggle-sidebar'
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-reset'
  | 'nav-back'
  | 'nav-forward'
  | 'reload'
  | 'fullscreen';

export interface ShortcutSection {
  id: ShortcutSectionId;
  en: string;
  vi: string;
}

export interface ShortcutDef {
  id: ShortcutActionId;
  section: ShortcutSectionId;
  scope?: 'global' | 'composer';
  en: string;
  vi: string;
  defaultChord: string;
  /** Additional chords accepted while using the default binding. */
  altDefaultChords?: readonly string[];
  rebindable: boolean;
}

export const SHORTCUT_SECTIONS: readonly ShortcutSection[] = [
  { id: 'chats', en: 'Chats', vi: 'Trò chuyện' },
  { id: 'compose', en: 'Message tools', vi: 'Công cụ soạn tin' },
  { id: 'controls', en: 'Quick controls', vi: 'Điều khiển nhanh' },
  { id: 'view', en: 'View & media', vi: 'Hiển thị & phương tiện' },
];

export const SHORTCUT_DEFS: readonly ShortcutDef[] = [
  // Chats
  { id: 'search', section: 'chats', en: 'Search chats', vi: 'Tìm cuộc trò chuyện', defaultChord: 'Ctrl+KeyK', rebindable: true },
  { id: 'new-message', section: 'chats', en: 'New message', vi: 'Tin nhắn mới', defaultChord: 'Ctrl+KeyN', rebindable: true },
  { id: 'focus-composer', section: 'chats', en: 'Jump to message box', vi: 'Vào ô nhập tin', defaultChord: 'Ctrl+KeyL', rebindable: true },
  { id: 'search-in-chat', section: 'chats', en: 'Search in current chat', vi: 'Tìm trong đoạn chat', defaultChord: 'Ctrl+KeyF', rebindable: true },
  { id: 'switch-recent', section: 'chats', en: 'Switch recent chats', vi: 'Chuyển đoạn chat gần đây', defaultChord: 'Ctrl+Tab', rebindable: false },
  { id: 'jump-chat', section: 'chats', en: 'Jump to chat 1–9', vi: 'Mở nhanh đoạn chat 1–9', defaultChord: 'Ctrl+1-9', rebindable: false },
  { id: 'prev-chat', section: 'chats', en: 'Previous chat', vi: 'Đoạn chat trước', defaultChord: 'Alt+ArrowUp', rebindable: true },
  { id: 'next-chat', section: 'chats', en: 'Next chat', vi: 'Đoạn chat tiếp theo', defaultChord: 'Alt+ArrowDown', rebindable: true },
  { id: 'prev-unread', section: 'chats', en: 'Previous unread chat', vi: 'Tin chưa đọc trước', defaultChord: 'Alt+Shift+ArrowUp', rebindable: true },
  { id: 'next-unread', section: 'chats', en: 'Next unread chat', vi: 'Tin chưa đọc tiếp theo', defaultChord: 'Alt+Shift+ArrowDown', rebindable: true },

  // Message tools
  { id: 'voice-clip', section: 'compose', en: 'Send a voice clip', vi: 'Gửi tin nhắn thoại', defaultChord: 'Ctrl+Alt+KeyV', rebindable: true },
  { id: 'attach-file', section: 'compose', en: 'Attach a file', vi: 'Đính kèm tệp', defaultChord: 'Ctrl+Alt+KeyA', rebindable: true },
  { id: 'sticker-picker', section: 'compose', en: 'Choose a sticker', vi: 'Chọn nhãn dán', defaultChord: 'Ctrl+Alt+KeyS', rebindable: true },
  { id: 'gif-picker', section: 'compose', en: 'Choose a GIF', vi: 'Chọn GIF', defaultChord: 'Ctrl+Alt+KeyG', rebindable: true },
  { id: 'emoji-picker', section: 'compose', en: 'Choose an emoji', vi: 'Chọn biểu tượng cảm xúc', defaultChord: 'Ctrl+Alt+KeyE', rebindable: true },
  { id: 'toggle-info', section: 'compose', en: 'Chat details', vi: 'Thông tin đoạn chat', defaultChord: 'Ctrl+Alt+KeyB', rebindable: true },
  { id: 'mute-chat', section: 'compose', en: 'Mute current chat', vi: 'Tắt thông báo đoạn chat', defaultChord: 'Ctrl+Alt+KeyM', rebindable: true },
  { id: 'format-bold', section: 'compose', scope: 'composer', en: 'Bold', vi: 'In đậm', defaultChord: 'Ctrl+KeyB', rebindable: true },
  { id: 'format-italic', section: 'compose', scope: 'composer', en: 'Italic', vi: 'In nghiêng', defaultChord: 'Ctrl+KeyI', rebindable: true },
  { id: 'format-strikethrough', section: 'compose', scope: 'composer', en: 'Strikethrough', vi: 'Gạch ngang', defaultChord: 'Ctrl+Shift+KeyS', rebindable: true },
  { id: 'format-code', section: 'compose', scope: 'composer', en: 'Inline code', vi: 'Chữ dạng mã', defaultChord: 'Ctrl+Backquote', rebindable: true },
  { id: 'format-code-block', section: 'compose', scope: 'composer', en: 'Code block', vi: 'Khối mã', defaultChord: 'Ctrl+Shift+Backquote', rebindable: true },
  { id: 'format-excerpt', section: 'compose', scope: 'composer', en: 'Quote', vi: 'Trích dẫn', defaultChord: 'Ctrl+Shift+Period', rebindable: true },

  // Quick controls
  { id: 'account-menu', section: 'controls', en: 'Account menu', vi: 'Menu tài khoản', defaultChord: 'Ctrl+Shift+KeyA', rebindable: true },
  { id: 'toggle-redact', section: 'controls', en: 'Redact Mode', vi: 'Chế độ che nội dung', defaultChord: 'Ctrl+Shift+KeyX', rebindable: true },
  { id: 'toggle-sounds', section: 'controls', en: 'Notification sounds', vi: 'Âm thanh thông báo', defaultChord: 'Ctrl+Shift+KeyM', rebindable: true },
  { id: 'open-settings', section: 'controls', en: 'Messa settings', vi: 'Cài đặt Messa', defaultChord: 'Ctrl+Comma', rebindable: true },
  {
    id: 'shortcut-modal',
    section: 'controls',
    en: 'Keyboard shortcuts',
    vi: 'Phím tắt',
    defaultChord: 'Ctrl+Slash',
    altDefaultChords: ['Ctrl+Shift+Slash'],
    rebindable: true,
  },
  { id: 'open-chats', section: 'controls', en: 'Back to chat list', vi: 'Về danh sách chat', defaultChord: 'Ctrl+Shift+KeyH', rebindable: true },

  // View & media
  {
    id: 'toggle-sidebar',
    section: 'view',
    en: 'Toggle sidebar',
    vi: 'Thu gọn danh sách chat',
    defaultChord: 'Ctrl+Shift+KeyE',
    altDefaultChords: ['Ctrl+KeyB'],
    rebindable: true,
  },
  { id: 'zoom-in', section: 'view', en: 'Zoom in (page or photo)', vi: 'Phóng to (trang hoặc ảnh)', defaultChord: 'Ctrl+Equal', altDefaultChords: ['Ctrl+Shift+Equal'], rebindable: false },
  { id: 'zoom-out', section: 'view', en: 'Zoom out (page or photo)', vi: 'Thu nhỏ (trang hoặc ảnh)', defaultChord: 'Ctrl+Minus', rebindable: false },
  { id: 'zoom-reset', section: 'view', en: 'Actual size', vi: 'Kích thước mặc định', defaultChord: 'Ctrl+Digit0', rebindable: false },
  { id: 'nav-back', section: 'view', en: 'Back', vi: 'Quay lại', defaultChord: 'Ctrl+BracketLeft', rebindable: true },
  { id: 'nav-forward', section: 'view', en: 'Forward', vi: 'Tiến tới', defaultChord: 'Ctrl+BracketRight', rebindable: true },
  { id: 'reload', section: 'view', en: 'Reload', vi: 'Tải lại', defaultChord: 'Ctrl+KeyR', rebindable: false },
  { id: 'fullscreen', section: 'view', en: 'Full screen', vi: 'Toàn màn hình', defaultChord: 'F11', rebindable: false },
];

export const SHORTCUT_BY_ID: ReadonlyMap<ShortcutActionId, ShortcutDef> = new Map(
  SHORTCUT_DEFS.map((def) => [def.id, def]),
);

const MODIFIER_CODES = new Set([
  'ControlLeft',
  'ControlRight',
  'ShiftLeft',
  'ShiftRight',
  'AltLeft',
  'AltRight',
  'MetaLeft',
  'MetaRight',
]);

const CODE_ALIAS: Readonly<Record<string, string>> = {
  NumpadAdd: 'Equal',
  NumpadSubtract: 'Minus',
  Numpad0: 'Digit0',
};

const DISPLAY_TOKEN: Readonly<Record<string, string>> = {
  Ctrl: 'Ctrl',
  Alt: 'Alt',
  Shift: 'Shift',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backslash: '\\',
  BracketLeft: '[',
  BracketRight: ']',
  Equal: '+',
  Minus: '−',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  Space: 'Space',
  Enter: 'Enter',
  Tab: 'Tab',
  Escape: 'Esc',
  Backspace: 'Backspace',
  Delete: 'Del',
  Home: 'Home',
  End: 'End',
  PageUp: 'PgUp',
  PageDown: 'PgDn',
  '1-9': '1–9',
};

export interface ChordKeyEvent {
  code: string;
  key?: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

const KEY_TO_CODE: Record<string, string> = {
  '/': 'Slash',
  '?': 'Slash',
  ',': 'Comma',
  '.': 'Period',
  '>': 'Period',
  '`': 'Backquote',
  '~': 'Backquote',
  '=': 'Equal',
  '+': 'Equal',
  '-': 'Minus',
  '[': 'BracketLeft',
  ']': 'BracketRight',
};

/** Converts a KeyboardEvent into a canonical chord string, or null for bare modifiers / Meta. */
export function eventToChord(event: ChordKeyEvent): string | null {
  if (event.metaKey) return null;
  let rawCode = event.code;
  if (!rawCode && event.key) {
    if (event.key in KEY_TO_CODE) rawCode = KEY_TO_CODE[event.key]!;
    else if (/^[a-zA-Z]$/.test(event.key)) rawCode = `Key${event.key.toUpperCase()}`;
    else if (/^[0-9]$/.test(event.key)) rawCode = `Digit${event.key}`;
  }
  if (!rawCode || MODIFIER_CODES.has(rawCode)) return null;
  const code = CODE_ALIAS[rawCode] ?? rawCode;
  const parts: string[] = [];
  if (event.ctrlKey) parts.push('Ctrl');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  parts.push(code);
  return parts.join('+');
}

/** Chords reserved by Windows or standard text editing that must not be rebound. */
export const RESERVED_CHORDS: ReadonlySet<string> = new Set([
  'Ctrl+KeyC',
  'Ctrl+KeyV',
  'Ctrl+KeyX',
  'Ctrl+KeyA',
  'Ctrl+KeyZ',
  'Ctrl+KeyY',
  'Ctrl+Shift+KeyZ',
  'Ctrl+KeyW',
  'Alt+F4',
]);

export function isReservedChord(chord: string): boolean {
  return RESERVED_CHORDS.has(chord);
}

/** Checks whether a captured chord is safe to bind (requires Ctrl/Alt or F1-F12). */
export function isBindableChord(chord: string): boolean {
  if (!chord || RESERVED_CHORDS.has(chord)) return false;
  const parts = chord.split('+');
  const key = parts.at(-1) ?? '';
  if (!key || MODIFIER_CODES.has(key) || key === 'Escape' || key === 'Tab') return false;
  const hasCtrlOrAlt = parts.includes('Ctrl') || parts.includes('Alt');
  if (hasCtrlOrAlt) {
    // Reserve Ctrl+1..9 for quick chat jumps.
    if (parts.length === 2 && parts[0] === 'Ctrl' && /^Digit[1-9]$/.test(key)) return false;
    return true;
  }
  return parts.length === 1 && /^F([1-9]|1[0-2])$/.test(key);
}

/** Formats a canonical chord into display keycap tokens (e.g. `['Ctrl', 'Alt', 'V']`). */
export function formatChordKeys(chord: string): string[] {
  if (!chord) return [];
  return chord.split('+').map((part) => {
    if (part in DISPLAY_TOKEN) return DISPLAY_TOKEN[part]!;
    if (/^Key[A-Z]$/.test(part)) return part.slice(3);
    if (/^Digit[0-9]$/.test(part)) return part.slice(5);
    return part;
  });
}

/** Formats a canonical chord as a compact inline string (e.g. `Ctrl+Alt+V`). */
export function formatChordInline(chord: string): string {
  const keys = formatChordKeys(chord);
  return keys.length ? keys.join('+') : '';
}

export interface ResolveActionOptions {
  inComposer?: boolean;
  composerFormattingEnabled?: boolean;
}

export interface ShortcutBindingStore {
  getChord: (id: ShortcutActionId) => string;
  getOverrides: () => Record<string, string>;
  hasOverrides: () => boolean;
  isOverridden: (id: ShortcutActionId) => boolean;
  resolveAction: (event: ChordKeyEvent, options?: ResolveActionOptions) => ShortcutActionId | null;
  findConflict: (id: ShortcutActionId, chord: string) => ShortcutDef | null;
  setBinding: (id: ShortcutActionId, chord: string, options?: { swap?: boolean }) => Record<string, string>;
  resetOne: (id: ShortcutActionId) => Record<string, string>;
  resetAll: () => Record<string, string>;
  replaceOverrides: (next: Record<string, string> | null | undefined) => void;
  subscribe: (fn: () => void) => () => void;
}

export function createShortcutStore(
  initialOverrides?: Record<string, string> | null,
  onPersist?: (overrides: Record<string, string>) => void,
): ShortcutBindingStore {
  let overrides: Record<string, string> = {};
  const listeners = new Set<() => void>();

  const sanitize = (raw?: Record<string, string> | null): Record<string, string> => {
    const clean: Record<string, string> = {};
    if (!raw || typeof raw !== 'object') return clean;
    for (const [id, chord] of Object.entries(raw)) {
      const def = SHORTCUT_BY_ID.get(id as ShortcutActionId);
      if (!def || !def.rebindable || typeof chord !== 'string') continue;
      const trimmed = chord.trim();
      if (trimmed === def.defaultChord) continue;
      if (trimmed === '' || isBindableChord(trimmed)) clean[id] = trimmed;
    }
    return clean;
  };

  overrides = sanitize(initialOverrides);

  const notify = (): void => {
    for (const fn of listeners) {
      try {
        fn();
      } catch {}
    }
  };

  const getChord = (id: ShortcutActionId): string => {
    const def = SHORTCUT_BY_ID.get(id);
    if (!def) return '';
    if (def.rebindable && Object.prototype.hasOwnProperty.call(overrides, id)) {
      return overrides[id] ?? '';
    }
    return def.defaultChord;
  };

  const matchesDef = (def: ShortcutDef, chord: string): boolean => {
    const active = getChord(def.id);
    if (!active) return false;
    if (active === chord) return true;
    if (!Object.prototype.hasOwnProperty.call(overrides, def.id) && def.altDefaultChords?.includes(chord)) {
      return true;
    }
    return false;
  };

  const resolveAction = (
    event: ChordKeyEvent,
    options?: ResolveActionOptions,
  ): ShortcutActionId | null => {
    const chord = eventToChord(event);
    if (!chord) return null;
    const allowComposer = Boolean(options?.inComposer) && options?.composerFormattingEnabled !== false;
    if (allowComposer) {
      for (const def of SHORTCUT_DEFS) {
        if (def.scope !== 'composer') continue;
        if (matchesDef(def, chord)) return def.id;
      }
    }
    for (const def of SHORTCUT_DEFS) {
      if (def.scope === 'composer') continue;
      if (def.id === 'switch-recent' || def.id === 'jump-chat') continue;
      if (matchesDef(def, chord)) return def.id;
    }
    return null;
  };

  const findConflict = (id: ShortcutActionId, chord: string): ShortcutDef | null => {
    if (!chord) return null;
    const self = SHORTCUT_BY_ID.get(id);
    for (const def of SHORTCUT_DEFS) {
      if (def.id === id) continue;
      if (!matchesDef(def, chord)) continue;
      // Composer-scoped actions coexist with global altDefaultChords (e.g. toggle-sidebar's
      // Ctrl+KeyB fallback) while the global action stays on its default binding.
      if (
        self?.scope === 'composer' &&
        def.scope !== 'composer' &&
        !Object.prototype.hasOwnProperty.call(overrides, def.id) &&
        def.defaultChord !== chord &&
        def.altDefaultChords?.includes(chord)
      ) {
        continue;
      }
      return def;
    }
    return null;
  };

  const commit = (next: Record<string, string>): Record<string, string> => {
    overrides = sanitize(next);
    onPersist?.({ ...overrides });
    notify();
    return { ...overrides };
  };

  return {
    getChord,
    getOverrides: () => ({ ...overrides }),
    hasOverrides: () => Object.keys(overrides).length > 0,
    isOverridden: (id) => Object.prototype.hasOwnProperty.call(overrides, id),
    resolveAction,
    findConflict,
    setBinding(id, chord, options) {
      const def = SHORTCUT_BY_ID.get(id);
      if (!def || !def.rebindable) return { ...overrides };
      const next = { ...overrides };
      const previousChord = getChord(id);
      const conflict = chord ? findConflict(id, chord) : null;
      if (conflict && conflict.rebindable) {
        if (options?.swap && previousChord) {
          if (previousChord === conflict.defaultChord) delete next[conflict.id];
          else next[conflict.id] = previousChord;
        } else {
          next[conflict.id] = '';
        }
      }
      if (chord === def.defaultChord) delete next[id];
      else next[id] = chord;
      return commit(next);
    },
    resetOne(id) {
      const def = SHORTCUT_BY_ID.get(id);
      if (!def || !Object.prototype.hasOwnProperty.call(overrides, id)) return { ...overrides };
      const next = { ...overrides };
      const conflict = def.defaultChord ? findConflict(id, def.defaultChord) : null;
      if (conflict && conflict.rebindable) {
        next[conflict.id] = '';
      }
      delete next[id];
      return commit(next);
    },
    resetAll() {
      if (!Object.keys(overrides).length) return {};
      return commit({});
    },
    replaceOverrides(next) {
      const cleaned = sanitize(next);
      const prevKeys = Object.keys(overrides);
      const nextKeys = Object.keys(cleaned);
      if (
        prevKeys.length === nextKeys.length &&
        prevKeys.every((k) => overrides[k] === cleaned[k])
      ) {
        return;
      }
      overrides = cleaned;
      notify();
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
