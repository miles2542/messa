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
}

export interface AccountHandle {
  currentAccount: () => AccountInfo | null;
  syncButton: (force?: boolean) => void;
  openMenuAt: (x: number, y: number, anchor?: HTMLElement | null) => void;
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

const MESSA_MARK_SVG =
  '<svg width="18" height="18" viewBox="0 0 64 64" aria-hidden="true" style="flex:none;display:block">' +
  '<defs><linearGradient id="mm-bg" x1="8" y1="6" x2="56" y2="58" gradientUnits="userSpaceOnUse">' +
  '<stop offset="0%" stop-color="#38BDF8"/><stop offset="48%" stop-color="#4F46E5"/><stop offset="100%" stop-color="#4C1D95"/>' +
  '</linearGradient></defs>' +
  '<path d="M32 6C16.5 6 4 17 4 30.5c0 7.7 4 14.5 10.3 19V58l9.4-5.2c2.6.7 5.4 1.1 8.3 1.1 15.5 0 28-11 28-24.4S47.5 6 32 6Z" fill="url(#mm-bg)"/>' +
  '<path d="M18 35.5c5.8-6.6 10.8-9.8 14.5-6.2 2.4 2.3 5.2 3.1 13.5-2.8-5.5 7.4-10.8 10.8-14.8 7-2.6-2.5-5.3-3.1-13.2 2Z" fill="#ECFEFF" fill-opacity="0.95"/>' +
  '</svg>';

const LOGOUT_ICON_SVG =
  '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:none">' +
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
    #${ID_ACCOUNT_MENU}[data-open="1"] {
      opacity: 1;
      transform: translateY(0) scale(1);
      transition: opacity 170ms var(--mm-ease), transform 170ms var(--mm-ease);
      pointer-events: auto;
    }
    .mm-zone-head {
      padding: 8px 10px 7px;
      font-size: 13.5px;
      font-weight: 650;
      color: var(--mm-text);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .mm-sep {
      height: 1px;
      margin: 5px 6px;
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
      font-weight: 650;
      letter-spacing: 0.05em;
      text-transform: uppercase;
      color: var(--mm-muted);
    }
    .mm-cust-btn {
      padding: 2px 6px;
      border: none;
      border-radius: 5px;
      background: transparent;
      color: var(--mm-muted);
      font: inherit;
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
    }
    .mm-cust-btn:hover, .mm-cust-btn:focus-visible {
      background: var(--mm-hover);
      color: var(--mm-text);
      outline: none;
    }
    .mm-item {
      display: flex;
      align-items: center;
      gap: 10px;
      width: 100%;
      min-height: 36px;
      padding: 6px 10px;
      border: none;
      border-radius: 8px;
      background: transparent;
      color: var(--mm-text);
      font: inherit;
      font-size: 13.5px;
      font-weight: 500;
      text-align: left;
      cursor: pointer;
      transition: background-color 90ms ease-out;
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
      font-size: 11.5px;
      font-weight: 400;
      color: var(--mm-muted);
      line-height: 1.25;
      margin-top: 1px;
    }
    .mm-kbd {
      font-size: 11.5px;
      font-weight: 450;
      color: var(--mm-muted);
      flex: none;
      font-variant-numeric: tabular-nums;
    }
    .mm-switch {
      position: relative;
      width: 34px;
      height: 20px;
      border-radius: 99px;
      background: var(--mm-off);
      flex: none;
      transition: background-color 140ms var(--mm-ease);
    }
    .mm-switch::after {
      content: "";
      position: absolute;
      top: 2px;
      left: 2px;
      width: 16px;
      height: 16px;
      border-radius: 50%;
      background: #ffffff;
      box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
      transition: transform 150ms var(--mm-ease);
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
    menuEl ? [...menuEl.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemcheckbox"], .mm-cust-btn')] : [];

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

    const name = account?.name || currentAccount()?.name || 'Messa';
    const header = doc.createElement('div');
    header.className = 'mm-zone-head';
    header.textContent = name;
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
        getFocusable()[0]?.focus();
      });
      microRow.append(micro, custBtn);
      menuEl.append(microRow);

      if (customizing) {
        for (const def of ALL_TOGGLES) {
          const shown = visibleToggles.includes(def.id);
          const item = doc.createElement('button');
          item.type = 'button';
          item.className = 'mm-item';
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
    settingsBtn.insertAdjacentHTML('beforeend', MESSA_MARK_SVG);
    const settingsBody = doc.createElement('span');
    settingsBody.className = 'mm-item-body';
    const settingsTitle = doc.createElement('span');
    settingsTitle.textContent = rt.say('Messa settings', 'Cài đặt Messa');
    const settingsSub = doc.createElement('span');
    settingsSub.className = 'mm-item-sub';
    settingsSub.textContent = rt.say('Themes, privacy, updates', 'Giao diện, riêng tư, cập nhật');
    settingsBody.append(settingsTitle, settingsSub);
    const kbd = doc.createElement('span');
    kbd.className = 'mm-kbd';
    kbd.textContent = 'Ctrl+,';
    settingsBtn.append(settingsBody, kbd);
    settingsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeMenu(false);
      rt.invoke('menu_shortcut', { id: 'settings' }).catch(() => {});
    });
    menuEl.append(settingsBtn);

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

  const openMenuAt = (x: number, y: number, anchor: HTMLElement | null = null): void => {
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
    getFocusable()[0]?.focus();
  };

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

  const openAccountMenu = (): void => {
    const el = cachedButton?.isConnected ? cachedButton : doc.getElementById(ID_ACCOUNT);
    if (!el || !account) return;
    const box = el.getBoundingClientRect();
    openMenuAt(box.left, box.bottom + 6, el);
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
      button.addEventListener('click', openAccountMenu);
      button.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        openAccountMenu();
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

  return { currentAccount, syncButton, openMenuAt, closeMenu: () => closeMenu(false) };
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
  if (!first) return false;
  const rect = menu.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return false;
  if (rect.left > Math.max(460, (doc.defaultView?.innerWidth || 1280) * 0.45)) return false;
  const hasDividerAfterFirst =
    Boolean(first.nextElementSibling?.matches('[role="separator"], hr')) ||
    Boolean(first.parentElement?.nextElementSibling?.matches('[role="separator"], hr'));
  const hasSeparators = menu.querySelectorAll('[role="separator"], hr').length >= 1;
  return hasDividerAfterFirst || hasSeparators;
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
        entry.insertAdjacentHTML('beforeend', MESSA_MARK_SVG);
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
