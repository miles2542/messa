// Auto-refocuses the message composer when Messa regains window focus or
// visibility, without stealing focus from search, dialogs, menus, viewer,
// voice recording, pane resizing, text selection, or click-to-focus targets.
import { findComposerTextbox, isVisible } from '../dom/queries.ts';
import type { Runtime, TimerId } from '../runtime.ts';
import { ATTR_RESIZING, ATTR_UI, ID_PINNED_FALLBACK_MENU } from '../theme/contract.ts';

export const COMPOSER_REFOCUS_DELAY_MS = 70;

export interface ComposerFocusDeps {
  onChatsPage: () => boolean;
  isViewerOpen: () => boolean;
  isModalOpen?: () => boolean;
  settleMs?: number;
}

export interface ComposerFocusHandle {
  focusComposer: () => boolean;
  dispose: () => void;
}

const isThreadPath = (pathname: string): boolean => /^\/messages\/(?:e2ee\/)?t\/[^/?#]+/.test(pathname);
const isCallPath = (pathname: string): boolean => /^\/(?:groupcall|videocall)\b/i.test(pathname);

export function hasBlockingOverlay(doc: Document): boolean {
  if (doc.querySelector('#fmess-account-menu[data-open="1"]')) return true;
  if (doc.querySelector('#fmess-mru-switcher[data-open="1"]')) return true;
  if (doc.querySelector('#fmess-shortcut-modal[data-open="1"]')) return true;
  if (doc.getElementById(ID_PINNED_FALLBACK_MENU)) return true;
  const overlays = doc.querySelectorAll(
    `[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [${ATTR_UI}="search-card"], [${ATTR_UI}="edit-composer"]`,
  );
  for (const el of overlays) {
    if (
      el.closest?.(
        '#fmess-account-menu[data-open="0"], #fmess-shortcut-modal[data-open="0"], #fmess-mru-switcher[data-open="0"]',
      )
    ) {
      continue;
    }
    if (isVisible(el)) return true;
  }
  return false;
}

export function installComposerFocus(rt: Runtime, deps: ComposerFocusDeps): ComposerFocusHandle {
  const { win, doc, loc } = rt;
  const settleMs = deps.settleMs ?? COMPOSER_REFOCUS_DELAY_MS;
  let timer: TimerId | 0 = 0;
  let composing = false;

  const cancelPending = (): void => {
    if (timer) {
      rt.clearTimeout(timer);
      timer = 0;
    }
  };

  const isEligibleForAutoRefocus = (): boolean => {
    if (win.opener || isCallPath(loc.pathname)) return false;
    if (!deps.onChatsPage() || !isThreadPath(loc.pathname)) return false;
    if (doc.hidden) return false;
    if (deps.isViewerOpen() || deps.isModalOpen?.()) return false;
    if (composing) return false;
    if (doc.documentElement?.hasAttribute(ATTR_RESIZING)) return false;
    if (hasBlockingOverlay(doc)) return false;

    const recordCancel = doc.querySelector(`[${ATTR_UI}="record-cancel"]`);
    if (isVisible(recordCancel)) return false;

    const selection = win.getSelection?.()?.toString().trim();
    if (selection) return false;

    const composer = findComposerTextbox(doc);
    if (!composer || !isVisible(composer)) return false;

    const active = doc.activeElement;
    if (active && composer.contains(active)) return false;
    if (active && active !== doc.body && active !== doc.documentElement) {
      const editable = active.closest?.('input, textarea, select, [contenteditable="true"], [role="textbox"]');
      if (editable) return false;
      const interactive = active.closest?.('button, a[href], [role="button"], [role="menuitem"], [role="option"]');
      if (interactive) return false;
    }
    return true;
  };

  const focusComposer = (): boolean => {
    const composer = findComposerTextbox(doc);
    if (!composer || !isVisible(composer)) return false;
    try {
      composer.focus({ preventScroll: true });
    } catch {
      composer.focus();
    }
    return doc.activeElement === composer || composer.contains(doc.activeElement);
  };

  const scheduleRefocus = (): void => {
    cancelPending();
    timer = rt.setTimeout(() => {
      timer = 0;
      if (!isEligibleForAutoRefocus()) return;
      focusComposer();
    }, settleMs);
  };

  const onWindowFocus = (): void => {
    scheduleRefocus();
  };

  const onWindowBlur = (): void => {
    composing = false;
    cancelPending();
  };

  const onVisibilityChange = (): void => {
    if (doc.hidden) {
      cancelPending();
      return;
    }
    scheduleRefocus();
  };

  const onCompositionStart = (): void => {
    composing = true;
    cancelPending();
  };

  const onCompositionEnd = (): void => {
    composing = false;
  };

  win.addEventListener('focus', onWindowFocus);
  win.addEventListener('blur', onWindowBlur);
  doc.addEventListener('visibilitychange', onVisibilityChange);
  win.addEventListener('pointerdown', cancelPending, true);
  win.addEventListener('mousedown', cancelPending, true);
  win.addEventListener('keydown', cancelPending, true);
  doc.addEventListener('compositionstart', onCompositionStart, true);
  doc.addEventListener('compositionend', onCompositionEnd, true);

  return {
    focusComposer,
    dispose() {
      cancelPending();
      win.removeEventListener('focus', onWindowFocus);
      win.removeEventListener('blur', onWindowBlur);
      doc.removeEventListener('visibilitychange', onVisibilityChange);
      win.removeEventListener('pointerdown', cancelPending, true);
      win.removeEventListener('mousedown', cancelPending, true);
      win.removeEventListener('keydown', cancelPending, true);
      doc.removeEventListener('compositionstart', onCompositionStart, true);
      doc.removeEventListener('compositionend', onCompositionEnd, true);
    },
  };
}
