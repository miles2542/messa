  // Keyboard shortcuts in the spirit of the old desktop app (it showed
  // "Search (⌘K)"). Selectors avoid aria-labels, which Facebook translates.
  const isMac = /Mac/.test(navigator.platform);
  const isVisible = (el) => {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const chatLinks = () =>
    [...document.querySelectorAll('[role="grid"] [role="row"] a[href*="/messages/"]')].filter(isVisible);
  const shortcuts = {
    search() {
      const inputs = [...document.querySelectorAll('input[type="search"]')];
      // A theme may fold the chat list's field away until it is used (see the
      // search box below).
      const input = inputs.find(isVisible) ?? inputs.find((el) => el.closest('[role="navigation"]'));
      input?.focus();
      input?.select();
    },
    newMessage() {
      document.querySelector('a[href="/messages/new/"]')?.click();
    },
    openChat(index) {
      chatLinks()[index]?.click();
    },
    moveChat(step) {
      const links = chatLinks();
      const current = links.findIndex((link) => new URL(link.href).pathname === location.pathname);
      links[Math.max(0, Math.min(links.length - 1, current + step))]?.click();
    },
  };
  // Also called from fMess's menu bar on macOS.
  window.__fmessShortcut = (name, arg) => onChatsPage() && shortcuts[name]?.(arg);
  // The menu bar's shortcuts (menu.rs), by key, with Ctrl.
  const MENU_KEYS = {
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
  // With Ctrl+Shift (Ctrl+Shift+= is Ctrl++ on most keyboards).
  const MENU_SHIFT_KEYS = { KeyH: 'messages', Equal: 'zoom-in' };
  // Messenger keeps a 0x0 hidden role="dialog" in the DOM at baseline.
  const hasVisibleOverlay = () =>
    [...document.querySelectorAll('[role="dialog"], [role="menu"], [role="listbox"]')].some(isVisible);
  const findComposer = (startTextbox) => {
    const boxes = startTextbox
      ? [startTextbox]
      : [...document.querySelectorAll('[role="main"] [role="textbox"][contenteditable="true"]')].filter(isVisible);
    for (const textbox of boxes) {
      const main = textbox.closest('[role="main"]');
      if (!main) continue;
      const region = textbox.closest('[role="region"]');
      const log = main.querySelector('[role="log"]');
      if (region && main.contains(region) && (!log || !region.contains(log))) return { region, textbox };
    }
    return null;
  };
  const canRestoreFocus = (active, container) =>
    !active ||
    active === document.body ||
    active === document.documentElement ||
    container?.contains(active) ||
    Boolean(
      active.closest?.('[role="main"]') &&
        active.matches?.('[data-scope="messages_table"], [role="row"], [role="gridcell"], [role="grid"], [role="log"]'),
    );
  let stopPickerFocusGuard = null;
  // Escape cancels a voice clip being recorded or replayed, or discards an
  // active reply from the composer. Pictures, dialogs, menus, and popups keep
  // Escape for themselves.
  window.addEventListener(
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
      )
        return;
      if (isViewerOpen()) return;
      if (hasVisibleOverlay()) {
        const composer = findComposer();
        const trigger = composer?.region.querySelector('[role="button"][aria-expanded="true"]');
        if (trigger && typeof requestAnimationFrame === 'function') {
          const { textbox } = composer;
          const openActive = document.activeElement;
          const fromOverlay = Boolean(openActive?.closest?.('[role="dialog"], [role="menu"]'));
          stopPickerFocusGuard?.();
          const deadline = Date.now() + 250;
          let rafId = 0;
          let timer = 0;
          let stopped = false;
          let watchingBounce = false;
          const stop = () => {
            if (stopped) return;
            stopped = true;
            if (rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
            rafId = 0;
            clearTimeout(timer);
            window.removeEventListener('focusin', onFocusIn, true);
            window.removeEventListener('pointerdown', stop, true);
            window.removeEventListener('keydown', onKeyDown, true);
            if (stopPickerFocusGuard === stop) stopPickerFocusGuard = null;
          };
          const onKeyDown = (e) => {
            if (watchingBounce || e.key !== 'Escape') stop();
          };
          const onFocusIn = (e) => {
            if (e.target !== trigger) return;
            stop();
            if (!hasVisibleOverlay() && textbox.isConnected && isVisible(textbox)) textbox.focus();
          };
          const watchTriggerBounce = () => {
            watchingBounce = true;
            window.addEventListener('focusin', onFocusIn, true);
            timer = setTimeout(stop, 150);
          };
          const restoreFocus = () => {
            rafId = 0;
            if (stopped) return;
            if (hasVisibleOverlay() || (trigger.isConnected && trigger.getAttribute('aria-expanded') === 'true')) {
              if (Date.now() < deadline) rafId = requestAnimationFrame(restoreFocus);
              else stop();
              return;
            }
            if (!textbox.isConnected || !isVisible(textbox)) {
              stop();
              return;
            }
            const active = document.activeElement;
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
          window.addEventListener('pointerdown', stop, true);
          window.addEventListener('keydown', onKeyDown, true);
          rafId = requestAnimationFrame(restoreFocus);
        }
        return;
      }
      const cancel = [...document.querySelectorAll('[data-fmess-ui="record-cancel"]')].find(isVisible);
      if (cancel) {
        event.preventDefault();
        event.stopPropagation();
        cancel.click();
        return;
      }
      const activeTextbox = document.activeElement?.closest?.('[role="textbox"][contenteditable="true"]');
      const composer = activeTextbox && findComposer(activeTextbox);
      if (!composer) return;
      const { region, textbox } = composer;
      if (textbox.getAttribute('aria-expanded') === 'true' || textbox.getAttribute('aria-activedescendant')) return;
      const bar = region.previousElementSibling;
      if (!isVisible(bar)) return;
      const title = bar.querySelector('h3')?.parentElement;
      if (!title || title === bar || title.parentElement === bar) return;
      const closeBtn = [...bar.querySelectorAll('[role="button"]')].filter(isVisible).at(-1);
      if (!closeBtn) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      closeBtn.click();
      const keepFocus = () => {
        if (!textbox.isConnected || textbox.contains(document.activeElement)) return;
        if (canRestoreFocus(document.activeElement, bar)) textbox.focus();
      };
      keepFocus();
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(keepFocus);
    },
    true,
  );
  window.addEventListener(
    'keydown',
    (event) => {
      if (!isMac && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && event.code === 'F11') {
        event.preventDefault();
        event.stopPropagation();
        invoke('menu_shortcut', { id: 'toggle-fullscreen' }).catch(() => {});
        return;
      }
      const primary = isMac ? event.metaKey : event.ctrlKey;
      let action = null;
      if (primary && !event.shiftKey && !event.altKey && event.code === 'KeyK') action = ['search'];
      else if (primary && !event.shiftKey && !event.altKey && event.code === 'KeyN') action = ['newMessage'];
      else if (primary && !event.shiftKey && !event.altKey && /^Digit[1-9]$/.test(event.code))
        action = ['openChat', Number(event.code.slice(5)) - 1];
      else if (primary && event.shiftKey && event.code === 'BracketRight') action = ['moveChat', 1];
      else if (primary && event.shiftKey && event.code === 'BracketLeft') action = ['moveChat', -1];
      else if (event.ctrlKey && event.code === 'Tab') action = ['moveChat', event.shiftKey ? -1 : 1];
      if (!action && !isMac && event.ctrlKey && !event.altKey && !event.metaKey) {
        // Windows and Linux have no menu bar, so its shortcuts start here.
        const menu = event.shiftKey ? MENU_SHIFT_KEYS[event.code] : MENU_KEYS[event.code];
        if (menu) {
          event.preventDefault();
          event.stopPropagation();
          invoke('menu_shortcut', { id: menu }).catch(() => {});
          return;
        }
      }
      if (!action || !onChatsPage()) return;
      event.preventDefault();
      event.stopPropagation();
      shortcuts[action[0]](action[1]);
    },
    true,
  );

