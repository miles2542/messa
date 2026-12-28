import { chatLinks, fieldWithCursor, findComposerTextbox, isVisible } from '../dom/queries.ts';
import type { Runtime } from '../runtime.ts';
import { ATTR_UI, ATTR_UNREAD } from '../theme/contract.ts';
import { hasBlockingOverlay } from './composer-focus.ts';
import type { ComposerFormatKind } from './composer-format.ts';
import { extractThreadKey } from './mru-switcher.ts';
import {
  createShortcutStore,
  eventToChord,
  type ShortcutActionId,
  type ShortcutBindingStore,
} from './shortcut-registry.ts';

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
  onAfterSearchSelect?: () => void;
  onCompactEscape?: () => boolean;
  onHideShortcutBadges?: () => void;
  onChatMuteResult?: (muted: boolean) => void;
  isComposerFocused?: () => boolean;
  isComposerFormattingEnabled?: () => boolean;
  onFormatComposer?: (kind: ComposerFormatKind) => boolean;
  onComposerKeyDown?: (event: KeyboardEvent) => boolean;
  getUnreadLinks?: (links: HTMLAnchorElement[]) => Promise<HTMLAnchorElement[]> | HTMLAnchorElement[];
}

const SEARCH_ICON_PREFIX = 'M7.5 1a6.5 6.5 0 1 0 3.835 1';
const MUTE_BELL_UNMUTED_PREFIX = 'M2.5 6a5.5';
const MUTE_BELL_MUTED_PREFIX = 'M2.5 6c0-.322';
const BARE_FUNCTION_KEY_RE = /^F([1-9]|1[0-2])$/;

export function isSearchCardVisible(doc: Document): boolean {
  const card = doc.querySelector<HTMLElement>(`[${ATTR_UI}="search-card"]`);
  return Boolean(card && isVisible(card));
}

function findActiveSearchListbox(doc: Document, card: HTMLElement): HTMLElement | null {
  const inputs = [...doc.querySelectorAll<HTMLInputElement>('input[type="search"]')];
  for (const input of inputs) {
    if (!isVisible(input)) continue;
    const controlsId = input.getAttribute('aria-controls')?.trim().split(/\s+/)[0];
    if (!controlsId) continue;
    const controlled = doc.getElementById(controlsId);
    if (controlled && isVisible(controlled) && card.contains(controlled)) return controlled;
  }
  const fallback = card.querySelector<HTMLElement>('[role="listbox"]');
  return fallback && isVisible(fallback) ? fallback : null;
}

function isThreadSearchOption(el: HTMLElement): boolean {
  if (el.getAttribute('aria-disabled') === 'true') return false;
  if (el.querySelector('h1, h2, h3, h4, [role="heading"]')) return false;
  const hasThreadHref = Boolean(el.matches('a[href*="/messages/"]') || el.querySelector('a[href*="/messages/"]'));
  if (hasThreadHref) return true;
  const hasAvatar = Boolean(el.querySelector('img, svg image'));
  if (hasAvatar) return true;
  // Exclude action rows like "Search messages for ..." which render an icon SVG without an avatar.
  const svgs = el.querySelectorAll('svg');
  for (const svg of svgs) {
    const d = svg.querySelector('path')?.getAttribute('d') ?? '';
    if (d.startsWith(SEARCH_ICON_PREFIX)) return false;
  }
  if (svgs.length > 0) return false;
  return true;
}

export function getSearchResultTargets(doc: Document): HTMLElement[] {
  const card = doc.querySelector<HTMLElement>(`[${ATTR_UI}="search-card"]`);
  if (!card || !isVisible(card)) return [];
  const listbox = findActiveSearchListbox(doc, card);
  if (!listbox) return [];
  const scroller = doc.querySelector<HTMLElement>(`[${ATTR_UI}="search-scroller"]`);
  const clipEl = scroller && isVisible(scroller) ? scroller : card;
  const clipRect = clipEl.getBoundingClientRect();
  const hasClip = clipRect.width > 0 && clipRect.height > 0;
  const results: HTMLElement[] = [];
  for (const option of listbox.querySelectorAll<HTMLElement>('[role="option"]')) {
    if (!isVisible(option) || !isThreadSearchOption(option)) continue;
    const rect = option.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    if (
      hasClip &&
      (rect.bottom <= clipRect.top + 4 ||
        rect.top >= clipRect.bottom - 4 ||
        rect.right <= clipRect.left ||
        rect.left >= clipRect.right)
    ) {
      continue;
    }
    results.push(option);
  }
  return results;
}

function readDetailsMuteState(doc: Document): boolean | null {
  const details = doc.querySelector(`[${ATTR_UI}="details"]`);
  const btn =
    details?.querySelector<HTMLElement>(`[${ATTR_UI}="details-mute"]`) ??
    doc.querySelector<HTMLElement>(`[${ATTR_UI}="details-mute"]`);
  const d = btn?.querySelector('svg path')?.getAttribute('d') ?? '';
  if (d.startsWith(MUTE_BELL_MUTED_PREFIX)) return true;
  if (d.startsWith(MUTE_BELL_UNMUTED_PREFIX)) return false;
  return null;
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

const FORMAT_ACTION_KIND: Partial<Record<ShortcutActionId, ComposerFormatKind>> = {
  'format-bold': 'bold',
  'format-italic': 'italic',
  'format-strikethrough': 'strikethrough',
  'format-code': 'code',
  'format-code-block': 'code-block',
  'format-excerpt': 'excerpt',
};

export function installShortcuts(rt: Runtime, deps: ShortcutsDeps): ShortcutsHandle {
  const { win, doc, loc } = rt;
  const store = deps.store ?? createShortcutStore();
  let unreadSeq = 0;
  let muteWatchSeq = 0;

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
      const searchTargets = getSearchResultTargets(doc);
      if (searchTargets.length > 0) {
        const target = searchTargets[index];
        if (!target) return;
        const clickable = target.querySelector<HTMLElement>('a[href*="/messages/"], a, [role="button"]') ?? target;
        clickable.click();
        deps.onHideShortcutBadges?.();
        deps.onAfterSearchSelect?.();
        return;
      }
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
      const seq = ++unreadSeq;
      const pick = (unread: HTMLAnchorElement[]): void => {
        if (seq !== unreadSeq || !unread.length) return;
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
        const input = [...details.querySelectorAll<HTMLInputElement>('input[type="search"]')].find(isVisible);
        if (!input) return false;
        input.focus();
        input.select?.();
        return true;
      };
      ensureDetailsOpen((details) => {
        if (focusDetailsInput(details)) return;
        waitForElement(
          () => {
            const currentDetails = doc.querySelector(`[${ATTR_UI}="details"]`) ?? details;
            const btn = currentDetails.querySelector<HTMLElement>(`[${ATTR_UI}="details-search"]`);
            return btn && isVisible(btn) ? btn : null;
          },
          400,
          (btn) => {
            btn.click();
            waitForElement(
              () => {
                const currentDetails = doc.querySelector(`[${ATTR_UI}="details"]`) ?? details;
                return (
                  [...currentDetails.querySelectorAll<HTMLInputElement>('input[type="search"]')].find(isVisible) ??
                  null
                );
              },
              600,
              (input) => {
                input.focus();
                input.select?.();
              },
            );
          },
        );
      });
    },
    toggleSidebar() {
      deps.onToggleSidebar?.();
    },
    muteCurrentChat() {
      ensureDetailsOpen((details) => {
        waitForElement(
          () => {
            const currentDetails = doc.querySelector(`[${ATTR_UI}="details"]`) ?? details;
            const btn = currentDetails.querySelector<HTMLElement>(`[${ATTR_UI}="details-mute"]`);
            return btn && isVisible(btn) ? btn : null;
          },
          400,
          (btn) => {
            const beforeMuted = readDetailsMuteState(doc);
            const initialThread = extractThreadKey(loc.pathname);
            btn.click();
            if (beforeMuted === null || !deps.onChatMuteResult) return;
            const seq = ++muteWatchSeq;
            const startAt = Date.now();
            let sawDialog = false;
            let dialogClosedAt = 0;
            const hasVisibleDialog = (): boolean =>
              [...doc.querySelectorAll('[role="dialog"], [role="alertdialog"]')].some(isVisible);
            const pollMute = (): void => {
              if (seq !== muteWatchSeq) return;
              if (extractThreadKey(loc.pathname) !== initialThread) return;
              const current = readDetailsMuteState(doc);
              if (current !== null && current !== beforeMuted) {
                deps.onChatMuteResult?.(current);
                return;
              }
              const now = Date.now();
              const dialogOpen = hasVisibleDialog();
              if (dialogOpen) {
                sawDialog = true;
                dialogClosedAt = 0;
                if (now - startAt < 60_000) rt.setTimeout(pollMute, 120);
                return;
              }
              if (sawDialog) {
                if (!dialogClosedAt) dialogClosedAt = now;
                if (now - dialogClosedAt < 1500) rt.setTimeout(pollMute, 120);
                return;
              }
              if (now - startAt < 2500) rt.setTimeout(pollMute, 120);
            };
            rt.setTimeout(pollMute, 120);
          },
        );
      });
    },
    triggerComposerAction(mark: ComposerActionMark) {
      const btn = [...doc.querySelectorAll<HTMLElement>(`[${ATTR_UI}="${mark}"]`)].find(isVisible);
      if (!btn) return false;
      btn.click();
      return true;
    },
  };

  win.__fmessShortcut = (name: string, arg?: number) => {
    if (!deps.onChatsPage()) return undefined;
    const handler = (shortcuts as unknown as Record<string, ((value?: number) => unknown) | undefined>)[name];
    return handler?.(arg);
  };

  const hasVisibleOverlay = (): boolean => hasBlockingOverlay(doc);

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
        if (deps.onCompactEscape?.()) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        // Fallback: when on a chat thread and focus is outside any form field or
        // blocking overlay, pressing Esc returns focus to the composer.
        if (!deps.onChatsPage() || hasBlockingOverlay(doc)) return;
        if (doc.activeElement?.closest?.('input, textarea, select, [contenteditable="true"], [role="textbox"]')) {
          return;
        }
        if (shortcuts.focusComposer()) {
          event.preventDefault();
          event.stopPropagation();
        }
        return;
      }
      const { region, textbox } = composer;
      if (textbox.getAttribute('aria-expanded') === 'true' || textbox.getAttribute('aria-activedescendant')) return;
      const bar = region.previousElementSibling;
      const title = isVisible(bar) ? bar?.querySelector('h3')?.parentElement : null;
      const closeBtn =
        bar && title && title !== bar && title.parentElement !== bar
          ? [...bar.querySelectorAll<HTMLElement>('[role="button"]')].filter(isVisible).at(-1)
          : null;
      if (!closeBtn) {
        if (deps.onCompactEscape?.()) {
          event.preventDefault();
          event.stopPropagation();
        }
        return;
      }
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

      // Skip composer/viewer DOM reads for keys that cannot match any bindable
      // shortcut (Ctrl/Alt chords or bare F1-F12) or Markdown auto-wrap trigger.
      const couldBeShortcut =
        !event.metaKey &&
        (event.ctrlKey || event.altKey || (!event.shiftKey && BARE_FUNCTION_KEY_RE.test(event.code || '')));
      const maybeAutoWrapKey =
        !event.ctrlKey &&
        !event.altKey &&
        !event.metaKey &&
        (event.key === '`' || event.key === '*' || event.key === '_' || event.key === '~');
      if (!couldBeShortcut && !maybeAutoWrapKey) return;

      const composerFormattingEnabled = deps.isComposerFormattingEnabled ? deps.isComposerFormattingEnabled() : true;
      const isAutoWrapTrigger = maybeAutoWrapKey && composerFormattingEnabled;
      if (!couldBeShortcut && !isAutoWrapTrigger) return;

      let actionId: ShortcutActionId | null = null;
      if (couldBeShortcut) {
        const globalAction = store.resolveAction(event, { inComposer: false, composerFormattingEnabled });
        const composerAction = composerFormattingEnabled
          ? store.resolveAction(event, { inComposer: true, composerFormattingEnabled: true })
          : globalAction;
        actionId =
          composerAction === globalAction ? globalAction : deps.isComposerFocused?.() ? composerAction : globalAction;
      }

      if (!actionId) {
        if (isAutoWrapTrigger && deps.onChatsPage() && !deps.isViewerOpen() && deps.isComposerFocused?.()) {
          if (deps.onComposerKeyDown?.(event)) {
            event.preventDefault();
            event.stopPropagation();
          }
        }
        return;
      }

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

      if (actionId === 'toggle-sidebar') {
        if (eventToChord(event) === 'Ctrl+KeyB' && fieldWithCursor(doc)) return;
        event.preventDefault();
        event.stopPropagation();
        shortcuts.toggleSidebar();
        return;
      }

      const formatKind = FORMAT_ACTION_KIND[actionId];
      if (formatKind) {
        event.preventDefault();
        event.stopPropagation();
        deps.onFormatComposer?.(formatKind);
        return;
      }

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
