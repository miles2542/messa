// Keyboard shortcuts modal (`Ctrl+/` / `Ctrl+Shift+/`): unified surface,
// Messa indigo section headers, sculpted physical keycaps, and click-to-rebind.
import type { Runtime } from '../runtime.ts';
import { ATTR_DARK } from '../theme/contract.ts';
import {
  SHORTCUT_DEFS,
  SHORTCUT_SECTIONS,
  eventToChord,
  formatChordKeys,
  isBindableChord,
  isReservedChord,
  type ShortcutActionId,
  type ShortcutBindingStore,
  type ShortcutDef,
} from './shortcut-registry.ts';

export const ID_SHORTCUT_MODAL = 'fmess-shortcut-modal';
export const ID_SHORTCUT_STYLE = 'fmess-shortcut-style';

export interface ShortcutModalHandle {
  isOpen: () => boolean;
  isRecording: () => boolean;
  open: () => void;
  close: (restoreFocus?: boolean) => void;
  toggle: () => void;
  render: () => void;
  dispose: () => void;
}

const isDarkMode = (doc: Document, win: Window): boolean => {
  if (doc.documentElement.hasAttribute(ATTR_DARK)) return true;
  if (doc.documentElement.classList?.contains('__fb-dark-mode')) return true;
  if (doc.documentElement.classList?.contains('__fb-light-mode')) return false;
  if (typeof win.__fmessDark === 'boolean') return win.__fmessDark;
  return win.matchMedia?.('(prefers-color-scheme: dark)').matches === true;
};

const isReducedMotion = (doc: Document, win: Window): boolean => {
  const pref = doc.documentElement.getAttribute('data-fmess-motion');
  if (pref === 'off') return true;
  if (pref === 'on') return false;
  return win.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
};

const CLOSE_ICON_SVG =
  '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
  '<path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';

export interface ShortcutModalOptions {
  isComposerFormattingEnabled?: () => boolean;
}

export function createShortcutModal(
  rt: Runtime,
  store: ShortcutBindingStore,
  options?: ShortcutModalOptions,
): ShortcutModalHandle {
  const { win, doc } = rt;

  const style = doc.createElement('style');
  style.id = ID_SHORTCUT_STYLE;
  style.textContent = `
    #${ID_SHORTCUT_MODAL} {
      --sm-ease: cubic-bezier(0.23, 1, 0.32, 1);
      --sm-bg: #f8f9fb;
      --sm-border: rgba(15, 23, 42, 0.09);
      --sm-shadow: 0 24px 60px -16px rgba(15, 23, 42, 0.22), 0 0 0 1px rgba(15, 23, 42, 0.05);
      --sm-text: #0f172a;
      --sm-muted: #5b6475;
      --sm-accent: #4f46e5;
      --sm-accent-soft: rgba(79, 70, 229, 0.09);
      --sm-accent-border: rgba(79, 70, 229, 0.45);
      --sm-danger: #dc2626;
      --sm-danger-soft: rgba(220, 38, 38, 0.09);
      --sm-row-hover: rgba(15, 23, 42, 0.035);
      --sm-divider: rgba(15, 23, 42, 0.065);
      --sm-kbd-bg: #eceff4;
      --sm-kbd-bg-hover: #e5e9f0;
      --sm-kbd-border: rgba(15, 23, 42, 0.14);
      --sm-kbd-lip: rgba(15, 23, 42, 0.2);
      --sm-kbd-highlight: rgba(255, 255, 255, 0.85);
      --sm-kbd-text: #1e293b;
      position: fixed;
      inset: 0;
      z-index: 2147483645;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
      background: rgba(15, 23, 42, 0.36);
      backdrop-filter: blur(6px);
      -webkit-backdrop-filter: blur(6px);
      opacity: 0;
      pointer-events: none;
      transition: opacity 150ms var(--sm-ease);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif;
    }
    #${ID_SHORTCUT_MODAL}[data-dark="1"] {
      --sm-bg: #181a1f;
      --sm-border: rgba(255, 255, 255, 0.09);
      --sm-shadow: 0 28px 68px -16px rgba(0, 0, 0, 0.62), 0 0 0 1px rgba(255, 255, 255, 0.06);
      --sm-text: #f1f5f9;
      --sm-muted: #94a3b8;
      --sm-accent: #818cf8;
      --sm-accent-soft: rgba(129, 140, 248, 0.14);
      --sm-accent-border: rgba(129, 140, 248, 0.55);
      --sm-danger: #f87171;
      --sm-danger-soft: rgba(248, 113, 113, 0.14);
      --sm-row-hover: rgba(255, 255, 255, 0.045);
      --sm-divider: rgba(255, 255, 255, 0.07);
      --sm-kbd-bg: #262a33;
      --sm-kbd-bg-hover: #2f3440;
      --sm-kbd-border: rgba(255, 255, 255, 0.14);
      --sm-kbd-lip: rgba(0, 0, 0, 0.52);
      --sm-kbd-highlight: rgba(255, 255, 255, 0.08);
      --sm-kbd-text: #e2e8f0;
      background: rgba(0, 0, 0, 0.54);
    }
    #${ID_SHORTCUT_MODAL}[data-open="1"] {
      opacity: 1;
      pointer-events: auto;
      transition: opacity 200ms var(--sm-ease);
    }
    #${ID_SHORTCUT_MODAL} .sm-card {
      width: min(740px, calc(100vw - 32px));
      max-height: min(720px, calc(100vh - 44px));
      display: flex;
      flex-direction: column;
      background: var(--sm-bg);
      color: var(--sm-text);
      border: 1px solid var(--sm-border);
      border-radius: 16px;
      box-shadow: var(--sm-shadow);
      overflow: hidden;
      outline: none;
      transform-origin: center;
      transform: scale(0.96);
      opacity: 0;
      transition: transform 150ms var(--sm-ease), opacity 150ms var(--sm-ease);
    }
    #${ID_SHORTCUT_MODAL}[data-open="1"] .sm-card {
      transform: scale(1);
      opacity: 1;
      transition: transform 200ms var(--sm-ease), opacity 200ms var(--sm-ease);
    }
    #${ID_SHORTCUT_MODAL} .sm-head {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 16px 22px 10px;
      flex: none;
    }
    #${ID_SHORTCUT_MODAL} .sm-title {
      margin: 0;
      font-size: 16px;
      font-weight: 600;
      letter-spacing: -0.015em;
      color: var(--sm-text);
      flex: 1;
    }
    #${ID_SHORTCUT_MODAL} .sm-reset {
      border: none;
      background: transparent;
      color: var(--sm-accent);
      font: inherit;
      font-size: 12.5px;
      font-weight: 550;
      padding: 5px 9px;
      border-radius: 7px;
      cursor: pointer;
      transition: background-color 140ms ease, transform 140ms var(--sm-ease);
    }
    #${ID_SHORTCUT_MODAL} .sm-reset:hover {
      background: var(--sm-accent-soft);
    }
    #${ID_SHORTCUT_MODAL} .sm-reset:active {
      transform: scale(0.97);
    }
    #${ID_SHORTCUT_MODAL} .sm-close {
      width: 30px;
      height: 30px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border: none;
      border-radius: 8px;
      background: transparent;
      color: var(--sm-muted);
      cursor: pointer;
      transition: background-color 140ms ease, color 140ms ease, transform 140ms var(--sm-ease);
    }
    #${ID_SHORTCUT_MODAL} .sm-close:hover {
      background: var(--sm-row-hover);
      color: var(--sm-text);
    }
    #${ID_SHORTCUT_MODAL} .sm-close:active {
      transform: scale(0.95);
    }
    #${ID_SHORTCUT_MODAL} .sm-close:focus-visible,
    #${ID_SHORTCUT_MODAL} .sm-reset:focus-visible,
    #${ID_SHORTCUT_MODAL} .sm-kbd-btn:focus-visible {
      outline: 2px solid var(--sm-accent);
      outline-offset: 2px;
    }
    #${ID_SHORTCUT_MODAL} .sm-status {
      margin: 0 22px 8px;
      padding: 7px 11px;
      border-radius: 8px;
      font-size: 12.5px;
      line-height: 1.35;
      background: var(--sm-accent-soft);
      color: var(--sm-accent);
      flex: none;
    }
    #${ID_SHORTCUT_MODAL} .sm-status[data-tone="danger"] {
      background: var(--sm-danger-soft);
      color: var(--sm-danger);
    }
    #${ID_SHORTCUT_MODAL} .sm-status[hidden] {
      display: none;
    }
    #${ID_SHORTCUT_MODAL} .sm-body {
      overflow-y: auto;
      padding: 2px 22px 18px;
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 16px 28px;
      align-items: start;
    }
    @media (max-width: 620px) {
      #${ID_SHORTCUT_MODAL} .sm-body {
        grid-template-columns: 1fr;
        gap: 18px;
      }
    }
    #${ID_SHORTCUT_MODAL} .sm-section {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    #${ID_SHORTCUT_MODAL} .sm-section-title {
      margin: 0 0 6px;
      font-size: 11px;
      font-weight: 650;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--sm-accent);
    }
    #${ID_SHORTCUT_MODAL} .sm-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      min-height: 29px;
      padding: 2px 6px;
      margin: 0 -6px;
      border-radius: 8px;
      transition: background-color 120ms ease;
    }
    @media (hover: hover) and (pointer: fine) {
      #${ID_SHORTCUT_MODAL} .sm-row:hover {
        background: var(--sm-row-hover);
      }
    }
    #${ID_SHORTCUT_MODAL} .sm-label {
      font-size: 13px;
      font-weight: 450;
      color: var(--sm-text);
      line-height: 1.3;
      min-width: 0;
    }
    #${ID_SHORTCUT_MODAL} .sm-kbd-group {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      flex: none;
    }
    #${ID_SHORTCUT_MODAL} .sm-kbd-btn {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px;
      margin: -2px;
      border: 1px solid transparent;
      border-radius: 8px;
      background: transparent;
      color: inherit;
      font: inherit;
      cursor: pointer;
      transition: transform 150ms var(--sm-ease), border-color 140ms ease, background-color 140ms ease;
    }
    #${ID_SHORTCUT_MODAL} .sm-kbd-btn:active {
      transform: scale(0.97);
    }
    #${ID_SHORTCUT_MODAL} .sm-kbd-btn[data-recording="1"] {
      padding: 3px 8px;
      margin: -3px -2px;
      border-color: var(--sm-accent-border);
      background: var(--sm-accent-soft);
      color: var(--sm-accent);
      font-size: 11.5px;
      font-weight: 550;
    }
    #${ID_SHORTCUT_MODAL} .sm-kbd-btn[data-conflict="1"] {
      border-color: var(--sm-danger);
      background: var(--sm-danger-soft);
      color: var(--sm-danger);
    }
    #${ID_SHORTCUT_MODAL} .sm-kbd-static {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      flex: none;
    }
    #${ID_SHORTCUT_MODAL} kbd.sm-key {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 22px;
      height: 23px;
      padding: 0 6px;
      border-radius: 6px;
      background: var(--sm-kbd-bg);
      color: var(--sm-kbd-text);
      border: 1px solid var(--sm-kbd-border);
      box-shadow: inset 0 1px 0 var(--sm-kbd-highlight), 0 1.5px 0 var(--sm-kbd-lip);
      font-family: inherit;
      font-size: 11.5px;
      font-weight: 550;
      font-variant-numeric: tabular-nums;
      line-height: 1;
      transition: background-color 120ms ease;
    }
    @media (hover: hover) and (pointer: fine) {
      #${ID_SHORTCUT_MODAL} .sm-kbd-btn:hover kbd.sm-key {
        background: var(--sm-kbd-bg-hover);
      }
    }
    #${ID_SHORTCUT_MODAL} .sm-unbound {
      font-size: 12px;
      color: var(--sm-muted);
      padding: 0 6px;
    }
    #${ID_SHORTCUT_MODAL} .sm-modified-dot {
      width: 5px;
      height: 5px;
      border-radius: 50%;
      background: var(--sm-accent);
      flex: none;
    }
    html[data-fmess-motion="off"] #${ID_SHORTCUT_MODAL},
    html[data-fmess-motion="off"] #${ID_SHORTCUT_MODAL} .sm-card,
    html[data-fmess-motion="off"] #${ID_SHORTCUT_MODAL} * {
      transition-duration: 0.01ms !important;
      transform: none !important;
    }
    @media (prefers-reduced-motion: reduce) {
      html:not([data-fmess-motion="on"]) #${ID_SHORTCUT_MODAL} .sm-card {
        transform: none !important;
      }
      html:not([data-fmess-motion="on"]) #${ID_SHORTCUT_MODAL} {
        transition: opacity 150ms ease !important;
      }
      html:not([data-fmess-motion="on"]) #${ID_SHORTCUT_MODAL} .sm-card {
        transition: opacity 150ms ease !important;
      }
    }
  `;
  rt.withRoot((root) => root.append(style));

  let modalEl: HTMLElement | null = null;
  let openState = false;
  let previousFocus: Element | null = null;
  let recordingId: ShortcutActionId | null = null;
  let pendingSwap: { id: ShortcutActionId; chord: string; conflict: ShortcutDef } | null = null;
  let statusMessage = '';
  let statusTone: 'info' | 'danger' = 'info';

  const setStatus = (msg: string, tone: 'info' | 'danger' = 'info'): void => {
    statusMessage = msg;
    statusTone = tone;
    const el = modalEl?.querySelector<HTMLElement>('.sm-status');
    if (!el) return;
    el.textContent = msg;
    el.dataset.tone = tone;
    el.hidden = !msg;
  };

  const clearRecording = (): void => {
    recordingId = null;
    pendingSwap = null;
    setStatus('');
  };

  const shakeElement = (el: HTMLElement | null): void => {
    if (!el || isReducedMotion(doc, win) || typeof el.animate !== 'function') return;
    try {
      el.animate(
        [
          { transform: 'translateX(0)' },
          { transform: 'translateX(-4px)' },
          { transform: 'translateX(4px)' },
          { transform: 'translateX(-3px)' },
          { transform: 'translateX(2px)' },
          { transform: 'translateX(0)' },
        ],
        { duration: 220, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' },
      );
    } catch {}
  };

  const getFocusable = (): HTMLElement[] =>
    modalEl
      ? [...modalEl.querySelectorAll<HTMLElement>('button:not([disabled]):not([hidden])')]
      : [];

  const render = (): void => {
    if (!modalEl) return;
    modalEl.dataset.dark = isDarkMode(doc, win) ? '1' : '0';
    const focusedAction = (doc.activeElement as HTMLElement | null)?.dataset?.shortcutAction ?? null;
    const prevScrollTop = modalEl.querySelector<HTMLElement>('.sm-body')?.scrollTop ?? 0;

    const card = doc.createElement('div');
    card.className = 'sm-card';
    card.tabIndex = -1;
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-label', rt.say('Keyboard shortcuts', 'Phím tắt'));

    const head = doc.createElement('div');
    head.className = 'sm-head';
    const title = doc.createElement('h2');
    title.className = 'sm-title';
    title.textContent = rt.say('Keyboard shortcuts', 'Phím tắt');
    head.append(title);

    if (store.hasOverrides()) {
      const resetBtn = doc.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'sm-reset';
      resetBtn.textContent = rt.say('Reset defaults', 'Đặt lại mặc định');
      resetBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        clearRecording();
        store.resetAll();
      });
      head.append(resetBtn);
    }

    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'sm-close';
    closeBtn.setAttribute('aria-label', rt.say('Close', 'Đóng'));
    closeBtn.innerHTML = CLOSE_ICON_SVG;
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      close(true);
    });
    head.append(closeBtn);
    card.append(head);

    const statusEl = doc.createElement('div');
    statusEl.className = 'sm-status';
    statusEl.setAttribute('role', 'status');
    statusEl.setAttribute('aria-live', 'polite');
    statusEl.dataset.tone = statusTone;
    statusEl.textContent = statusMessage;
    statusEl.hidden = !statusMessage;
    card.append(statusEl);

    const body = doc.createElement('div');
    body.className = 'sm-body';

    for (const sec of SHORTCUT_SECTIONS) {
      const secEl = doc.createElement('section');
      secEl.className = 'sm-section';
      const secTitle = doc.createElement('h3');
      secTitle.className = 'sm-section-title';
      secTitle.textContent = rt.say(sec.en, sec.vi);
      secEl.append(secTitle);

      const showComposerFormatting = options?.isComposerFormattingEnabled?.() !== false;
      for (const def of SHORTCUT_DEFS) {
        if (def.section !== sec.id) continue;
        if (def.scope === 'composer' && !showComposerFormatting) continue;
        const row = doc.createElement('div');
        row.className = 'sm-row';
        row.dataset.shortcutRow = def.id;

        const label = doc.createElement('span');
        label.className = 'sm-label';
        label.textContent = rt.say(def.en, def.vi);
        row.append(label);

        const chord = store.getChord(def.id);
        const keys = formatChordKeys(chord);
        const isRec = recordingId === def.id;
        const isConflict = isRec && pendingSwap?.id === def.id;

        if (def.rebindable) {
          const btn = doc.createElement('button');
          btn.type = 'button';
          btn.className = 'sm-kbd-btn';
          btn.dataset.shortcutAction = def.id;
          btn.dataset.recording = isRec ? '1' : '0';
          btn.dataset.conflict = isConflict ? '1' : '0';
          btn.setAttribute(
            'aria-label',
            rt.say(
              `Change shortcut for ${def.en}`,
              `Đổi phím tắt cho ${def.vi}`,
            ),
          );
          if (isRec) {
            btn.textContent = rt.say('Press keys…', 'Nhấn phím…');
          } else {
            if (store.isOverridden(def.id)) {
              const dot = doc.createElement('span');
              dot.className = 'sm-modified-dot';
              dot.setAttribute('aria-hidden', 'true');
              btn.append(dot);
            }
            if (keys.length) {
              for (const k of keys) {
                const kbd = doc.createElement('kbd');
                kbd.className = 'sm-key';
                kbd.textContent = k;
                btn.append(kbd);
              }
            } else {
              const empty = doc.createElement('span');
              empty.className = 'sm-unbound';
              empty.textContent = '—';
              btn.append(empty);
            }
          }
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (recordingId === def.id) {
              clearRecording();
              render();
              return;
            }
            recordingId = def.id;
            pendingSwap = null;
            setStatus(
              rt.say(
                `Press a new shortcut for "${def.en}" · Backspace to clear · Esc to cancel`,
                `Nhấn tổ hợp phím mới cho "${def.vi}" · Backspace để gỡ · Esc để hủy`,
              ),
              'info',
            );
            render();
            modalEl?.querySelector<HTMLElement>(`[data-shortcut-action="${def.id}"]`)?.focus();
          });
          row.append(btn);
        } else {
          const group = doc.createElement('span');
          group.className = 'sm-kbd-static';
          for (const k of keys) {
            const kbd = doc.createElement('kbd');
            kbd.className = 'sm-key';
            kbd.textContent = k;
            group.append(kbd);
          }
          row.append(group);
        }

        secEl.append(row);
      }

      body.append(secEl);
    }

    card.append(body);
    modalEl.replaceChildren(card);
    if (prevScrollTop > 0) body.scrollTop = prevScrollTop;

    if (focusedAction) {
      modalEl.querySelector<HTMLElement>(`[data-shortcut-action="${focusedAction}"]`)?.focus();
    }
  };

  const ensureModal = (): HTMLElement => {
    if (modalEl?.isConnected) return modalEl;
    const el = doc.createElement('div');
    el.id = ID_SHORTCUT_MODAL;
    el.dataset.open = '0';
    el.setAttribute('aria-hidden', 'true');
    el.addEventListener('mousedown', (e) => {
      if (e.target === el) {
        e.preventDefault();
        close(true);
      }
    });
    (doc.body || doc.documentElement).append(el);
    modalEl = el;
    return el;
  };

  const open = (): void => {
    if (openState) return;
    previousFocus = doc.activeElement;
    clearRecording();
    const el = ensureModal();
    render();
    openState = true;
    el.dataset.open = '1';
    el.setAttribute('aria-hidden', 'false');
    el.querySelector<HTMLElement>('.sm-card')?.focus();
  };

  const close = (restoreFocus = true): void => {
    if (!openState) return;
    openState = false;
    clearRecording();
    if (modalEl) {
      modalEl.dataset.open = '0';
      modalEl.setAttribute('aria-hidden', 'true');
      modalEl.querySelector('.sm-card')?.removeAttribute('role');
    }
    const prev = previousFocus;
    previousFocus = null;
    if (restoreFocus && prev && (prev as HTMLElement).isConnected) {
      try {
        (prev as HTMLElement).focus();
      } catch {}
    }
  };

  const toggle = (): void => {
    if (openState) close(true);
    else open();
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (!openState) return;

    // Recording a new binding takes top priority inside the modal.
    if (recordingId) {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();

      if (event.key === 'Escape') {
        const id = recordingId;
        clearRecording();
        render();
        modalEl?.querySelector<HTMLElement>(`[data-shortcut-action="${id}"]`)?.focus();
        return;
      }
      if ((event.key === 'Backspace' || event.key === 'Delete') && !event.ctrlKey && !event.altKey && !event.shiftKey) {
        const id = recordingId;
        clearRecording();
        store.setBinding(id, '');
        render();
        modalEl?.querySelector<HTMLElement>(`[data-shortcut-action="${id}"]`)?.focus();
        return;
      }

      const chord = eventToChord(event);
      if (!chord) return; // Bare modifier held down

      if (isReservedChord(chord)) {
        setStatus(
          rt.say(
            'That shortcut is reserved by Windows or text editing.',
            'Phím tắt này được dành riêng cho Windows hoặc soạn thảo văn bản.',
          ),
          'danger',
        );
        shakeElement(modalEl?.querySelector<HTMLElement>(`[data-shortcut-action="${recordingId}"]`) ?? null);
        return;
      }

      if (!isBindableChord(chord)) {
        setStatus(
          rt.say(
            'Use Ctrl, Alt, or a function key (F1–F12).',
            'Hãy dùng Ctrl, Alt hoặc phím chức năng (F1–F12).',
          ),
          'danger',
        );
        shakeElement(modalEl?.querySelector<HTMLElement>(`[data-shortcut-action="${recordingId}"]`) ?? null);
        return;
      }

      const conflict = store.findConflict(recordingId, chord);
      if (conflict && !conflict.rebindable) {
        setStatus(
          rt.say(
            `Reserved by "${conflict.en}".`,
            `Phím này dành riêng cho "${conflict.vi}".`,
          ),
          'danger',
        );
        shakeElement(modalEl?.querySelector<HTMLElement>(`[data-shortcut-action="${recordingId}"]`) ?? null);
        return;
      }

      if (conflict && (!pendingSwap || pendingSwap.id !== recordingId || pendingSwap.chord !== chord)) {
        pendingSwap = { id: recordingId, chord, conflict };
        setStatus(
          rt.say(
            `Already used by "${conflict.en}" — press again to swap.`,
            `Đang dùng cho "${conflict.vi}" — nhấn lại để đổi.`,
          ),
          'danger',
        );
        render();
        const btn = modalEl?.querySelector<HTMLElement>(`[data-shortcut-action="${recordingId}"]`) ?? null;
        btn?.focus();
        shakeElement(btn);
        return;
      }

      const id = recordingId;
      const shouldSwap = Boolean(pendingSwap && pendingSwap.id === id && pendingSwap.chord === chord);
      clearRecording();
      store.setBinding(id, chord, { swap: shouldSwap });
      render();
      modalEl?.querySelector<HTMLElement>(`[data-shortcut-action="${id}"]`)?.focus();
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      close(true);
      return;
    }

    // Re-pressing the shortcut-modal chord closes it cleanly.
    if (store.resolveAction(event) === 'shortcut-modal') {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      close(true);
      return;
    }

    // Trap Tab inside the dialog.
    if (event.key === 'Tab') {
      const focusable = getFocusable();
      if (!focusable.length) return;
      const idx = focusable.indexOf(doc.activeElement as HTMLElement);
      event.preventDefault();
      const nextIdx = event.shiftKey
        ? idx <= 0
          ? focusable.length - 1
          : idx - 1
        : idx < 0 || idx >= focusable.length - 1
          ? 0
          : idx + 1;
      focusable[nextIdx]?.focus();
    }
  };

  win.addEventListener('keydown', onKeyDown, true);
  const unsubscribe = store.subscribe(() => {
    if (openState) render();
  });

  return {
    isOpen: () => openState,
    isRecording: () => Boolean(recordingId),
    open,
    close,
    toggle,
    render,
    dispose() {
      win.removeEventListener('keydown', onKeyDown, true);
      unsubscribe();
      close(false);
      modalEl?.remove();
      style.remove();
    },
  };
}
