import { int64Key, type Runtime } from '../runtime.ts';
import { CSS_AVATAR, ID_ACCOUNT } from '../theme/contract.ts';

export interface AccountInfo {
  name: string;
  initial: string;
  picture: string;
}

export interface AccountDeps {
  onChatsPage: () => boolean;
  setAccountName: (name: string) => void;
}

export interface AccountHandle {
  currentAccount: () => AccountInfo | null;
  syncButton: (force?: boolean) => void;
}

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
  const openAccountMenu = (): void => {
    const el = cachedButton?.isConnected ? cachedButton : doc.getElementById(ID_ACCOUNT);
    if (!el || !account) return;
    const box = el.getBoundingClientRect();
    rt.invoke('show_account_menu', { name: account.name, x: box.left, y: box.bottom + 4 }).catch(() => {});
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

  return { currentAccount, syncButton };
}
