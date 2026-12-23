import { int64Key, type Runtime } from '../runtime.ts';
import { CSS_AVATAR, ID_ACCOUNT } from '../theme/contract.ts';

export interface AccountInfo {
  name: string;
  initial: string;
  picture: string;
}

export interface QuickToggleBridge {
  getRedactMode: () => boolean;
  getBlockTyping: () => boolean;
  getHideAvatars: () => boolean;
  getSoundsOn: () => boolean | undefined;
  setSetting: (key: 'redactMode' | 'blockTyping' | 'hideAvatars', value: boolean) => void;
  setSoundsOn: (value: boolean) => void;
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
  openMenuAt: (x: number, y: number, anchor?: HTMLElement | null) => void;
  toggleMenuFromKeyboard: () => void;
  closeMenu: () => void;
}

type ToggleId = 'redactMode' | 'soundsOn' | 'blockTyping' | 'hideAvatars';

interface ToggleDef {
  id: ToggleId;
  en: string;
  vi: string;
}

const QUICK_TOGGLES_STORAGE_KEY = 'messa.quickToggles';
const DEFAULT_TOGGLES: ToggleId[] = ['redactMode', 'soundsOn', 'blockTyping'];
const ALL_TOGGLES: ToggleDef[] = [
  { id: 'redactMode', en: 'Redact Mode', vi: 'Che thông tin nhạy cảm' },
  { id: 'soundsOn', en: 'Notification sounds', vi: 'Âm thanh thông báo' },
  { id: 'blockTyping', en: 'Block Typing', vi: 'Ẩn trạng thái đang nhập' },
  { id: 'hideAvatars', en: 'Hide avatars', vi: 'Ẩn ảnh đại diện' },
];

const ID_ACCOUNT_MENU = 'fmess-account-menu';
const ATTR_MESSA_ENTRY = 'data-fmess-messa-entry';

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

const TOGGLE_ICONS: Record<ToggleId, string> = {
  redactMode:
    '<svg class="mm-ico" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M3 3l18 18"/><path d="M10.6 10.6a2 2 0 0 0 2.8 2.8"/><path d="M9.9 5.1A10.4 10.4 0 0 1 12 5c6 0 9.5 7 9.5 7a16.8 16.8 0 0 1-3.2 4.3"/><path d="M6.6 6.6C4 8.4 2.5 12 2.5 12S6 19 12 19a9.6 9.6 0 0 0 4.4-1"/></svg>',
  soundsOn:
    '<svg class="mm-ico" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/></svg>',
  blockTyping:
    '<svg class="mm-ico" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<rect x="3" y="6" width="18" height="12" rx="6"/><circle cx="8.5" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="15.5" cy="12" r="1" fill="currentColor" stroke="none"/></svg>',
  hideAvatars:
    '<svg class="mm-ico" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="12" cy="8" r="4"/><path d="M5 20a7 7 0 0 1 14 0"/><path d="M3 3l18 18"/></svg>',
};

const LOGOUT_ICON_SVG =
  '<svg class="mm-ico" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>' +
  '</svg>';

const CHECK_ICON_SVG =
  '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M2 6.5 4.8 9 10 3"/></svg>';

function readVisibleToggleIds(): ToggleId[] {
  try {
    const raw = localStorage.getItem(QUICK_TOGGLES_STORAGE_KEY);
    if (!raw) return [...DEFAULT_TOGGLES];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_TOGGLES];
    const valid = parsed.filter((id): id is ToggleId => ALL_TOGGLES.some((t) => t.id === id));
    return valid.length ? valid : [...DEFAULT_TOGGLES];
  } catch {
    return [...DEFAULT_TOGGLES];
  }
}

function writeVisibleToggleIds(ids: ToggleId[]): void {
  try {
    localStorage.setItem(QUICK_TOGGLES_STORAGE_KEY, JSON.stringify(ids));
  } catch {}
}

function isDarkMode(doc: Document, win: Window): boolean {
  if (doc.documentElement.hasAttribute('data-fmess-dark')) return true;
  if (doc.documentElement.classList.contains('__fb-dark-mode')) return true;
  if (doc.body?.classList.contains('__fb-dark-mode')) return true;
  return Boolean(win.matchMedia?.('(prefers-color-scheme: dark)').matches);
}

/**
 * Installs the top-left account avatar button, the in-DOM quick-toggle account
 * popover, and the language-agnostic `Messa settings` entry in Messenger's
 * top-left three-dot menu.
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
      --mm-text: #050505;
      --mm-muted: #65676b;
      --mm-sep: rgba(5, 5, 5, 0.08);
      --mm-hover: rgba(5, 5, 5, 0.05);
      --mm-accent: #4f46e5;
      --mm-off: #cfd4e0;
      --mm-shadow: 0 12px 32px rgba(0, 0, 0, 0.16), 0 2px 6px rgba(0, 0, 0, 0.08);
      --mm-ease: cubic-bezier(0.23, 1, 0.32, 1);
      position: fixed;
      z-index: 2147483000;
      width: 276px;
      padding: 6px;
      border-radius: 12px;
      background: var(--mm-bg);
      color: var(--mm-text);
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
      --mm-text: #e4e6eb;
      --mm-muted: #b0b3b8;
      --mm-sep: rgba(255, 255, 255, 0.1);
      --mm-hover: rgba(255, 255, 255, 0.08);
      --mm-accent: #6366f1;
      --mm-off: #4e4f50;
      --mm-shadow: 0 14px 36px rgba(0, 0, 0, 0.5), 0 2px 8px rgba(0, 0, 0, 0.3);
    }
    #${ID_ACCOUNT_MENU}:focus { outline: none; }
    #${ID_ACCOUNT_MENU}[data-open="1"] {
      opacity: 1;
      transform: translateY(0) scale(1);
      transition: opacity 170ms var(--mm-ease), transform 170ms var(--mm-ease);
      pointer-events: auto;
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
      color: var(--mm-accent);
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
      font-weight: 400;
      color: var(--mm-muted);
      line-height: 1.25;
      margin-top: 1px;
    }
    .mm-item-sub-update {
      color: var(--mm-accent);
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
    .mm-item[aria-checked="true"] .mm-switch { background: var(--mm-accent); }
    .mm-item[aria-checked="true"] .mm-switch::after { transform: translateX(14px); }
    .mm-check-box {
      width: 16px;
      height: 16px;
      border-radius: 4px;
      border: 1.5px solid var(--mm-muted);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: #ffffff;
      flex: none;
    }
    .mm-check-box[data-on="1"] {
      background: var(--mm-accent);
      border-color: var(--mm-accent);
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
    html[data-fmess-motion="off"] #${ID_ACCOUNT_MENU} * { transition-duration: 0.01ms !important; }
    @media (prefers-reduced-motion: reduce) {
      html:not([data-fmess-motion="on"]) #${ID_ACCOUNT_MENU},
      html:not([data-fmess-motion="on"]) #${ID_ACCOUNT_MENU} * { transition-duration: 0.01ms !important; }
    }
  `;
  rt.withRoot((root) => root.append(accountStyle));

  let contactPicture: string | null = null;
  const readContactPicture = async (): Promise<void> => {
    const me = rt.currentUserId();
    if (!me) return;
    await rt.loadModules(['LSDatabaseSingleton']);
    const db = await win.require?.('LSDatabaseSingleton').LSDatabaseSingleton;
    contactPicture = (await db.tables.contacts.get(int64Key(me)))?.profilePictureUrl || contactPicture;
    const root = doc.documentElement;
    if (contactPicture) root.style.setProperty(CSS_AVATAR, `url("${contactPicture}")`);
    deps.setAccountName(win.require?.('CurrentUserInitialData')?.NAME || '');
    syncButton(true);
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
    rt.setInterval(() => readContactPicture().catch(() => {}), 10 * 60 * 1000);
  }

  let account: AccountInfo | null = null;
  let cachedButton: HTMLElement | null = null;
  let menuEl: HTMLElement | null = null;
  let menuOpen = false;
  let lastAnchor: HTMLElement | null = null;
  let customizing = false;
  let visibleToggles: ToggleId[] = readVisibleToggleIds();
  let updateAvailableVersion: string | null = null;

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

  const toggleState = (id: ToggleId): boolean => {
    const q = deps.quickToggles;
    if (!q) return false;
    if (id === 'redactMode') return q.getRedactMode();
    if (id === 'blockTyping') return q.getBlockTyping();
    if (id === 'hideAvatars') return q.getHideAvatars();
    return Boolean(q.getSoundsOn() ?? true);
  };

  const applyToggle = (id: ToggleId, next: boolean): void => {
    const q = deps.quickToggles;
    if (!q) return;
    if (id === 'soundsOn') q.setSoundsOn(next);
    else q.setSetting(id, next);
  };

  const getFocusable = (): HTMLElement[] =>
    menuEl
      ? [...menuEl.querySelectorAll<HTMLElement>('.mm-cust-btn, [role="menuitemcheckbox"], [role="menuitem"]')]
      : [];

  const focusFirstMenuItem = (): void => {
    const first = menuEl?.querySelector<HTMLElement>('[role="menuitemcheckbox"], [role="menuitem"]');
    (first ?? getFocusable()[0])?.focus();
  };

  const closeMenu = (returnFocus = false): void => {
    if (!menuOpen) return;
    menuOpen = false;
    customizing = false;
    if (menuEl) {
      menuEl.dataset.open = '0';
      menuEl.setAttribute('aria-hidden', 'true');
    }
    const anchor = lastAnchor;
    lastAnchor = null;
    if (returnFocus && anchor?.isConnected) anchor.focus();
  };

  const renderMenu = (): void => {
    if (!menuEl) return;
    menuEl.dataset.dark = isDarkMode(doc, win) ? '1' : '0';
    menuEl.replaceChildren();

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
      custBtn.textContent = customizing ? rt.say('Done', 'Xong') : rt.say('Customize', 'Tùy chỉnh');
      custBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        customizing = !customizing;
        renderMenu();
        focusFirstMenuItem();
      });
      microRow.append(micro, custBtn);
      menuEl.append(microRow);

      if (customizing) {
        for (const def of ALL_TOGGLES) {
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
            writeVisibleToggleIds(visibleToggles);
            renderMenu();
            menuEl?.querySelector<HTMLElement>(`[data-toggle-id="${def.id}"]`)?.focus();
          });
          menuEl.append(item);
        }
      } else {
        for (const id of visibleToggles) {
          const def = ALL_TOGGLES.find((t) => t.id === id);
          if (!def) continue;
          const on = toggleState(id);
          const item = doc.createElement('button');
          item.type = 'button';
          item.className = 'mm-item';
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
            applyToggle(id, next);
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
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeMenu(true);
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
    const el = ensureMenu();
    customizing = false;
    renderMenu();
    const menuW = 276;
    const left = Math.max(8, Math.min((win.innerWidth || 1024) - menuW - 8, x));
    const top = Math.max(8, Math.min((win.innerHeight || 720) - 280, y));
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    el.setAttribute('aria-hidden', 'false');
    menuOpen = true;
    // Trigger layout before setting data-open so enter transition runs cleanly.
    void el.offsetWidth;
    el.dataset.open = '1';
    if (fromKeyboard) focusFirstMenuItem();
    else el.focus?.();
  };

  doc.addEventListener(
    'keydown',
    (event) => {
      if (!menuOpen || event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeMenu(true);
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

  return { currentAccount, syncButton, openMenuAt, toggleMenuFromKeyboard, closeMenu: () => closeMenu(false) };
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

function installThreeDotMenuEntry(rt: Runtime): void {
  const { doc } = rt;
  let injectedNodes = new Set<HTMLElement>();
  let syncing = false;

  const cleanupStale = (): void => {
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
    const observer = new MutationObserver(schedule);
    observer.observe(root, { childList: true, subtree: true });
    doc.addEventListener('click', schedule, { passive: true, capture: true });
    doc.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') schedule();
    }, { passive: true });
  });
}
