import { chatLinks, fieldWithCursor, findComposerTextbox, isVisible } from '../dom/queries.ts';
import type { Runtime } from '../runtime.ts';
import { ATTR_UI, ATTR_UNREAD } from '../theme/contract.ts';
import { extractThreadKey } from './mru-switcher.ts';
import { createShortcutStore, type ShortcutActionId, type ShortcutBindingStore } from './shortcut-registry.ts';

export type ComposerActionMark = 'voice-clip' | 'attach' | 'sticker' | 'gif' | 'emoji';

export interface ShortcutsDeps {
  onChatsPage: () => boolean;
  isViewerOpen: () => boolean;
  store?: ShortcutBindingStore;
  isModalOpen?: () => boolean;
  onMruTab?: (event: KeyboardEvent) => boolean;
  onToggleSidebar?: () => void;
  onBeforeSearch?: () => boolean;
  onFocusComposer?: () => boolean;
  onViewerZoom?: (dir: 'in' | 'out' | 'reset') => void;
  onToggleAccountMenu?: () => void;
  onToggleRedact?: () => void;
  onToggleSounds?: () => void;
  onToggleShortcutModal?: () => void;
  getUnreadLinks?: (links: HTMLAnchorElement[]) => Promise<HTMLAnchorElement[]> | HTMLAnchorElement[];
}

export interface ShortcutsHandle {
  search: () => void;
  newMessage: () => void;
  openChat: (index: number) => void;
  moveChat: (step: number) => void;
  toggleSidebar: () => void;
  moveUnreadChat: (step: number) => void;
  focusComposer: () => boolean;
  toggleChatInfo: () => boolean;
  searchInChat: () => void;
  muteCurrentChat: () => void;
  triggerComposerAction: (mark: ComposerActionMark) => boolean;
}

const MENU_ACTION_ID: Partial<Record<ShortcutActionId, string>> = {
  'open-settings': 'settings',
  'open-chats': 'messages',
  'nav-back': 'back',
  'nav-forward': 'forward',
  reload: 'reload',
  fullscreen: 'toggle-fullscreen',
  'zoom-in': 'zoom-in',
  'zoom-out': 'zoom-out',
  'zoom-reset': 'zoom-reset',
};

const COMPOSER_ACTION_MARK: Partial<Record<ShortcutActionId, ComposerActionMark>> = {
  'voice-clip': 'voice-clip',
  'attach-file': 'attach',
  'sticker-picker': 'sticker',
  'gif-picker': 'gif',
  'emoji-picker': 'emoji',
};

/**
 * Language-agnostically locates Messenger's Search or Mute quick-action button
 * inside the right-hand Details pane (`[data-fmess-ui="details"]`).
 */
export function findDetailsActionButton(
  details: Element | null | undefined,
  kind: 'search' | 'mute',
): HTMLElement | null {
  if (!details) return null;
  const buttons = [...details.querySelectorAll<HTMLElement>('[role="button"]')].filter(isVisible);
  if (!buttons.length) return null;

  // Group compact top quick-action icon buttons (Profile / Mute / Search) by shared vertical band.
  const detailsTop = details.getBoundingClientRect().top;
  const quickIcons = buttons.filter((btn) => {
    const r = btn.getBoundingClientRect();
    return (
      btn.querySelector('svg') !== null &&
      r.width >= 28 &&
      r.width <= 72 &&
      r.height >= 28 &&
      r.height <= 72 &&
      r.top - detailsTop < 360
    );
  });

  // Find the first horizontal row of >= 2 quick-action buttons.
  const rows: HTMLElement[][] = [];
  for (const btn of quickIcons) {
    const top = btn.getBoundingClientRect().top;
    const row = rows.find((group) => Math.abs(group[0]!.getBoundingClientRect().top - top) < 16);
    if (row) row.push(btn);
    else rows.push([btn]);
  }
  const actionRow = rows.find((group) => group.length >= 2);
  if (actionRow) {
    actionRow.sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
    // Messenger orders quick actions: [Profile?, Mute, Search].
    if (kind === 'search') return actionRow.at(-1) ?? null;
    return actionRow.length >= 2 ? actionRow[actionRow.length - 2] ?? null : null;
  }

  return null;
}

export function installShortcuts(rt: Runtime, deps: ShortcutsDeps): ShortcutsHandle {
  const { win, doc, loc } = rt;
  const store = deps.store ?? createShortcutStore();

  const waitForElement = <T extends Element>(
    find: () => T | null,
    timeoutMs: number,
    onFound: (el: T) => void,
  ): void => {
    const immediate = find();
    if (immediate) {
      onFound(immediate);
      return;
    }
    const deadline = Date.now() + timeoutMs;
    const poll = (): void => {
      const el = find();
      if (el) {
        onFound(el);
        return;
      }
      if (Date.now() < deadline) rt.setTimeout(poll, 45);
    };
    rt.setTimeout(poll, 45);
  };

  const ensureDetailsOpen = (then: (details: Element) => void): void => {
    const existing = doc.querySelector(`[${ATTR_UI}="details"]`);
    if (existing && isVisible(existing)) {
      then(existing);
      return;
    }
    const infoBtn = doc.querySelector<HTMLElement>(`[${ATTR_UI}="info"]`);
    if (!infoBtn || !isVisible(infoBtn)) return;
    infoBtn.click();
    waitForElement(
      () => {
        const el = doc.querySelector(`[${ATTR_UI}="details"]`);
        return el && isVisible(el) ? el : null;
      },
      700,
      then,
    );
  };

  const defaultFocusComposer = (): boolean => {
    const textbox = findComposerTextbox(doc);
    if (!textbox || !isVisible(textbox)) return false;
    try {
      textbox.focus({ preventScroll: true });
    } catch {
      textbox.focus();
    }
    return true;
  };

  const shortcuts: ShortcutsHandle = {
    search() {
      const expanded = deps.onBeforeSearch?.() ?? false;
      const focusInput = (): boolean => {
        const inputs = [...doc.querySelectorAll<HTMLInputElement>('input[type="search"]')];
        const input = inputs.find(isVisible) ?? inputs.find((el) => el.closest('[role="navigation"]'));
        if (!input) return false;
        input.focus();
        input.select();
        return true;
      };
      if (!focusInput() && expanded) {
        rt.requestAnimationFrame(() => {
          focusInput();
        });
      }
    },
    newMessage() {
      doc.querySelector<HTMLElement>('a[href="/messages/new/"]')?.click();
    },
    openChat(index: number) {
      chatLinks(doc)[index]?.click();
    },
    moveChat(step: number) {
      const links = chatLinks(doc);
      if (!links.length) return;
      const activeKey = extractThreadKey(loc.pathname);
      const current = links.findIndex((link) => {
        if (activeKey) return extractThreadKey(link.href) === activeKey;
        try {
          return new URL(link.href).pathname === loc.pathname;
        } catch {
          return false;
        }
      });
      const target = current < 0 ? (step > 0 ? 0 : links.length - 1) : Math.max(0, Math.min(links.length - 1, current + step));
      links[target]?.click();
    },
    moveUnreadChat(step: number) {
      const links = chatLinks(doc);
      if (!links.length) return;
      const pick = (unread: HTMLAnchorElement[]): void => {
        if (!unread.length) return;
        const activeKey = extractThreadKey(loc.pathname);
        const currentIdx = links.findIndex((link) =>
          activeKey ? extractThreadKey(link.href) === activeKey : false,
        );
        const unreadSet = new Set(unread);
        const ordered = links.map((link, idx) => ({ link, idx })).filter((item) => unreadSet.has(item.link));
        if (!ordered.length) return;
        if (step > 0) {
          const next = ordered.find((item) => item.idx > currentIdx) ?? ordered[0];
          next?.link.click();
        } else {
          const prev = [...ordered].reverse().find((item) => item.idx < currentIdx) ?? ordered.at(-1);
          prev?.link.click();
        }
      };
      const resolved = deps.getUnreadLinks
        ? deps.getUnreadLinks(links)
        : links.filter((link) => Boolean(link.closest(`[${ATTR_UNREAD}]`) || link.hasAttribute(ATTR_UNREAD)));
      if (Array.isArray(resolved)) pick(resolved);
      else resolved.then(pick).catch(() => {});
    },
    focusComposer() {
      return deps.onFocusComposer ? deps.onFocusComposer() : defaultFocusComposer();
    },
    toggleChatInfo() {
      const infoBtn = doc.querySelector<HTMLElement>(`[${ATTR_UI}="info"]`);
      if (!infoBtn || !isVisible(infoBtn)) return false;
      infoBtn.click();
      return true;
    },
    searchInChat() {
      const focusDetailsInput = (details: Element): boolean => {
        const input = [...details.querySelectorAll<HTMLInputElement>('input[type="search"], input[type="text"], input:not([type])')].find(
          isVisible,
        );
        if (!input) return false;
        input.focus();
        input.select?.();
        return true;
      };
      ensureDetailsOpen((details) => {
        if (focusDetailsInput(details)) return;
        const btn = findDetailsActionButton(details, 'search');
        if (!btn) return;
        btn.click();
        waitForElement(
          () => {
            const currentDetails = doc.querySelector(`[${ATTR_UI}="details"]`) ?? details;
            return (
              [...currentDetails.querySelectorAll<HTMLInputElement>('input[type="search"], input[type="text"], input:not([type])')].find(
                isVisible,
              ) ?? null
            );
          },
          600,
          (input) => {
            input.focus();
            input.select?.();
          },
        );
      });
    },
    toggleSidebar() {
      deps.onToggleSidebar?.();
    },
    muteCurrentChat() {
      ensureDetailsOpen((details) => {
        const btn = findDetailsActionButton(details, 'mute');
        btn?.click();
      });
    },
    triggerComposerAction(mark: ComposerActionMark) {
      const btn = [...doc.querySelectorAll<HTMLElement>(`[${ATTR_UI}="${mark}"]`)].find(isVisible);
      if (!btn) return false;
      btn.click();
      return true;
    },
    toggleSidebar() {
      deps.onToggleSidebar?.();
    },
  };

  win.__fmessShortcut = (name: string, arg?: number) => {
    if (!deps.onChatsPage()) return undefined;
    const handler = (shortcuts as unknown as Record<string, ((value?: number) => unknown) | undefined>)[name];
    return handler?.(arg);
  };

  const isLiveOverlay = (el: Element): boolean => {
    if (el.closest('#fmess-shortcut-modal[data-open="0"]')) return false;
    return isVisible(el);
  };

  const hasVisibleOverlay = (): boolean =>
    [...doc.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')].some(
      isLiveOverlay,
    ) || Boolean(doc.querySelector('#fmess-account-menu[data-open="1"], #fmess-mru-switcher[data-open="1"]'));

  const findComposer = (startTextbox?: HTMLElement): { region: Element; textbox: HTMLElement } | null => {
    const boxes = startTextbox
      ? [startTextbox]
      : [...doc.querySelectorAll<HTMLElement>('[role="main"] [role="textbox"][contenteditable="true"]')].filter(isVisible);
    for (const textbox of boxes) {
      const main = textbox.closest('[role="main"]');
      if (!main) continue;
      const region = textbox.closest('[role="region"]');
      const log = main.querySelector('[role="log"]');
      if (region && main.contains(region) && (!log || !region.contains(log))) return { region, textbox };
    }
    return null;
  };

  const canRestoreFocus = (active: Element | null, container: Element | null): boolean =>
    !active ||
    active === doc.body ||
    active === doc.documentElement ||
    Boolean(container?.contains(active)) ||
    Boolean(
      active.closest?.('[role="main"]') &&
        active.matches?.('[data-scope="messages_table"], [role="row"], [role="gridcell"], [role="grid"], [role="log"]'),
    );

  let stopPickerFocusGuard: (() => void) | null = null;

  win.addEventListener(
    'keydown',
    (event) => {
      if (
        event.key !== 'Escape' ||
        !event.isTrusted ||
        event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        event.shiftKey ||
        event.repeat ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.defaultPrevented
      ) {
        return;
      }
      if (deps.isViewerOpen() || deps.isModalOpen?.()) return;
      if (hasVisibleOverlay()) {
        const composer = findComposer();
        const trigger = composer?.region.querySelector('[role="button"][aria-expanded="true"]');
        if (trigger && composer && typeof rt.requestAnimationFrame === 'function') {
          const { textbox } = composer;
          const openActive = doc.activeElement;
          const fromOverlay = Boolean(openActive?.closest?.('[role="dialog"], [role="menu"]'));
          stopPickerFocusGuard?.();
          const deadline = Date.now() + 250;
          let rafId = 0;
          let timer: ReturnType<typeof rt.setTimeout> | 0 = 0;
          let stopped = false;
          let watchingBounce = false;
          const stop = () => {
            if (stopped) return;
            stopped = true;
            if (rafId) rt.cancelAnimationFrame(rafId);
            rafId = 0;
            rt.clearTimeout(timer);
            win.removeEventListener('focusin', onFocusIn, true);
            win.removeEventListener('pointerdown', stop, true);
            win.removeEventListener('keydown', onKeyDown, true);
            if (stopPickerFocusGuard === stop) stopPickerFocusGuard = null;
          };
          const onKeyDown = (e: KeyboardEvent) => {
            if (watchingBounce || e.key !== 'Escape') stop();
          };
          const onFocusIn = (e: FocusEvent) => {
            if (e.target !== trigger) return;
            stop();
            if (!hasVisibleOverlay() && textbox.isConnected && isVisible(textbox)) textbox.focus();
          };
          const watchTriggerBounce = () => {
            watchingBounce = true;
            win.addEventListener('focusin', onFocusIn, true);
            timer = rt.setTimeout(stop, 150);
          };
          const restoreFocus = () => {
            rafId = 0;
            if (stopped) return;
            if (hasVisibleOverlay() || (trigger.isConnected && trigger.getAttribute('aria-expanded') === 'true')) {
              if (Date.now() < deadline) rafId = rt.requestAnimationFrame(restoreFocus);
              else stop();
              return;
            }
            if (!textbox.isConnected || !isVisible(textbox)) {
              stop();
              return;
            }
            const active = doc.activeElement;
            if (textbox.contains(active)) {
              watchTriggerBounce();
              return;
            }
            if ((fromOverlay && active === openActive) || !isVisible(active) || canRestoreFocus(active, trigger)) {
              textbox.focus();
              watchTriggerBounce();
            } else {
              stop();
            }
          };
          stopPickerFocusGuard = stop;
          win.addEventListener('pointerdown', stop, true);
          win.addEventListener('keydown', onKeyDown, true);
          rafId = rt.requestAnimationFrame(restoreFocus);
        }
        return;
      }
      const cancel = [...doc.querySelectorAll<HTMLElement>(`[${ATTR_UI}="record-cancel"]`)].find(isVisible);
      if (cancel) {
        event.preventDefault();
        event.stopPropagation();
        cancel.click();
        return;
      }
      const activeTextbox = doc.activeElement?.closest?.('[role="textbox"][contenteditable="true"]') as HTMLElement | null;
      const composer = activeTextbox && findComposer(activeTextbox);
      if (!composer) {
        // Fallback: when on a chat thread and focus is outside the composer (and not
        // in a non-empty search box), pressing Esc returns focus to the composer.
        if (!deps.onChatsPage()) return;
        const active = doc.activeElement as HTMLInputElement | null;
        if (active?.tagName === 'INPUT' && active.value.trim()) return;
        if (shortcuts.focusComposer()) {
          event.preventDefault();
          event.stopPropagation();
        }
        return;
      }
      const { region, textbox } = composer;
      if (textbox.getAttribute('aria-expanded') === 'true' || textbox.getAttribute('aria-activedescendant')) return;
      const bar = region.previousElementSibling;
      if (!isVisible(bar)) return;
      const title = bar.querySelector('h3')?.parentElement;
      if (!title || title === bar || title.parentElement === bar) return;
      const closeBtn = [...bar.querySelectorAll<HTMLElement>('[role="button"]')].filter(isVisible).at(-1);
      if (!closeBtn) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      closeBtn.click();
      const keepFocus = () => {
        if (!textbox.isConnected || textbox.contains(doc.activeElement)) return;
        if (canRestoreFocus(doc.activeElement, bar)) textbox.focus();
      };
      keepFocus();
      rt.requestAnimationFrame(keepFocus);
    },
    true,
  );

  win.addEventListener(
    'keydown',
    (event) => {
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
      if (deps.isModalOpen?.()) return;

      // Ctrl+Tab / Ctrl+Shift+Tab MRU switcher
      if (event.ctrlKey && !event.altKey && !event.metaKey && event.code === 'Tab') {
        if (deps.onMruTab?.(event)) {
          event.preventDefault();
          event.stopPropagation();
          event.stopImmediatePropagation();
        }
        return;
      }

      // Ctrl+1..9 direct chat jump (gated on chats page & viewer closed)
      if (event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey && /^Digit[1-9]$/.test(event.code)) {
        if (!deps.onChatsPage() || deps.isViewerOpen()) return;
        event.preventDefault();
        event.stopPropagation();
        shortcuts.openChat(Number(event.code.slice(5)) - 1);
        return;
      }

      const actionId = store.resolveAction(event);
      if (!actionId) return;

      // Shortcut modal toggle works everywhere in the main window.
      if (actionId === 'shortcut-modal') {
        event.preventDefault();
        event.stopPropagation();
        deps.onToggleShortcutModal?.();
        return;
      }

      // Zoom routes to photo viewer when open, WebView zoom otherwise.
      if (actionId === 'zoom-in' || actionId === 'zoom-out' || actionId === 'zoom-reset') {
        event.preventDefault();
        event.stopPropagation();
        if (deps.isViewerOpen()) {
          const dir = actionId === 'zoom-in' ? 'in' : actionId === 'zoom-out' ? 'out' : 'reset';
          deps.onViewerZoom?.(dir);
        } else {
          rt.invoke('menu_shortcut', { id: MENU_ACTION_ID[actionId]! }).catch(() => {});
        }
        return;
      }

      // Native Tauri menu / window shortcuts.
      const menuId = MENU_ACTION_ID[actionId];
      if (menuId) {
        event.preventDefault();
        event.stopPropagation();
        rt.invoke('menu_shortcut', { id: menuId }).catch(() => {});
        return;
      }

      if (!deps.onChatsPage()) return;

      // Global quick-control toggles on chats page.
      if (actionId === 'account-menu') {
        event.preventDefault();
        event.stopPropagation();
        deps.onToggleAccountMenu?.();
        return;
      }
      if (actionId === 'toggle-redact') {
        event.preventDefault();
        event.stopPropagation();
        deps.onToggleRedact?.();
        return;
      }
      if (actionId === 'toggle-sounds') {
        event.preventDefault();
        event.stopPropagation();
        deps.onToggleSounds?.();
        return;
      }

      // Chat & composer actions are suppressed while the media viewer is open.
      if (deps.isViewerOpen()) return;

      const composerMark = COMPOSER_ACTION_MARK[actionId];
      if (composerMark) {
        event.preventDefault();
        event.stopPropagation();
        shortcuts.triggerComposerAction(composerMark);
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      switch (actionId) {
        case 'search':
          shortcuts.search();
          break;
        case 'new-message':
          shortcuts.newMessage();
          break;
        case 'focus-composer':
          shortcuts.focusComposer();
          break;
        case 'search-in-chat':
          shortcuts.searchInChat();
          break;
        case 'prev-chat':
          shortcuts.moveChat(-1);
          break;
        case 'next-chat':
          shortcuts.moveChat(1);
          break;
        case 'prev-unread':
          shortcuts.moveUnreadChat(-1);
          break;
        case 'next-unread':
          shortcuts.moveUnreadChat(1);
          break;
        case 'toggle-info':
          shortcuts.toggleChatInfo();
          break;
        case 'mute-chat':
          shortcuts.muteCurrentChat();
          break;
        default:
          break;
      }
    },
    true,
  );

  return shortcuts;
}
