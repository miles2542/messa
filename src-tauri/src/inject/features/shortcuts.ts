import { chatLinks, fieldWithCursor, isVisible } from '../dom/queries.ts';
import type { Runtime } from '../runtime.ts';
import { ATTR_UI } from '../theme/contract.ts';

export interface ShortcutsDeps {
  onChatsPage: () => boolean;
  isViewerOpen: () => boolean;
  onMruTab?: (event: KeyboardEvent) => boolean;
  onToggleSidebar?: () => void;
  onBeforeSearch?: () => boolean;
}

export interface ShortcutsHandle {
  search: () => void;
  newMessage: () => void;
  openChat: (index: number) => void;
  moveChat: (step: number) => void;
  toggleSidebar: () => void;
}

const MENU_KEYS: Record<string, string> = {
  Comma: 'settings',
  Equal: 'zoom-in',
  NumpadAdd: 'zoom-in',
  Minus: 'zoom-out',
  NumpadSubtract: 'zoom-out',
  Digit0: 'zoom-reset',
  Numpad0: 'zoom-reset',
  KeyR: 'reload',
  BracketLeft: 'back',
  BracketRight: 'forward',
};

const MENU_SHIFT_KEYS: Record<string, string> = { KeyH: 'messages', Equal: 'zoom-in' };

export function installShortcuts(rt: Runtime, deps: ShortcutsDeps): ShortcutsHandle {
  const { win, doc, loc } = rt;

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
      const current = links.findIndex((link) => new URL(link.href).pathname === loc.pathname);
      links[Math.max(0, Math.min(links.length - 1, current + step))]?.click();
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

  const hasVisibleOverlay = (): boolean =>
    [...doc.querySelectorAll('[role="dialog"], [role="menu"], [role="listbox"]')].some(isVisible);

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
      if (deps.isViewerOpen()) return;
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
      if (!composer) return;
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
      if (!event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && event.code === 'F11') {
        event.preventDefault();
        event.stopPropagation();
        rt.invoke('menu_shortcut', { id: 'toggle-fullscreen' }).catch(() => {});
        return;
      }
      const primary = event.ctrlKey && !event.metaKey;
      let action: [keyof ShortcutsHandle, number?] | null = null;
      if (primary && !event.shiftKey && !event.altKey && event.code === 'KeyK') action = ['search'];
      else if (primary && !event.shiftKey && !event.altKey && event.code === 'KeyN') action = ['newMessage'];
      else if (primary && !event.shiftKey && !event.altKey && event.code === 'KeyB' && !fieldWithCursor(doc)) {
        action = ['toggleSidebar'];
      } else if (primary && event.shiftKey && !event.altKey && event.code === 'KeyE') {
        action = ['toggleSidebar'];
      } else if (primary && !event.shiftKey && !event.altKey && /^Digit[1-9]$/.test(event.code)) {
        action = ['openChat', Number(event.code.slice(5)) - 1];
      } else if (primary && event.shiftKey && event.code === 'BracketRight') action = ['moveChat', 1];
      else if (primary && event.shiftKey && event.code === 'BracketLeft') action = ['moveChat', -1];
      else if (event.ctrlKey && !event.altKey && !event.metaKey && event.code === 'Tab') {
        if (deps.onMruTab?.(event)) {
          event.preventDefault();
          event.stopPropagation();
          event.stopImmediatePropagation();
        }
        return;
      }
      if (!action && event.ctrlKey && !event.altKey && !event.metaKey) {
        const menu = event.shiftKey ? MENU_SHIFT_KEYS[event.code] : MENU_KEYS[event.code];
        if (menu) {
          event.preventDefault();
          event.stopPropagation();
          rt.invoke('menu_shortcut', { id: menu }).catch(() => {});
          return;
        }
      }
      if (!action || !deps.onChatsPage()) return;
      event.preventDefault();
      event.stopPropagation();
      if (action[0] === 'openChat' || action[0] === 'moveChat') {
        shortcuts[action[0]](action[1]!);
      } else {
        shortcuts[action[0]]();
      }
    },
    true,
  );

  return shortcuts;
}
