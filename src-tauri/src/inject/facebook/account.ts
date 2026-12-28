import { int64Key, type Runtime } from '../runtime.ts';
import { ATTR_LIST_PANE, ATTR_UI, CSS_AVATAR, ID_ACCOUNT } from '../theme/contract.ts';
import {
  ALL_QUICK_TOGGLES,
  computeDurationMs,
  computeRestoreMuteUntil,
  DEFAULT_QUICK_TOGGLES,
  defaultUntilClock,
  DND_PRESETS,
  formatClockLabel,
  formatRemainingShort,
  getDndState,
  normalizeDarkModePref,
  normalizeQuickToggles,
  resolveUntilTime,
  sameQuickToggleList,
  type DarkModePref,
  type DndResume,
  type QuickToggleId,
} from './quick-toggles.ts';

export interface AccountInfo {
  name: string;
  initial: string;
  picture: string;
}

export type QuickSettingKey = 'redactMode' | 'blockTyping' | 'hideAvatars' | 'notifications';

export interface QuickToggleBridge {
  getRedactMode: () => boolean;
  getBlockTyping: () => boolean;
  getHideAvatars: () => boolean;
  getNotifications: () => boolean;
  getSoundsOn: () => boolean | undefined;
  getMuteUntil: () => number | undefined;
  getDarkMode: () => string | undefined;
  getDndResume: () => DndResume | null | undefined;
  getVisibleToggles: () => QuickToggleId[] | null | undefined;
  setSetting: (key: QuickSettingKey, value: boolean) => void;
  setSoundsOn: (value: boolean) => void;
  setDarkMode: (mode: DarkModePref) => void;
  setMuteFor: (ms: number) => void;
  setDndResume: (resume: DndResume | null) => void;
  setVisibleToggles: (ids: QuickToggleId[]) => void;
}

export interface AccountDeps {
  onChatsPage: () => boolean;
  setAccountName: (name: string) => void;
  quickToggles?: QuickToggleBridge;
  onOpenShortcuts?: () => void;
  getShortcutLabel?: (id: 'open-settings' | 'shortcut-modal') => string;
}

export interface AccountHandle {
  currentAccount: () => AccountInfo | null;
  syncButton: (force?: boolean) => void;
  syncMenu: () => void;
  openMenuAt: (x: number, y: number, anchor?: HTMLElement | null) => void;
  toggleMenuFromKeyboard: () => void;
  closeMenu: () => void;
}

type MenuView = 'main' | 'customize' | 'dnd-timer';
type TimerTab = 'duration' | 'until';

const LEGACY_QUICK_TOGGLES_STORAGE_KEY = 'messa.quickToggles';
const ID_ACCOUNT_MENU = 'fmess-account-menu';
const ATTR_MESSA_ENTRY = 'data-fmess-messa-entry';
const MENU_WIDTH = 296;

// Real 3-layer crystal Messa app icon (1.24x optical scale, matching branding/icon.py).
// Unique gradient ID prefix prevents SVG <defs> collisions when both popovers exist in DOM.
function makeMessaMarkSvg(prefix: string, size = 18): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 1024 1024" aria-hidden="true" style="flex:none;display:block">` +
    `<defs>` +
    `<linearGradient id="${prefix}_b" x1="4%" y1="0%" x2="96%" y2="100%"><stop offset="0%" stop-color="#38BDF8"/><stop offset="46%" stop-color="#4F46E5"/><stop offset="100%" stop-color="#4C1D95"/></linearGradient>` +
    `<linearGradient id="${prefix}_m" x1="0%" y1="100%" x2="100%" y2="0%"><stop offset="0%" stop-color="#3730A3"/><stop offset="48%" stop-color="#6366F1"/><stop offset="100%" stop-color="#22D3EE"/></linearGradient>` +
    `<linearGradient id="${prefix}_f" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.97"/><stop offset="34%" stop-color="#ECFEFF" stop-opacity="0.91"/><stop offset="70%" stop-color="#E0E7FF" stop-opacity="0.88"/><stop offset="100%" stop-color="#C4B5FD" stop-opacity="0.91"/></linearGradient>` +
    `<linearGradient id="${prefix}_c" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#67E8F9" stop-opacity="0.95"/><stop offset="38%" stop-color="#38BDF8" stop-opacity="0.88"/><stop offset="72%" stop-color="#818CF8" stop-opacity="0.88"/><stop offset="100%" stop-color="#A855F7" stop-opacity="0.90"/></linearGradient>` +
    `<linearGradient id="${prefix}_s" x1="0%" y1="0%" x2="100%" y2="0%"><stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.14"/><stop offset="44%" stop-color="#FFFFFF" stop-opacity="0.96"/><stop offset="76%" stop-color="#E0F2FE" stop-opacity="0.54"/><stop offset="100%" stop-color="#F5D0FE" stop-opacity="0.30"/></linearGradient>` +
    `<clipPath id="${prefix}_fc"><path d="M174 612 C148 524 206 434 322 398 C442 360 546 396 632 320 C698 262 742 208 796 234 C858 264 892 372 854 486 C818 594 716 670 584 666 C458 662 376 648 268 712 C218 742 188 698 174 612 Z"/></clipPath>` +
    `</defs>` +
    `<g transform="translate(-121.6,-134.0) scale(1.24)">` +
    `<path d="M174 612 C122 480 168 318 292 238 C418 156 598 172 710 278 C758 326 788 384 800 442 C728 374 608 354 502 404 C396 454 322 560 256 666 C226 714 190 658 174 612 Z" fill="url(#${prefix}_b)"/>` +
    `<path d="M710 278 C836 398 872 586 774 716 C680 842 496 876 352 814 L228 858 C206 866 186 846 196 824 L236 694 C346 676 482 640 578 560 C658 494 686 394 710 278 Z" fill="url(#${prefix}_m)"/>` +
    `<path d="M174 612 C148 524 206 434 322 398 C442 360 546 396 632 320 C698 262 742 208 796 234 C858 264 892 372 854 486 C818 594 716 670 584 666 C458 662 376 648 268 712 C218 742 188 698 174 612 Z" fill="url(#${prefix}_f)"/>` +
    `<g clip-path="url(#${prefix}_fc)">` +
    `<path d="M144 628 C174 476 318 366 504 366 C644 366 762 316 854 220 L904 464 C744 572 584 602 430 652 C320 688 232 744 170 750 Z" fill="url(#${prefix}_c)"/>` +
    `<path d="M230 526 C312 442 424 434 532 406 C634 380 720 314 786 280" fill="none" stroke="url(#${prefix}_s)" stroke-width="24" stroke-linecap="round"/>` +
    `</g></g></svg>`
  );
}

const TOGGLE_ICONS: Record<QuickToggleId, string> = {
  redactMode:
    '<svg class="mm-ico" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M3 3l18 18"/><path d="M10.6 10.6a2 2 0 0 0 2.8 2.8"/><path d="M9.9 5.1A10.4 10.4 0 0 1 12 5c6 0 9.5 7 9.5 7a16.8 16.8 0 0 1-3.2 4.3"/><path d="M6.6 6.6C4 8.4 2.5 12 2.5 12S6 19 12 19a9.6 9.6 0 0 0 4.4-1"/></svg>',
  soundsOn:
    '<svg class="mm-ico" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/></svg>',
  dnd:
    '<svg class="mm-ico" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/></svg>',
  darkMode:
    '<svg class="mm-ico" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 0 0 16Z" fill="currentColor" stroke="none"/></svg>',
  blockTyping:
    '<svg class="mm-ico" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<rect x="3" y="6" width="18" height="12" rx="6"/><circle cx="8.5" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="15.5" cy="12" r="1" fill="currentColor" stroke="none"/></svg>',
  hideAvatars:
    '<svg class="mm-ico" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="12" cy="8" r="4"/><path d="M5 20a7 7 0 0 1 14 0"/><path d="M3 3l18 18"/></svg>',
  notifications:
    '<svg class="mm-ico" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>',
};

const TIMER_ICON_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 1.5"/><path d="M9 2h6"/></svg>';

const BACK_ICON_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M15 18l-6-6 6-6"/></svg>';

const LOGOUT_ICON_SVG =
  '<svg class="mm-ico" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>' +
  '</svg>';

const CHECK_ICON_SVG =
  '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M2 6.5 4.8 9 10 3"/></svg>';

function readLegacyVisibleToggleIds(): QuickToggleId[] | null {
  try {
    const raw = localStorage.getItem(LEGACY_QUICK_TOGGLES_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const valid = normalizeQuickToggles(parsed);
    return valid.length ? valid : null;
  } catch {
    return null;
  }
}

function isDarkMode(doc: Document, win: Window): boolean {
  if (doc.documentElement.hasAttribute('data-fmess-dark')) return true;
  if (doc.documentElement.classList.contains('__fb-dark-mode')) return true;
  if (doc.documentElement.classList.contains('__fb-light-mode')) return false;
  if (doc.body?.classList.contains('__fb-dark-mode')) return true;
  if (typeof win.__fmessDark === 'boolean') return win.__fmessDark;
  return Boolean(win.matchMedia?.('(prefers-color-scheme: dark)').matches);
}

/**
 * Installs the top-left account avatar button, the in-DOM quick-toggle account
 * popover (including Dark Mode pill and bidirectional Do Not Disturb timer),
 * and the language-agnostic `Messa settings` entry in Messenger's top-left
 * three-dot menu.
 */
export function installAccount(rt: Runtime, deps: AccountDeps): AccountHandle {
  const { win, doc } = rt;

  const accountStyle = doc.createElement('style');
  accountStyle.textContent = `
    #${ID_ACCOUNT} {
      position: relative;
      flex: none;
      width: 32px;
      height: 32px;
      /* As tall as the header row, which is shorter than "Chats" itself. */
      margin: -8px 12px -8px 0;
      border-radius: 50%;
      background: var(--secondary-button-background, #e4e6eb) center / cover no-repeat;
      color: var(--primary-text, #050505);
      font: 600 15px/32px system-ui, -apple-system, sans-serif;
      text-align: center;
      cursor: pointer;
    }
    #${ID_ACCOUNT}[data-update-available="1"]::after {
      content: '';
      position: absolute;
      top: -1px;
      right: -1px;
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: linear-gradient(135deg, #38bdf8, #4f46e5);
      box-shadow: 0 0 0 2px var(--surface-background, var(--web-wash, #ffffff));
      pointer-events: none;
    }
    #${ID_ACCOUNT}:hover { filter: brightness(0.9); }
    #${ID_ACCOUNT}:focus-visible { outline: 2px solid #4f46e5; outline-offset: 2px; }

    #${ID_ACCOUNT_MENU} {
      --mm-bg: #ffffff;
      --mm-surface-2: rgba(5, 5, 5, 0.045);
      --mm-surface-3: rgba(5, 5, 5, 0.075);
      --mm-text: #050505;
      --mm-muted: #65676b;
      --mm-sep: rgba(5, 5, 5, 0.08);
      --mm-hover: rgba(5, 5, 5, 0.05);
      --mm-accent: #4f46e5;
      --mm-accent-text: #4f46e5;
      --mm-accent-soft: rgba(79, 70, 229, 0.12);
      --mm-switch-thumb-on: #ffffff;
      --mm-off: #cfd4e0;
      --mm-pill-active: #ffffff;
      --mm-shadow: 0 12px 32px rgba(0, 0, 0, 0.16), 0 2px 6px rgba(0, 0, 0, 0.08);
      --mm-ease: cubic-bezier(0.23, 1, 0.32, 1);
      position: fixed;
      z-index: 2147483000;
      width: ${MENU_WIDTH}px;
      max-height: calc(100vh - 20px);
      overflow-y: auto;
      overflow-x: hidden;
      box-sizing: border-box;
      padding: 6px;
      border-radius: 12px;
      background: var(--mm-bg);
      color: var(--mm-text);
      color-scheme: light;
      border: 1px solid var(--mm-sep);
      box-shadow: var(--mm-shadow);
      font: 13.5px/1.35 "Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, sans-serif;
      -webkit-user-select: none;
      user-select: none;
      opacity: 0;
      transform: translateY(-4px) scale(0.95);
      transform-origin: top left;
      transition: opacity 125ms var(--mm-ease), transform 125ms var(--mm-ease);
      pointer-events: none;
    }
    #${ID_ACCOUNT_MENU}[data-dark="1"] {
      --mm-bg: #242526;
      --mm-surface-2: rgba(255, 255, 255, 0.06);
      --mm-surface-3: rgba(255, 255, 255, 0.1);
      --mm-text: #e4e6eb;
      --mm-muted: #b0b3b8;
      --mm-sep: rgba(255, 255, 255, 0.1);
      --mm-hover: rgba(255, 255, 255, 0.08);
      --mm-accent: #6366f1;
      --mm-accent-text: #818cf8;
      --mm-accent-soft: rgba(99, 102, 241, 0.22);
      --mm-switch-thumb-on: #ffffff;
      --mm-off: #4e4f50;
      --mm-pill-active: #3a3b3c;
      --mm-shadow: 0 14px 36px rgba(0, 0, 0, 0.5), 0 2px 8px rgba(0, 0, 0, 0.3);
      color-scheme: dark;
    }
    #${ID_ACCOUNT_MENU}:focus { outline: none; }
    #${ID_ACCOUNT_MENU}[data-open="1"] {
      opacity: 1;
      transform: translateY(0) scale(1);
      transition: opacity 170ms var(--mm-ease), transform 170ms var(--mm-ease);
      pointer-events: auto;
    }
    @keyframes mm-view-enter {
      from { opacity: 0; transform: translateX(8px); }
      to { opacity: 1; transform: translateX(0); }
    }
    .mm-subview {
      animation: mm-view-enter 140ms var(--mm-ease);
    }
    .mm-zone-head {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 7px 10px;
      font-size: 13.5px;
      font-weight: 600;
      color: var(--mm-text);
    }
    .mm-zone-avatar {
      width: 24px;
      height: 24px;
      border-radius: 50%;
      flex: none;
      background: linear-gradient(135deg, #38bdf8, #4f46e5) center / cover no-repeat;
      color: #ffffff;
      font-size: 11px;
      font-weight: 700;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
    }
    .mm-zone-head-name {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .mm-sep {
      height: 1px;
      margin: 5px 8px;
      background: var(--mm-sep);
    }
    .mm-micro-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 4px 10px 3px;
    }
    .mm-micro {
      font-size: 10.5px;
      font-weight: 700;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: var(--mm-muted);
    }
    .mm-cust-btn {
      padding: 2px 4px;
      border: none;
      border-radius: 4px;
      background: transparent;
      color: var(--mm-accent-text, var(--mm-accent));
      font: inherit;
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
    }
    .mm-cust-btn:hover {
      text-decoration: underline;
    }
    .mm-cust-btn:focus-visible {
      outline: 2px solid var(--mm-accent);
      outline-offset: 1px;
    }
    .mm-ico {
      width: 18px;
      height: 18px;
      flex: none;
      display: block;
      opacity: 0.86;
    }
    .mm-item {
      display: flex;
      align-items: center;
      gap: 11px;
      width: 100%;
      box-sizing: border-box;
      min-height: 35px;
      padding: 6px 10px;
      border: none;
      border-radius: 8px;
      background: transparent;
      color: var(--mm-text);
      font: inherit;
      font-size: 13px;
      font-weight: 500;
      text-align: left;
      cursor: pointer;
      transition: background-color 110ms ease-out, transform 120ms var(--mm-ease);
    }
    .mm-item:hover, .mm-item:focus-visible {
      background: var(--mm-hover);
      outline: none;
    }
    .mm-item:active { transform: scale(0.985); }
    .mm-item-body {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
    }
    .mm-item-sub {
      font-size: 11px;
      font-weight: 450;
      color: var(--mm-muted);
      line-height: 1.25;
      margin-top: 1px;
      font-variant-numeric: tabular-nums;
    }
    .mm-item-sub-accent {
      color: var(--mm-accent-text, var(--mm-accent));
      font-weight: 550;
    }
    .mm-item-sub-update {
      color: var(--mm-accent-text, var(--mm-accent));
      font-weight: 600;
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }
    .mm-update-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      flex: none;
      background: linear-gradient(135deg, #38bdf8, #4f46e5);
    }
    .mm-kbd {
      font-size: 11.5px;
      font-weight: 500;
      color: var(--mm-muted);
      opacity: 0.78;
      flex: none;
      font-variant-numeric: tabular-nums;
    }
    .mm-switch {
      position: relative;
      width: 32px;
      height: 18px;
      border-radius: 99px;
      background: var(--mm-off);
      flex: none;
      transition: background-color 160ms var(--mm-ease);
    }
    .mm-switch::after {
      content: "";
      position: absolute;
      top: 2.5px;
      left: 2.5px;
      width: 13px;
      height: 13px;
      border-radius: 50%;
      background: #ffffff;
      box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
      transition: transform 170ms var(--mm-ease);
    }
    .mm-item[aria-checked="true"] .mm-switch,
    .mm-dnd-row[data-checked="true"] .mm-switch { background: var(--mm-accent); }
    .mm-item[aria-checked="true"] .mm-switch::after,
    .mm-dnd-row[data-checked="true"] .mm-switch::after {
      transform: translateX(14px);
      background: var(--mm-switch-thumb-on, #ffffff);
    }
    .mm-check-box {
      width: 16px;
      height: 16px;
      border-radius: 4px;
      border: 1.5px solid var(--mm-muted);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: var(--mm-switch-thumb-on, #ffffff);
      flex: none;
    }
    .mm-check-box[data-on="1"] {
      background: var(--mm-accent);
      border-color: var(--mm-accent);
    }

    /* Do Not Disturb split row: flush right-aligned switch + dedicated timer trigger */
    .mm-dnd-row {
      display: flex;
      align-items: center;
      gap: 4px;
      width: 100%;
      box-sizing: border-box;
      padding-right: 10px;
      border-radius: 8px;
      transition: background-color 110ms ease-out;
    }
    .mm-dnd-row:hover {
      background: var(--mm-hover);
    }
    .mm-dnd-row .mm-dnd-main {
      flex: 1;
      min-width: 0;
      width: auto;
      padding-right: 4px;
    }
    .mm-dnd-row .mm-dnd-main:hover {
      background: transparent;
    }
    .mm-dnd-timer-btn {
      width: 26px;
      height: 26px;
      padding: 0;
      border: none;
      border-radius: 6px;
      background: transparent;
      color: var(--mm-muted);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex: none;
      cursor: pointer;
      transition: background-color 110ms ease-out, color 110ms ease-out;
    }
    .mm-dnd-timer-btn:hover, .mm-dnd-timer-btn:focus-visible {
      background: var(--mm-surface-3);
      color: var(--mm-text);
      outline: none;
    }
    .mm-dnd-timer-btn:focus-visible {
      box-shadow: 0 0 0 2px var(--mm-accent);
    }
    .mm-dnd-timer-btn[data-active="1"] {
      background: var(--mm-accent-soft);
      color: var(--mm-accent);
    }
    .mm-dnd-switch-hit {
      display: inline-flex;
      align-items: center;
      cursor: pointer;
      padding: 4px 0 4px 4px;
      flex: none;
    }

    /* Compact 3-way segmented control (Dark Mode + Timer custom tabs) */
    .mm-seg-row {
      padding: 6px 10px 7px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .mm-seg-head {
      display: flex;
      align-items: center;
      gap: 11px;
      font-size: 13px;
      font-weight: 500;
      color: var(--mm-text);
    }
    .mm-seg {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 2px;
      padding: 2px;
      border-radius: 8px;
      background: var(--mm-surface-2);
      border: 1px solid var(--mm-sep);
    }
    .mm-seg.mm-seg-2 {
      grid-template-columns: repeat(2, 1fr);
    }
    .mm-seg-btn {
      border: none;
      border-radius: 6px;
      background: transparent;
      color: var(--mm-muted);
      font: inherit;
      font-size: 12px;
      font-weight: 550;
      height: 24px;
      padding: 0 6px;
      cursor: pointer;
      white-space: nowrap;
      transition: background-color 130ms var(--mm-ease), color 130ms var(--mm-ease), box-shadow 130ms var(--mm-ease);
    }
    .mm-seg-btn:hover {
      color: var(--mm-text);
    }
    .mm-seg-btn[aria-checked="true"],
    .mm-seg-btn[aria-selected="true"] {
      background: var(--mm-pill-active);
      color: var(--mm-text);
      box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12);
    }
    .mm-seg-btn:focus-visible {
      outline: 2px solid var(--mm-accent);
      outline-offset: -1px;
    }

    /* DND timer drill-down subview */
    .mm-sub-head {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 4px 6px 6px;
    }
    .mm-sub-back {
      width: 26px;
      height: 26px;
      padding: 0;
      border: none;
      border-radius: 7px;
      background: transparent;
      color: var(--mm-text);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      flex: none;
    }
    .mm-sub-back:hover, .mm-sub-back:focus-visible {
      background: var(--mm-hover);
      outline: none;
    }
    .mm-sub-back:focus-visible {
      box-shadow: 0 0 0 2px var(--mm-accent);
    }
    .mm-sub-title {
      font-size: 13px;
      font-weight: 650;
      color: var(--mm-text);
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .mm-status-card {
      margin: 2px 6px 8px;
      padding: 8px 10px;
      border-radius: 8px;
      background: var(--mm-surface-2);
      border: 1px solid var(--mm-sep);
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .mm-status-text {
      font-size: 12px;
      font-weight: 500;
      color: var(--mm-text);
      font-variant-numeric: tabular-nums;
    }
    .mm-status-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
    }
    .mm-chip-btn {
      border: 1px solid var(--mm-sep);
      border-radius: 6px;
      background: var(--mm-pill-active);
      color: var(--mm-text);
      font: inherit;
      font-size: 11.5px;
      font-weight: 550;
      padding: 3px 8px;
      cursor: pointer;
      transition: background-color 110ms ease-out, border-color 110ms ease-out;
    }
    .mm-chip-btn:hover, .mm-chip-btn:focus-visible {
      border-color: var(--mm-accent);
      outline: none;
    }
    .mm-chip-btn-accent {
      background: var(--mm-accent-soft);
      border-color: transparent;
      color: var(--mm-accent);
    }
    .mm-preset-grid {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 5px;
      padding: 2px 6px 8px;
    }
    .mm-preset-btn {
      border: 1px solid var(--mm-sep);
      border-radius: 8px;
      background: var(--mm-surface-2);
      color: var(--mm-text);
      font: inherit;
      font-size: 12.5px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      height: 32px;
      cursor: pointer;
      transition: background-color 110ms ease-out, border-color 110ms ease-out, transform 100ms var(--mm-ease);
    }
    .mm-preset-btn:hover, .mm-preset-btn:focus-visible {
      background: var(--mm-accent-soft);
      border-color: var(--mm-accent);
      color: var(--mm-accent);
      outline: none;
    }
    .mm-preset-btn:active { transform: scale(0.97); }
    .mm-custom-box {
      padding: 6px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .mm-duration-row {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 6px;
    }
    .mm-field {
      display: flex;
      align-items: center;
      gap: 5px;
      padding: 0 8px;
      height: 32px;
      border-radius: 7px;
      background: var(--mm-surface-2);
      border: 1px solid var(--mm-sep);
    }
    .mm-field:focus-within {
      border-color: var(--mm-accent);
    }
    .mm-field input {
      width: 100%;
      min-width: 0;
      border: none;
      background: transparent;
      color: var(--mm-text);
      font: inherit;
      font-size: 13px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      outline: none;
      padding: 0;
    }
    .mm-field-unit {
      font-size: 11.5px;
      font-weight: 600;
      color: var(--mm-muted);
      flex: none;
    }
    .mm-until-row {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .mm-time-input {
      flex: 1;
      min-width: 0;
      height: 32px;
      padding: 0 8px;
      border-radius: 7px;
      border: 1px solid var(--mm-sep);
      background: var(--mm-surface-2);
      color: var(--mm-text);
      font: inherit;
      font-size: 13px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      outline: none;
      box-sizing: border-box;
    }
    .mm-time-input:focus {
      border-color: var(--mm-accent);
    }
    .mm-day-btn {
      height: 32px;
      padding: 0 10px;
      border-radius: 7px;
      border: 1px solid var(--mm-sep);
      background: var(--mm-surface-2);
      color: var(--mm-text);
      font: inherit;
      font-size: 12px;
      font-weight: 550;
      cursor: pointer;
      white-space: nowrap;
      flex: none;
    }
    .mm-day-btn:hover, .mm-day-btn:focus-visible {
      border-color: var(--mm-accent);
      outline: none;
    }
    .mm-custom-foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .mm-preview {
      font-size: 11.5px;
      color: var(--mm-muted);
      font-variant-numeric: tabular-nums;
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .mm-apply-btn {
      border: none;
      border-radius: 7px;
      background: var(--mm-accent);
      color: #ffffff;
      font: inherit;
      font-size: 12.5px;
      font-weight: 600;
      height: 30px;
      padding: 0 12px;
      cursor: pointer;
      flex: none;
      transition: filter 110ms ease-out, opacity 110ms ease-out;
    }
    .mm-apply-btn:hover:not(:disabled) { filter: brightness(1.08); }
    .mm-apply-btn:disabled { opacity: 0.45; cursor: default; }
    .mm-apply-btn:focus-visible {
      outline: 2px solid var(--mm-text);
      outline-offset: 1px;
    }

    /* Three-dot menu injected row matching Messenger native density */
    [${ATTR_MESSA_ENTRY}="1"] {
      display: flex;
      align-items: center;
      gap: 12px;
      width: 100%;
      box-sizing: border-box;
      padding: 8px 12px;
      min-height: 36px;
      border: none;
      border-radius: 8px;
      background: transparent;
      color: var(--primary-text, inherit);
      font: inherit;
      font-size: 14.5px;
      font-weight: 500;
      text-align: left;
      cursor: pointer;
    }
    [${ATTR_MESSA_ENTRY}="1"]:hover, [${ATTR_MESSA_ENTRY}="1"]:focus-visible {
      background: var(--hover-overlay, rgba(0, 0, 0, 0.05));
      outline: none;
    }
    [${ATTR_MESSA_ENTRY}="1"] .mm-entry-label {
      flex: 1;
      min-width: 0;
    }
    [${ATTR_MESSA_ENTRY}="1"] .mm-entry-kbd {
      font-size: 12px;
      font-weight: 450;
      color: var(--secondary-text, #65676b);
      flex: none;
    }
    html[data-fmess-motion="off"] #${ID_ACCOUNT_MENU},
    html[data-fmess-motion="off"] #${ID_ACCOUNT_MENU} * {
      transition-duration: 0.01ms !important;
      animation-duration: 0.01ms !important;
    }
    @media (prefers-reduced-motion: reduce) {
      html:not([data-fmess-motion="on"]) #${ID_ACCOUNT_MENU},
      html:not([data-fmess-motion="on"]) #${ID_ACCOUNT_MENU} * {
        transition-duration: 0.01ms !important;
        animation-duration: 0.01ms !important;
      }
    }
  `;
  rt.withRoot((root) => root.append(accountStyle));

  const AVATAR_REFRESH_MS = 10 * 60 * 1000;
  let contactPicture: string | null = null;
  let appliedAvatarUrl: string | null = null;
  let appliedAccountName: string | null = null;
  let lastAvatarRefreshAt = 0;
  let avatarRefreshPending = false;
  let avatarRefreshInFlight = false;
  const readContactPicture = async (): Promise<void> => {
    if (doc.hidden) {
      avatarRefreshPending = true;
      return;
    }
    if (avatarRefreshInFlight) return;
    const me = rt.currentUserId();
    if (!me) return;
    avatarRefreshInFlight = true;
    try {
      lastAvatarRefreshAt = Date.now();
      avatarRefreshPending = false;
      await rt.loadModules(['LSDatabaseSingleton']);
      const db = await win.require?.('LSDatabaseSingleton').LSDatabaseSingleton;
      const nextPicture =
        (await db.tables.contacts.get(int64Key(me)))?.profilePictureUrl || contactPicture;
      const pictureChanged = nextPicture !== appliedAvatarUrl;
      contactPicture = nextPicture;
      const root = doc.documentElement;
      if (contactPicture && pictureChanged) {
        appliedAvatarUrl = contactPicture;
        root.style.setProperty(CSS_AVATAR, `url("${contactPicture}")`);
      }
      const nextName = win.require?.('CurrentUserInitialData')?.NAME || '';
      const nameChanged = nextName !== appliedAccountName;
      if (nameChanged) {
        appliedAccountName = nextName;
        deps.setAccountName(nextName);
      }
      if (pictureChanged || nameChanged) {
        syncButton(true);
      }
    } finally {
      avatarRefreshInFlight = false;
    }
  };

  const currentAccount = (): AccountInfo | null => {
    if (!rt.currentUserId()) return null;
    try {
      const user = win.require?.('CurrentUserInitialData');
      let picture = contactPicture || '';
      if (!picture) {
        const barPicture = [...doc.querySelectorAll('[role="banner"] svg image')].find(
          (image) => !image.closest('[role="dialog"]'),
        );
        picture = barPicture?.getAttribute('xlink:href') || barPicture?.getAttribute('href') || '';
      }
      return {
        name: user.NAME,
        initial: [...(user.SHORT_NAME || user.NAME || '?')][0],
        picture,
      };
    } catch {
      return null;
    }
  };

  if (!win.opener) {
    win.addEventListener('load', () => rt.setTimeout(() => readContactPicture().catch(() => {}), 2000));
    rt.setInterval(() => readContactPicture().catch(() => {}), AVATAR_REFRESH_MS);
    doc.addEventListener(
      'visibilitychange',
      () => {
        if (doc.hidden) return;
        const overdue =
          avatarRefreshPending ||
          (lastAvatarRefreshAt > 0 && Date.now() - lastAvatarRefreshAt >= AVATAR_REFRESH_MS);
        if (overdue) readContactPicture().catch(() => {});
      },
      { passive: true },
    );
  }

  const resolveInitialToggles = (): QuickToggleId[] => {
    const fromSettings = deps.quickToggles?.getVisibleToggles();
    if (Array.isArray(fromSettings) && fromSettings.length > 0) {
      return normalizeQuickToggles(fromSettings);
    }
    const legacy = readLegacyVisibleToggleIds();
    if (legacy) {
      deps.quickToggles?.setVisibleToggles(legacy);
      return legacy;
    }
    return [...DEFAULT_QUICK_TOGGLES];
  };

  let account: AccountInfo | null = null;
  let cachedButton: HTMLElement | null = null;
  let menuEl: HTMLElement | null = null;
  let menuOpen = false;
  let lastAnchor: HTMLElement | null = null;
  let menuAnchorPos = { x: 16, y: 56 };
  let view: MenuView = 'main';
  let timerTab: TimerTab = 'duration';
  let customHours = 0;
  let customMinutes = 45;
  let customUntilTime = '';
  let customUntilDay: 'auto' | 'today' | 'tomorrow' = 'auto';
  let countdownTimer: ReturnType<typeof rt.setInterval> | 0 = 0;
  let visibleToggles: QuickToggleId[] = resolveInitialToggles();
  let updateAvailableVersion: string | null = null;

  const isViLocale = (): boolean => rt.say('en', 'vi') === 'vi';

  const syncVisibleTogglesFromBridge = (): void => {
    const fromSettings = deps.quickToggles?.getVisibleToggles();
    if (!Array.isArray(fromSettings) || fromSettings.length === 0) return;
    const normalized = normalizeQuickToggles(fromSettings);
    if (!sameQuickToggleList(visibleToggles, normalized)) {
      visibleToggles = normalized;
    }
  };

  const syncUpdateDot = (): void => {
    const btn = cachedButton?.isConnected ? cachedButton : doc.getElementById(ID_ACCOUNT);
    if (!btn) return;
    if (updateAvailableVersion) {
      btn.dataset.updateAvailable = '1';
    } else {
      delete btn.dataset.updateAvailable;
    }
  };

  win.__messaSetUpdateAvailable = (version: string | null) => {
    updateAvailableVersion = version ? String(version).trim() || null : null;
    syncUpdateDot();
    if (menuOpen) renderMenu();
  };

  const currentDndState = (nowMs = Date.now()) =>
    getDndState(deps.quickToggles?.getMuteUntil(), deps.quickToggles?.getDndResume(), nowMs);

  const toggleBooleanState = (id: QuickSettingKey | 'soundsOn'): boolean => {
    const q = deps.quickToggles;
    if (!q) return false;
    if (id === 'redactMode') return q.getRedactMode();
    if (id === 'blockTyping') return q.getBlockTyping();
    if (id === 'hideAvatars') return q.getHideAvatars();
    if (id === 'notifications') return q.getNotifications();
    return Boolean(q.getSoundsOn() ?? true);
  };

  const applyBooleanToggle = (id: QuickSettingKey | 'soundsOn', next: boolean): void => {
    const q = deps.quickToggles;
    if (!q) return;
    if (id === 'soundsOn') q.setSoundsOn(next);
    else q.setSetting(id, next);
  };

  const toggleDndImmediate = (): void => {
    const q = deps.quickToggles;
    if (!q) return;
    const state = currentDndState();
    q.setDndResume(null);
    q.setMuteFor(state.active ? 0 : -1);
    renderMenu();
  };

  const applyTimedDnd = (durationMs: number, isPause: boolean): void => {
    const q = deps.quickToggles;
    if (!q) return;
    const now = Date.now();
    if (isPause) {
      const resumeAtMs = now + durationMs;
      const restoreMuteUntil = computeRestoreMuteUntil(q.getMuteUntil(), resumeAtMs, now);
      q.setDndResume({ resumeAtMs, restoreMuteUntil });
      q.setMuteFor(0);
    } else {
      q.setDndResume(null);
      q.setMuteFor(durationMs);
    }
    view = 'main';
    renderMenu();
    repositionMenu();
    menuEl?.querySelector<HTMLElement>('[data-toggle-id="dnd"]')?.focus();
  };

  const extendTimedDnd = (extraMs: number): void => {
    const q = deps.quickToggles;
    if (!q) return;
    const now = Date.now();
    const state = currentDndState(now);
    const baseMs = state.kind === 'timed-mute' && state.untilMs ? Math.max(now, state.untilMs) : now;
    q.setDndResume(null);
    q.setMuteFor(baseMs - now + extraMs);
    renderMenu();
  };

  const openTimerSubview = (): void => {
    const def = defaultUntilClock();
    customUntilTime = def.time;
    customUntilDay = def.day === 'tomorrow' ? 'tomorrow' : 'auto';
    view = 'dnd-timer';
    renderMenu();
    repositionMenu();
    menuEl?.querySelector<HTMLElement>('.mm-preset-btn')?.focus();
  };

  const stepBackToMain = (focusToggleId?: QuickToggleId): void => {
    view = 'main';
    renderMenu();
    repositionMenu();
    if (focusToggleId) {
      menuEl?.querySelector<HTMLElement>(`[data-toggle-id="${focusToggleId}"]`)?.focus();
    } else {
      focusFirstMenuItem();
    }
  };

  const stopCountdown = (): void => {
    if (countdownTimer) {
      rt.clearInterval(countdownTimer);
      countdownTimer = 0;
    }
  };

  const syncCountdownTimer = (): void => {
    if (!menuOpen) {
      stopCountdown();
      return;
    }
    const state = currentDndState();
    const needsTick = state.kind === 'timed-mute' || state.kind === 'paused';
    if (needsTick && !countdownTimer) {
      countdownTimer = rt.setInterval(() => {
        if (!menuOpen) {
          stopCountdown();
          return;
        }
        const activeTag = doc.activeElement?.tagName;
        if (view === 'dnd-timer' && activeTag === 'INPUT') return;
        renderMenu();
      }, 15_000);
    } else if (!needsTick && countdownTimer) {
      stopCountdown();
    }
  };

  const getFocusable = (): HTMLElement[] => {
    if (!menuEl) return [];
    if (view === 'dnd-timer') {
      return [
        ...menuEl.querySelectorAll<HTMLElement>(
          '.mm-sub-back, .mm-chip-btn, .mm-preset-btn, .mm-seg-btn[tabindex="0"], input, .mm-day-btn, .mm-apply-btn:not(:disabled)',
        ),
      ];
    }
    return [
      ...menuEl.querySelectorAll<HTMLElement>(
        '.mm-cust-btn, [role="menuitemcheckbox"], .mm-dnd-timer-btn, .mm-seg-btn[tabindex="0"], [role="menuitem"]',
      ),
    ];
  };

  const focusFirstMenuItem = (): void => {
    const first = menuEl?.querySelector<HTMLElement>(
      '[role="menuitemcheckbox"], .mm-seg-btn[tabindex="0"], [role="menuitem"]',
    );
    (first ?? getFocusable()[0])?.focus();
  };

  const repositionMenu = (): void => {
    if (!menuEl) return;
    const vw = win.innerWidth || 1024;
    const vh = win.innerHeight || 720;
    const measuredH = menuEl.getBoundingClientRect().height || 320;
    const left = Math.max(8, Math.min(vw - MENU_WIDTH - 8, menuAnchorPos.x));
    const top = Math.max(8, Math.min(vh - measuredH - 8, menuAnchorPos.y));
    menuEl.style.left = `${left}px`;
    menuEl.style.top = `${top}px`;
  };

  const closeMenu = (returnFocus = false): void => {
    if (!menuOpen) return;
    menuOpen = false;
    view = 'main';
    stopCountdown();
    if (menuEl) {
      menuEl.dataset.open = '0';
      menuEl.setAttribute('aria-hidden', 'true');
    }
    const anchor = lastAnchor;
    lastAnchor = null;
    if (returnFocus && anchor?.isConnected) anchor.focus();
  };

  const dndSubtitleText = (nowMs = Date.now()): { text: string; accent: boolean } | null => {
    const state = currentDndState(nowMs);
    const vi = isViLocale();
    if (state.kind === 'timed-mute' && state.untilMs) {
      const clock = formatClockLabel(state.untilMs, nowMs, vi);
      const rem = formatRemainingShort(state.remainingMs, vi);
      return {
        text: vi ? `Đến ${clock} · còn ${rem}` : `Until ${clock} · ${rem} left`,
        accent: false,
      };
    }
    if (state.kind === 'paused' && state.untilMs) {
      const clock = formatClockLabel(state.untilMs, nowMs, vi);
      const rem = formatRemainingShort(state.remainingMs, vi);
      return {
        text: vi ? `Tạm tắt đến ${clock} · ${rem}` : `Paused until ${clock} · ${rem}`,
        accent: true,
      };
    }
    return null;
  };

  const renderDndRow = (container: HTMLElement): void => {
    const state = currentDndState();
    const row = doc.createElement('div');
    row.className = 'mm-dnd-row';
    row.dataset.quickToggleRow = 'dnd';
    row.dataset.checked = String(state.active);

    const mainBtn = doc.createElement('button');
    mainBtn.type = 'button';
    mainBtn.className = 'mm-item mm-dnd-main';
    mainBtn.dataset.toggleId = 'dnd';
    mainBtn.setAttribute('role', 'menuitemcheckbox');
    mainBtn.setAttribute('aria-checked', String(state.active));
    mainBtn.insertAdjacentHTML('beforeend', TOGGLE_ICONS.dnd);

    const body = doc.createElement('span');
    body.className = 'mm-item-body';
    const title = doc.createElement('span');
    title.textContent = rt.say('Do Not Disturb', 'Không làm phiền');
    body.append(title);
    const subInfo = dndSubtitleText();
    if (subInfo) {
      const sub = doc.createElement('span');
      sub.className = subInfo.accent ? 'mm-item-sub mm-item-sub-accent' : 'mm-item-sub';
      sub.textContent = subInfo.text;
      body.append(sub);
    }
    mainBtn.append(body);
    mainBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleDndImmediate();
    });
    mainBtn.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        openTimerSubview();
      }
    });
    mainBtn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openTimerSubview();
    });

    const timerBtn = doc.createElement('button');
    timerBtn.type = 'button';
    timerBtn.className = 'mm-dnd-timer-btn';
    timerBtn.dataset.dndTimerTrigger = '1';
    const hasTimer = state.kind === 'timed-mute' || state.kind === 'paused';
    if (hasTimer) timerBtn.dataset.active = '1';
    const timerLabel = state.active
      ? rt.say('Pause Do Not Disturb timer', 'Hẹn giờ tạm tắt Không làm phiền')
      : rt.say('Set Do Not Disturb timer', 'Đặt hẹn giờ Không làm phiền');
    timerBtn.title = timerLabel;
    timerBtn.setAttribute('aria-label', timerLabel);
    timerBtn.innerHTML = TIMER_ICON_SVG;
    timerBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openTimerSubview();
    });

    const swHit = doc.createElement('span');
    swHit.className = 'mm-dnd-switch-hit';
    swHit.setAttribute('aria-hidden', 'true');
    const sw = doc.createElement('span');
    sw.className = 'mm-switch';
    swHit.append(sw);
    swHit.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleDndImmediate();
    });

    row.append(mainBtn, timerBtn, swHit);
    container.append(row);
  };

  const renderDarkModeRow = (container: HTMLElement): void => {
    const currentMode = normalizeDarkModePref(deps.quickToggles?.getDarkMode());
    const row = doc.createElement('div');
    row.className = 'mm-seg-row';
    row.dataset.quickToggleRow = 'darkMode';
    row.dataset.toggleId = 'darkMode';

    const head = doc.createElement('div');
    head.className = 'mm-seg-head';
    head.insertAdjacentHTML('beforeend', TOGGLE_ICONS.darkMode);
    const title = doc.createElement('span');
    title.textContent = rt.say('Dark mode', 'Chế độ tối');
    head.append(title);

    const seg = doc.createElement('div');
    seg.className = 'mm-seg';
    seg.setAttribute('role', 'radiogroup');
    seg.setAttribute('aria-label', rt.say('Dark mode', 'Chế độ tối'));

    const options: Array<{ value: DarkModePref; en: string; vi: string }> = [
      { value: 'DISABLED', en: 'Light', vi: 'Sáng' },
      { value: 'ENABLED', en: 'Dark', vi: 'Tối' },
      { value: 'USE_SYSTEM', en: 'Auto', vi: 'Tự động' },
    ];
    const btns: HTMLButtonElement[] = [];
    for (const opt of options) {
      const checked = currentMode === opt.value;
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'mm-seg-btn';
      btn.dataset.darkMode = opt.value;
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', String(checked));
      btn.tabIndex = checked ? 0 : -1;
      btn.textContent = rt.say(opt.en, opt.vi);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        deps.quickToggles?.setDarkMode(opt.value);
        renderMenu();
        menuEl?.querySelector<HTMLElement>(`.mm-seg-btn[data-dark-mode="${opt.value}"]`)?.focus();
      });
      btns.push(btn);
      seg.append(btn);
    }
    btns.forEach((btn, idx) => {
      btn.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          e.preventDefault();
          e.stopPropagation();
          const delta = e.key === 'ArrowRight' ? 1 : -1;
          const next = btns[(idx + delta + btns.length) % btns.length];
          const nextMode = next?.dataset.darkMode as DarkModePref | undefined;
          if (nextMode) {
            deps.quickToggles?.setDarkMode(nextMode);
            renderMenu();
            menuEl?.querySelector<HTMLElement>(`.mm-seg-btn[data-dark-mode="${nextMode}"]`)?.focus();
          }
        }
      });
    });

    row.append(head, seg);
    container.append(row);
  };

  const renderDndTimerSubview = (container: HTMLElement): void => {
    const now = Date.now();
    const state = currentDndState(now);
    const isPause = state.active;
    const vi = isViLocale();

    const wrap = doc.createElement('div');
    wrap.className = 'mm-subview';
    wrap.dataset.dndTimerView = isPause ? 'pause' : 'mute';

    // Header
    const head = doc.createElement('div');
    head.className = 'mm-sub-head';
    const backBtn = doc.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'mm-sub-back';
    backBtn.setAttribute('aria-label', rt.say('Back', 'Quay lại'));
    backBtn.innerHTML = BACK_ICON_SVG;
    backBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      stepBackToMain('dnd');
    });
    const title = doc.createElement('span');
    title.className = 'mm-sub-title';
    title.textContent = isPause
      ? rt.say('Pause Do Not Disturb', 'Tạm tắt Không làm phiền')
      : rt.say('Mute notifications', 'Tắt thông báo');
    head.append(backBtn, title);
    wrap.append(head);

    // Current status card (shown whenever DND is active or paused)
    if (state.kind !== 'off') {
      const card = doc.createElement('div');
      card.className = 'mm-status-card';
      const statusText = doc.createElement('div');
      statusText.className = 'mm-status-text';
      const actions = doc.createElement('div');
      actions.className = 'mm-status-actions';

      if (state.kind === 'timed-mute' && state.untilMs) {
        const clock = formatClockLabel(state.untilMs, now, vi);
        const rem = formatRemainingShort(state.remainingMs, vi);
        statusText.textContent = vi ? `Đang tắt đến ${clock} · còn ${rem}` : `Muted until ${clock} · ${rem} left`;

        const add15 = doc.createElement('button');
        add15.type = 'button';
        add15.className = 'mm-chip-btn';
        add15.dataset.dndExtend = '900000';
        add15.textContent = vi ? '+15p' : '+15m';
        add15.addEventListener('click', (e) => {
          e.stopPropagation();
          extendTimedDnd(15 * 60_000);
        });

        const add60 = doc.createElement('button');
        add60.type = 'button';
        add60.className = 'mm-chip-btn';
        add60.dataset.dndExtend = '3600000';
        add60.textContent = vi ? '+1g' : '+1h';
        add60.addEventListener('click', (e) => {
          e.stopPropagation();
          extendTimedDnd(60 * 60_000);
        });

        const turnOff = doc.createElement('button');
        turnOff.type = 'button';
        turnOff.className = 'mm-chip-btn mm-chip-btn-accent';
        turnOff.dataset.dndAction = 'turn-off';
        turnOff.textContent = rt.say('Turn off', 'Tắt hẳn');
        turnOff.addEventListener('click', (e) => {
          e.stopPropagation();
          deps.quickToggles?.setDndResume(null);
          deps.quickToggles?.setMuteFor(0);
          stepBackToMain('dnd');
        });
        actions.append(add15, add60, turnOff);
      } else if (state.kind === 'indefinite') {
        statusText.textContent = rt.say('Muted until you turn it off', 'Đang tắt đến khi bạn bật lại');
        const turnOff = doc.createElement('button');
        turnOff.type = 'button';
        turnOff.className = 'mm-chip-btn mm-chip-btn-accent';
        turnOff.dataset.dndAction = 'turn-off';
        turnOff.textContent = rt.say('Turn off', 'Tắt hẳn');
        turnOff.addEventListener('click', (e) => {
          e.stopPropagation();
          deps.quickToggles?.setDndResume(null);
          deps.quickToggles?.setMuteFor(0);
          stepBackToMain('dnd');
        });
        actions.append(turnOff);
      } else if (state.kind === 'paused' && state.untilMs) {
        const clock = formatClockLabel(state.untilMs, now, vi);
        const rem = formatRemainingShort(state.remainingMs, vi);
        statusText.textContent = vi ? `Tạm tắt đến ${clock} · còn ${rem}` : `Paused until ${clock} · ${rem} left`;

        const resumeNow = doc.createElement('button');
        resumeNow.type = 'button';
        resumeNow.className = 'mm-chip-btn mm-chip-btn-accent';
        resumeNow.dataset.dndAction = 'resume-now';
        resumeNow.textContent = rt.say('Resume DND', 'Bật lại ngay');
        resumeNow.addEventListener('click', (e) => {
          e.stopPropagation();
          const resume = deps.quickToggles?.getDndResume();
          const restore =
            resume && resume.restoreMuteUntil > 0 && resume.restoreMuteUntil * 1000 > Date.now() + 15_000
              ? resume.restoreMuteUntil * 1000 - Date.now()
              : -1;
          deps.quickToggles?.setDndResume(null);
          deps.quickToggles?.setMuteFor(restore);
          stepBackToMain('dnd');
        });

        const stayOff = doc.createElement('button');
        stayOff.type = 'button';
        stayOff.className = 'mm-chip-btn';
        stayOff.dataset.dndAction = 'cancel-pause';
        stayOff.textContent = rt.say('Cancel pause', 'Hủy hẹn giờ');
        stayOff.addEventListener('click', (e) => {
          e.stopPropagation();
          deps.quickToggles?.setDndResume(null);
          stepBackToMain('dnd');
        });
        actions.append(resumeNow, stayOff);
      }

      card.append(statusText, actions);
      wrap.append(card);
    }

    // Presets
    const presetLabel = doc.createElement('div');
    presetLabel.className = 'mm-micro-row';
    const presetMicro = doc.createElement('span');
    presetMicro.className = 'mm-micro';
    presetMicro.textContent = isPause
      ? rt.say('Pause for', 'Tạm tắt trong')
      : rt.say('Mute for', 'Tắt trong');
    presetLabel.append(presetMicro);
    wrap.append(presetLabel);

    const grid = doc.createElement('div');
    grid.className = 'mm-preset-grid';
    for (const preset of DND_PRESETS) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'mm-preset-btn';
      btn.dataset.dndPresetMs = String(preset.ms);
      btn.textContent = rt.say(preset.en, preset.vi);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        applyTimedDnd(preset.ms, isPause);
      });
      grid.append(btn);
    }
    wrap.append(grid);

    const sep = doc.createElement('div');
    sep.className = 'mm-sep';
    sep.setAttribute('role', 'separator');
    wrap.append(sep);

    // Custom timer box
    const customBox = doc.createElement('div');
    customBox.className = 'mm-custom-box';

    const tabs = doc.createElement('div');
    tabs.className = 'mm-seg mm-seg-2';
    tabs.setAttribute('role', 'tablist');
    const tabDefs: Array<{ id: TimerTab; en: string; vi: string }> = [
      { id: 'duration', en: 'Duration', vi: 'Thời lượng' },
      { id: 'until', en: 'Until time', vi: 'Đến giờ' },
    ];
    for (const td of tabDefs) {
      const selected = timerTab === td.id;
      const tbtn = doc.createElement('button');
      tbtn.type = 'button';
      tbtn.className = 'mm-seg-btn';
      tbtn.dataset.dndTab = td.id;
      tbtn.setAttribute('role', 'tab');
      tbtn.setAttribute('aria-selected', String(selected));
      tbtn.tabIndex = selected ? 0 : -1;
      tbtn.textContent = rt.say(td.en, td.vi);
      tbtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (timerTab === td.id) return;
        timerTab = td.id;
        renderMenu();
        repositionMenu();
        menuEl?.querySelector<HTMLElement>(`.mm-seg-btn[data-dnd-tab="${td.id}"]`)?.focus();
      });
      tbtn.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          e.stopPropagation();
          timerTab = timerTab === 'duration' ? 'until' : 'duration';
          renderMenu();
          repositionMenu();
          menuEl?.querySelector<HTMLElement>(`.mm-seg-btn[data-dnd-tab="${timerTab}"]`)?.focus();
        }
      });
      tabs.append(tbtn);
    }
    customBox.append(tabs);

    const previewEl = doc.createElement('span');
    previewEl.className = 'mm-preview';
    const applyBtn = doc.createElement('button');
    applyBtn.type = 'button';
    applyBtn.className = 'mm-apply-btn';
    applyBtn.dataset.dndApply = '1';
    applyBtn.textContent = rt.say('Apply', 'Áp dụng');

    let pendingMs: number | null = null;
    const syncCustomPreview = (): void => {
      const tNow = Date.now();
      if (timerTab === 'duration') {
        pendingMs = computeDurationMs(customHours, customMinutes);
        if (pendingMs) {
          const clock = formatClockLabel(tNow + pendingMs, tNow, vi);
          previewEl.textContent = isPause
            ? vi
              ? `Bật lại lúc ${clock}`
              : `Resumes at ${clock}`
            : vi
              ? `Tắt đến ${clock}`
              : `Ends at ${clock}`;
        } else {
          previewEl.textContent = rt.say('Enter 1m to 7d', 'Nhập từ 1p đến 7 ngày');
        }
      } else {
        const resolved = resolveUntilTime(customUntilTime, customUntilDay, tNow);
        pendingMs = resolved?.durationMs ?? null;
        if (resolved) {
          const clock = formatClockLabel(resolved.targetMs, tNow, vi);
          const rem = formatRemainingShort(resolved.durationMs, vi);
          previewEl.textContent = isPause
            ? vi
              ? `Bật lại ${clock} (${rem})`
              : `Resumes ${clock} (${rem})`
            : vi
              ? `Đến ${clock} (${rem})`
              : `Until ${clock} (${rem})`;
        } else {
          previewEl.textContent = rt.say('Pick a future time', 'Chọn giờ trong tương lai');
        }
      }
      applyBtn.disabled = pendingMs === null;
    };

    const submitCustom = (): void => {
      syncCustomPreview();
      if (pendingMs !== null) applyTimedDnd(pendingMs, isPause);
    };

    if (timerTab === 'duration') {
      const durRow = doc.createElement('div');
      durRow.className = 'mm-duration-row';

      const makeNumField = (
        val: number,
        max: number,
        unitText: string,
        aria: string,
        attr: string,
        onChange: (n: number) => void,
      ): HTMLLabelElement => {
        const field = doc.createElement('label');
        field.className = 'mm-field';
        const input = doc.createElement('input');
        input.type = 'number';
        input.min = '0';
        input.max = String(max);
        input.inputMode = 'numeric';
        input.value = String(val);
        input.dataset.dndField = attr;
        input.setAttribute('aria-label', aria);
        input.addEventListener('focus', () => input.select());
        input.addEventListener('input', () => {
          const n = input.value.trim() === '' ? 0 : Number(input.value);
          onChange(Number.isFinite(n) ? Math.max(0, Math.min(max, Math.floor(n))) : 0);
          syncCustomPreview();
        });
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            submitCustom();
          }
        });
        const unit = doc.createElement('span');
        unit.className = 'mm-field-unit';
        unit.textContent = unitText;
        field.append(input, unit);
        return field;
      };

      durRow.append(
        makeNumField(customHours, 168, rt.say('h', 'g'), rt.say('Hours', 'Giờ'), 'hours', (n) => {
          customHours = n;
        }),
        makeNumField(customMinutes, 59, rt.say('m', 'p'), rt.say('Minutes', 'Phút'), 'minutes', (n) => {
          customMinutes = n;
        }),
      );
      customBox.append(durRow);
    } else {
      const untilRow = doc.createElement('div');
      untilRow.className = 'mm-until-row';

      const timeInput = doc.createElement('input');
      timeInput.type = 'time';
      timeInput.className = 'mm-time-input';
      timeInput.dataset.dndField = 'until-time';
      timeInput.value = customUntilTime || defaultUntilClock(now).time;
      timeInput.setAttribute('aria-label', rt.say('End time', 'Thời điểm kết thúc'));

      const dayBtn = doc.createElement('button');
      dayBtn.type = 'button';
      dayBtn.className = 'mm-day-btn';
      dayBtn.dataset.dndDay = '1';

      const syncDayButton = (): void => {
        const resolved = resolveUntilTime(customUntilTime, customUntilDay, Date.now());
        const showingTomorrow = customUntilDay === 'tomorrow' || resolved?.day === 'tomorrow';
        dayBtn.textContent = showingTomorrow ? rt.say('Tomorrow', 'Ngày mai') : rt.say('Today', 'Hôm nay');
      };

      timeInput.addEventListener('input', () => {
        customUntilTime = timeInput.value;
        if (customUntilDay === 'today' && !resolveUntilTime(customUntilTime, 'today', Date.now())) {
          customUntilDay = 'auto';
        }
        syncDayButton();
        syncCustomPreview();
      });
      timeInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          submitCustom();
        }
      });

      dayBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const resolved = resolveUntilTime(customUntilTime, customUntilDay, Date.now());
        const currentlyTomorrow = customUntilDay === 'tomorrow' || resolved?.day === 'tomorrow';
        if (currentlyTomorrow) {
          // Only allow switching back to Today if the selected time is still in the future today.
          if (resolveUntilTime(customUntilTime, 'today', Date.now())) {
            customUntilDay = 'today';
          }
        } else {
          customUntilDay = 'tomorrow';
        }
        syncDayButton();
        syncCustomPreview();
      });

      syncDayButton();
      untilRow.append(timeInput, dayBtn);
      customBox.append(untilRow);
    }

    syncCustomPreview();
    applyBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      submitCustom();
    });

    const foot = doc.createElement('div');
    foot.className = 'mm-custom-foot';
    foot.append(previewEl, applyBtn);
    customBox.append(foot);

    wrap.append(customBox);
    container.append(wrap);
  };

  const captureFocusedSelector = (): string | null => {
    if (!menuEl) return null;
    const active = doc.activeElement;
    if (!(active instanceof HTMLElement) || !menuEl.contains(active)) return null;
    if (active === menuEl) return '__menu__';
    if (active.dataset.toggleId) return `[data-toggle-id="${active.dataset.toggleId}"]`;
    if (active.dataset.darkMode) return `.mm-seg-btn[data-dark-mode="${active.dataset.darkMode}"]`;
    if (active.dataset.dndTimerTrigger) return '[data-dnd-timer-trigger="1"]';
    if (active.dataset.dndTab) return `.mm-seg-btn[data-dnd-tab="${active.dataset.dndTab}"]`;
    if (active.dataset.dndPresetMs) return `.mm-preset-btn[data-dnd-preset-ms="${active.dataset.dndPresetMs}"]`;
    if (active.dataset.dndAction) return `[data-dnd-action="${active.dataset.dndAction}"]`;
    if (active.dataset.dndField) return `[data-dnd-field="${active.dataset.dndField}"]`;
    if (active.dataset.dndExtend) return `[data-dnd-extend="${active.dataset.dndExtend}"]`;
    if (active.dataset.dndDay) return '[data-dnd-day="1"]';
    if (active.dataset.dndApply) return '[data-dnd-apply="1"]';
    if (active.classList.contains('mm-cust-btn')) return '.mm-cust-btn';
    if (active.classList.contains('mm-sub-back')) return '.mm-sub-back';
    return null;
  };

  const restoreFocusAndScroll = (selector: string | null, prevScrollTop: number): void => {
    if (!menuEl) return;
    if (prevScrollTop > 0) menuEl.scrollTop = prevScrollTop;
    if (!selector) return;
    if (selector === '__menu__') {
      menuEl.focus?.();
      return;
    }
    menuEl.querySelector<HTMLElement>(selector)?.focus();
  };

  const renderMenu = (): void => {
    if (!menuEl) return;
    const prevFocus = captureFocusedSelector();
    const prevScrollTop = menuEl.scrollTop;
    syncVisibleTogglesFromBridge();
    menuEl.dataset.dark = isDarkMode(doc, win) ? '1' : '0';
    menuEl.dataset.view = view;
    menuEl.replaceChildren();

    if (view === 'dnd-timer' && deps.quickToggles) {
      renderDndTimerSubview(menuEl);
      restoreFocusAndScroll(prevFocus, prevScrollTop);
      syncCountdownTimer();
      return;
    }

    const info = account || currentAccount();
    const name = info?.name || 'Messa';
    const header = doc.createElement('div');
    header.className = 'mm-zone-head';
    const av = doc.createElement('span');
    av.className = 'mm-zone-avatar';
    av.setAttribute('aria-hidden', 'true');
    if (info?.picture) {
      av.style.backgroundImage = `url("${info.picture}")`;
    } else {
      av.textContent = info?.initial || [...name][0] || 'M';
    }
    const nameSpan = doc.createElement('span');
    nameSpan.className = 'mm-zone-head-name';
    nameSpan.textContent = name;
    header.append(av, nameSpan);
    menuEl.append(header);

    const sep1 = doc.createElement('div');
    sep1.className = 'mm-sep';
    sep1.setAttribute('role', 'separator');
    menuEl.append(sep1);

    if (deps.quickToggles) {
      const microRow = doc.createElement('div');
      microRow.className = 'mm-micro-row';
      const micro = doc.createElement('span');
      micro.className = 'mm-micro';
      micro.textContent = rt.say('Quick toggles', 'Bật nhanh');
      const custBtn = doc.createElement('button');
      custBtn.type = 'button';
      custBtn.className = 'mm-cust-btn';
      custBtn.textContent = view === 'customize' ? rt.say('Done', 'Xong') : rt.say('Customize', 'Tùy chỉnh');
      custBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        view = view === 'customize' ? 'main' : 'customize';
        renderMenu();
        repositionMenu();
        focusFirstMenuItem();
      });
      microRow.append(micro, custBtn);
      menuEl.append(microRow);

      if (view === 'customize') {
        for (const def of ALL_QUICK_TOGGLES) {
          const shown = visibleToggles.includes(def.id);
          const item = doc.createElement('button');
          item.type = 'button';
          item.className = 'mm-item';
          item.dataset.toggleId = def.id;
          item.setAttribute('role', 'menuitemcheckbox');
          item.setAttribute('aria-checked', String(shown));
          const box = doc.createElement('span');
          box.className = 'mm-check-box';
          box.dataset.on = shown ? '1' : '0';
          if (shown) box.innerHTML = CHECK_ICON_SVG;
          const label = doc.createElement('span');
          label.className = 'mm-item-body';
          label.textContent = rt.say(def.en, def.vi);
          item.append(box, label);
          item.addEventListener('click', (e) => {
            e.stopPropagation();
            if (shown && visibleToggles.length > 1) {
              visibleToggles = visibleToggles.filter((x) => x !== def.id);
            } else if (!shown) {
              visibleToggles = [...visibleToggles, def.id];
            }
            deps.quickToggles?.setVisibleToggles(visibleToggles);
            renderMenu();
            repositionMenu();
            menuEl?.querySelector<HTMLElement>(`[data-toggle-id="${def.id}"]`)?.focus();
          });
          menuEl.append(item);
        }
      } else {
        for (const id of visibleToggles) {
          if (id === 'dnd') {
            renderDndRow(menuEl);
            continue;
          }
          if (id === 'darkMode') {
            renderDarkModeRow(menuEl);
            continue;
          }
          const def = ALL_QUICK_TOGGLES.find((t) => t.id === id);
          if (!def) continue;
          const on = toggleBooleanState(id);
          const item = doc.createElement('button');
          item.type = 'button';
          item.className = 'mm-item';
          item.dataset.quickToggleRow = id;
          item.dataset.toggleId = id;
          item.setAttribute('role', 'menuitemcheckbox');
          item.setAttribute('aria-checked', String(on));
          item.insertAdjacentHTML('beforeend', TOGGLE_ICONS[id]);
          const label = doc.createElement('span');
          label.className = 'mm-item-body';
          label.textContent = rt.say(def.en, def.vi);
          const sw = doc.createElement('span');
          sw.className = 'mm-switch';
          sw.setAttribute('aria-hidden', 'true');
          item.append(label, sw);
          item.addEventListener('click', (e) => {
            e.stopPropagation();
            const next = item.getAttribute('aria-checked') !== 'true';
            item.setAttribute('aria-checked', String(next));
            applyBooleanToggle(id, next);
          });
          menuEl.append(item);
        }
      }

      const sep2 = doc.createElement('div');
      sep2.className = 'mm-sep';
      sep2.setAttribute('role', 'separator');
      menuEl.append(sep2);
    }

    const settingsBtn = doc.createElement('button');
    settingsBtn.type = 'button';
    settingsBtn.className = 'mm-item';
    settingsBtn.setAttribute('role', 'menuitem');
    settingsBtn.insertAdjacentHTML('beforeend', makeMessaMarkSvg('mm_acct', 18));
    const settingsBody = doc.createElement('span');
    settingsBody.className = 'mm-item-body';
    const settingsTitle = doc.createElement('span');
    settingsTitle.textContent = rt.say('Messa settings', 'Cài đặt Messa');
    const settingsSub = doc.createElement('span');
    if (updateAvailableVersion) {
      const ver = `v${updateAvailableVersion.replace(/^v/i, '')}`;
      settingsSub.className = 'mm-item-sub mm-item-sub-update';
      const dot = doc.createElement('span');
      dot.className = 'mm-update-dot';
      dot.setAttribute('aria-hidden', 'true');
      const text = doc.createElement('span');
      text.textContent = rt.say(`Update available (${ver})`, `Có bản cập nhật (${ver})`);
      settingsSub.append(dot, text);
    } else {
      settingsSub.className = 'mm-item-sub';
      settingsSub.textContent = rt.say('Themes, privacy, updates', 'Giao diện, riêng tư, cập nhật');
    }
    settingsBody.append(settingsTitle, settingsSub);
    const settingsShortcut = deps.getShortcutLabel ? deps.getShortcutLabel('open-settings') : 'Ctrl+,';
    if (settingsShortcut) {
      const kbd = doc.createElement('span');
      kbd.className = 'mm-kbd';
      kbd.textContent = settingsShortcut;
      settingsBtn.append(settingsBody, kbd);
    } else {
      settingsBtn.append(settingsBody);
    }
    settingsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeMenu(false);
      rt.invoke('menu_shortcut', { id: 'settings' }).catch(() => {});
    });
    menuEl.append(settingsBtn);

    if (deps.onOpenShortcuts) {
      const shortcutsBtn = doc.createElement('button');
      shortcutsBtn.type = 'button';
      shortcutsBtn.className = 'mm-item';
      shortcutsBtn.setAttribute('role', 'menuitem');
      shortcutsBtn.insertAdjacentHTML(
        'beforeend',
        '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" style="flex:none;color:var(--mm-muted)">' +
          '<rect x="1.5" y="3.5" width="13" height="9" rx="2" stroke="currentColor" stroke-width="1.4"/>' +
          '<path d="M4.2 6.5h1.2M7.4 6.5h1.2M10.6 6.5h1.2M4.8 9.5h6.4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>',
      );
      const shortcutsLabel = doc.createElement('span');
      shortcutsLabel.className = 'mm-item-body';
      shortcutsLabel.textContent = rt.say('Keyboard shortcuts', 'Phím tắt');
      const shortcutsShortcut = deps.getShortcutLabel ? deps.getShortcutLabel('shortcut-modal') : 'Ctrl+/';
      if (shortcutsShortcut) {
        const shortcutsKbd = doc.createElement('span');
        shortcutsKbd.className = 'mm-kbd';
        shortcutsKbd.textContent = shortcutsShortcut;
        shortcutsBtn.append(shortcutsLabel, shortcutsKbd);
      } else {
        shortcutsBtn.append(shortcutsLabel);
      }
      shortcutsBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        closeMenu(false);
        deps.onOpenShortcuts?.();
      });
      menuEl.append(shortcutsBtn);
    }

    const logoutBtn = doc.createElement('button');
    logoutBtn.type = 'button';
    logoutBtn.className = 'mm-item';
    logoutBtn.setAttribute('role', 'menuitem');
    logoutBtn.insertAdjacentHTML('beforeend', LOGOUT_ICON_SVG);
    const logoutLabel = doc.createElement('span');
    logoutLabel.className = 'mm-item-body';
    logoutLabel.textContent = rt.say('Log Out', 'Đăng xuất');
    logoutBtn.append(logoutLabel);
    logoutBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeMenu(false);
      win.__fmessLogOut?.();
    });
    menuEl.append(logoutBtn);

    restoreFocusAndScroll(prevFocus, prevScrollTop);
    syncCountdownTimer();
  };

  const handleEscapeKey = (event: KeyboardEvent): void => {
    event.preventDefault();
    event.stopPropagation();
    if (view === 'dnd-timer') {
      stepBackToMain('dnd');
    } else if (view === 'customize') {
      stepBackToMain();
    } else {
      closeMenu(true);
    }
  };

  const ensureMenu = (): HTMLElement => {
    if (menuEl?.isConnected) return menuEl;
    const el = doc.createElement('div');
    el.id = ID_ACCOUNT_MENU;
    el.setAttribute('role', 'menu');
    el.tabIndex = -1;
    el.setAttribute('aria-hidden', 'true');
    el.dataset.open = '0';
    el.addEventListener('keydown', (e) => {
      const targetEl = e.target as HTMLElement | null;
      const inInput = targetEl?.tagName === 'INPUT';
      if (e.key === 'Escape') {
        handleEscapeKey(e);
        return;
      }
      if (view === 'dnd-timer' && e.key === 'ArrowLeft' && !inInput) {
        e.preventDefault();
        stepBackToMain('dnd');
        return;
      }
      if (inInput) return;
      const items = getFocusable();
      if (!items.length) return;
      const idx = items.indexOf(doc.activeElement as HTMLElement);
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        items[(idx + 1 + items.length) % items.length]?.focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        items[(idx - 1 + items.length) % items.length]?.focus();
      } else if (e.key === 'Home') {
        e.preventDefault();
        items[0]?.focus();
      } else if (e.key === 'End') {
        e.preventDefault();
        items[items.length - 1]?.focus();
      }
    });
    (doc.body || doc.documentElement).append(el);
    menuEl = el;
    return el;
  };

  const openMenuAt = (x: number, y: number, anchor: HTMLElement | null = null, fromKeyboard = false): void => {
    if (menuOpen && anchor && anchor === lastAnchor) {
      closeMenu(true);
      return;
    }
    account = currentAccount() || account;
    lastAnchor = anchor;
    menuAnchorPos = { x, y };
    const el = ensureMenu();
    view = 'main';
    renderMenu();
    repositionMenu();
    el.setAttribute('aria-hidden', 'false');
    menuOpen = true;
    syncCountdownTimer();
    // Trigger layout before setting data-open so enter transition runs cleanly.
    void el.offsetWidth;
    el.dataset.open = '1';
    if (fromKeyboard) focusFirstMenuItem();
    else el.focus?.();
  };

  const syncMenu = (): void => {
    syncVisibleTogglesFromBridge();
    if (!menuOpen) return;
    if (view === 'dnd-timer' && doc.activeElement?.tagName === 'INPUT') return;
    renderMenu();
    repositionMenu();
  };

  doc.addEventListener(
    'keydown',
    (event) => {
      if (!menuOpen || event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        handleEscapeKey(event);
      }
    },
    true,
  );

  doc.addEventListener(
    'pointerdown',
    (event) => {
      if (!menuOpen || !menuEl) return;
      const target = event.target as Node | null;
      if (target && (menuEl.contains(target) || lastAnchor?.contains(target))) return;
      closeMenu(false);
    },
    true,
  );
  win.addEventListener('resize', () => closeMenu(false), { passive: true });
  win.addEventListener('blur', () => closeMenu(false));

  const openAccountMenu = (fromKeyboard = false): void => {
    const el = cachedButton?.isConnected ? cachedButton : doc.getElementById(ID_ACCOUNT);
    if (!el || !account) return;
    const box = el.getBoundingClientRect();
    const visible = box.width > 0 && box.height > 0;
    openMenuAt(visible ? box.left : 12, visible ? box.bottom + 6 : 52, el, fromKeyboard);
  };

  const syncButton = (force = false): void => {
    if (win.opener || doc.hidden || !deps.onChatsPage()) return;
    const connected = cachedButton?.isConnected ?? false;
    if (!force && connected && cachedButton?.parentElement?.isConnected) return;
    account = currentAccount() || account;
    if (!account) return;
    let button = connected ? cachedButton : doc.getElementById(ID_ACCOUNT);
    let header: Element | null =
      button?.isConnected && button.parentElement?.isConnected ? button.parentElement : null;
    if (!header) {
      header = doc.querySelector('a[href="/messages/new/"]');
      while (header && !header.querySelector('h1')) header = header.parentElement;
    }
    if (!header) return;
    if (!button) {
      button = doc.createElement('div');
      button.id = ID_ACCOUNT;
      button.setAttribute('role', 'button');
      button.tabIndex = 0;
      button.addEventListener('click', () => openAccountMenu(false));
      button.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        openAccountMenu(true);
      });
    }
    cachedButton = button;
    if (header.firstElementChild !== button) header.prepend(button);
    if (button.title !== account.name) {
      button.title = account.name;
      button.setAttribute('aria-label', account.name);
    }
    if (button.dataset.picture !== account.picture) {
      button.dataset.picture = account.picture;
      button.style.backgroundImage = account.picture ? `url("${account.picture}")` : '';
      button.textContent = account.picture ? '' : account.initial;
    }
    syncUpdateDot();
  };

  win.__fmessLogOut = () => {
    const form = doc.querySelector<HTMLFormElement>('form[action^="/logout.php"]');
    if (!form) return false;
    if (form.requestSubmit) form.requestSubmit();
    else form.submit();
    return true;
  };

  // Language-agnostic three-dot menu entry ("Messa settings" directly below
  // Messenger's native Preferences row) with clean teardown when closed or
  // when React reuses the [role="menu"] container.
  if (!win.opener) installThreeDotMenuEntry(rt);

  const toggleMenuFromKeyboard = (): void => {
    if (menuOpen) {
      closeMenu(true);
      return;
    }
    const el = cachedButton?.isConnected ? cachedButton : doc.getElementById(ID_ACCOUNT);
    if (el) {
      const box = el.getBoundingClientRect();
      if (box.width > 0 && box.height > 0) {
        openMenuAt(box.left, box.bottom + 6, el, true);
        return;
      }
    }
    openMenuAt(16, 56, null, true);
  };

  return {
    currentAccount,
    syncButton,
    syncMenu,
    openMenuAt,
    toggleMenuFromKeyboard,
    closeMenu: () => closeMenu(false),
  };
}

function isTopLeftChatsMenu(menu: Element, doc: Document): boolean {
  if (menu.id === ID_ACCOUNT_MENU) return false;
  const items = [...menu.querySelectorAll('[role="menuitem"]')].filter(
    (el) => !el.hasAttribute(ATTR_MESSA_ENTRY),
  );
  if (items.length < 4) return false;
  // Messenger's top-left three-dot menu puts Preferences as item 0 right above
  // a divider, separated from the rest of the menu.
  const first = items[0];
  const second = items[1];
  if (!first || !second) return false;
  const rect = menu.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return false;
  if (rect.left > Math.max(460, (doc.defaultView?.innerWidth || 1280) * 0.45)) return false;
  // Require a separator specifically between item 0 (Preferences) and item 1 so
  // left-sidebar chat-row `...` menus (which group 3+ items before their first
  // divider) never match.
  const separators = [...menu.querySelectorAll('[role="separator"], hr')];
  return separators.some(
    (sep) =>
      Boolean(first.compareDocumentPosition(sep) & Node.DOCUMENT_POSITION_FOLLOWING) &&
      Boolean(sep.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING),
  );
}

const RELEVANT_MENU_TARGET_SELECTOR = `[role="menu"], [role="main"], [role="log"], [${ATTR_LIST_PANE}], [role="grid"], [role="textbox"]`;
const MENU_TRIGGER_SELECTOR = `[aria-haspopup="menu"], [aria-haspopup="true"], [${ATTR_UI}="list-menu"]`;

function installThreeDotMenuEntry(rt: Runtime): void {
  const { doc } = rt;
  let injectedNodes = new Set<HTMLElement>();
  let syncing = false;

  const hasDisconnectedInjected = (): boolean => {
    for (const node of injectedNodes) {
      if (!node.isConnected) return true;
    }
    return false;
  };

  const cleanupStale = (): void => {
    if (injectedNodes.size === 0) return;
    for (const node of [...injectedNodes]) {
      const menu = node.closest('[role="menu"]');
      if (!node.isConnected || !menu || !isTopLeftChatsMenu(menu, doc)) {
        node.remove();
        injectedNodes.delete(node);
      }
    }
  };

  const syncMenus = (): void => {
    if (syncing) return;
    syncing = true;
    try {
      cleanupStale();
      const menus = doc.querySelectorAll('[role="menu"]');
      for (const menu of menus) {
        if (!isTopLeftChatsMenu(menu, doc)) continue;
        if (menu.querySelector(`[${ATTR_MESSA_ENTRY}="1"]`)) continue;
        const first = [...menu.querySelectorAll('[role="menuitem"]')].find(
          (el) => !el.hasAttribute(ATTR_MESSA_ENTRY),
        );
        if (!first || !first.parentElement) continue;
        const entry = doc.createElement('button');
        entry.type = 'button';
        entry.setAttribute('role', 'menuitem');
        entry.setAttribute(ATTR_MESSA_ENTRY, '1');
        // Align horizontally with Messenger's native Preferences row so the icon column stays flush.
        const firstStyle = rt.win.getComputedStyle?.(first);
        if (firstStyle) {
          const padL = parseFloat(firstStyle.paddingLeft) || 0;
          const padR = parseFloat(firstStyle.paddingRight) || 0;
          const marL = parseFloat(firstStyle.marginLeft) || 0;
          const marR = parseFloat(firstStyle.marginRight) || 0;
          if (marL || marR) {
            entry.style.marginLeft = `${marL}px`;
            entry.style.marginRight = `${marR}px`;
            entry.style.width = `calc(100% - ${marL + marR}px)`;
          }
          if (padL >= 8) entry.style.paddingLeft = `${padL}px`;
          if (padR >= 8) entry.style.paddingRight = `${padR}px`;
        }
        entry.insertAdjacentHTML('beforeend', makeMessaMarkSvg('mm_3dot', 18));
        const label = doc.createElement('span');
        label.className = 'mm-entry-label';
        label.textContent = rt.say('Messa settings', 'Cài đặt Messa');
        const kbd = doc.createElement('span');
        kbd.className = 'mm-entry-kbd';
        kbd.textContent = 'Ctrl+,';
        entry.append(label, kbd);
        entry.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          entry.remove();
          injectedNodes.delete(entry);
          doc.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          rt.invoke('menu_shortcut', { id: 'settings' }).catch(() => {});
        });
        first.insertAdjacentElement('afterend', entry);
        injectedNodes.add(entry);
      }
    } finally {
      syncing = false;
    }
  };

  const shouldSyncForMutations = (mutations: MutationRecord[]): boolean => {
    if (injectedNodes.size > 0 && hasDisconnectedInjected()) return true;
    let lastTarget: Node | null = null;
    let lastTargetExcluded = false;
    for (const m of mutations) {
      if (m.target !== lastTarget) {
        lastTarget = m.target;
        const targetEl = m.target.nodeType === 1 ? (m.target as Element) : m.target.parentElement;
        const hit = targetEl?.closest?.(RELEVANT_MENU_TARGET_SELECTOR) ?? null;
        if (hit) {
          if (hit.getAttribute?.('role') === 'menu' && hit.id !== ID_ACCOUNT_MENU) {
            return true;
          }
          lastTargetExcluded = true;
        } else {
          lastTargetExcluded = false;
        }
      }
      if (lastTargetExcluded || m.addedNodes.length === 0) continue;
      for (const node of m.addedNodes) {
        if (node.nodeType !== 1) continue;
        const el = node as Element;
        if (el.id === ID_ACCOUNT_MENU) continue;
        if (el.getAttribute?.('role') === 'menu') return true;
        const hasChildren =
          typeof el.childElementCount === 'number'
            ? el.childElementCount > 0
            : Boolean(el.children && el.children.length > 0);
        if (hasChildren && el.querySelector?.('[role="menu"]')) return true;
      }
    }
    return false;
  };

  rt.withRoot((root) => {
    let scheduled = false;
    const schedule = (): void => {
      if (scheduled) return;
      scheduled = true;
      rt.setTimeout(() => {
        scheduled = false;
        syncMenus();
      }, 0);
    };
    const observer = new MutationObserver((mutations) => {
      if (shouldSyncForMutations(mutations)) schedule();
    });
    observer.observe(root, { childList: true, subtree: true });
    doc.addEventListener(
      'click',
      (e) => {
        if (injectedNodes.size > 0) {
          schedule();
          return;
        }
        const target = e.target as Element | null;
        if (target?.closest?.(MENU_TRIGGER_SELECTOR)) schedule();
      },
      { passive: true, capture: true },
    );
    doc.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape' && injectedNodes.size > 0) schedule();
      },
      { passive: true },
    );
  });
}
