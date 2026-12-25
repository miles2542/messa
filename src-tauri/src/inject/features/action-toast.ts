// Subtle, non-interactive action confirmation pill for verified keyboard & quick actions.
import type { Runtime, TimerId } from '../runtime.ts';
import { ATTR_DARK, ATTR_UI } from '../theme/contract.ts';

export const ID_ACTION_TOAST = 'fmess-action-toast';
export const ID_ACTION_TOAST_STYLE = 'fmess-action-toast-style';
export const DEFAULT_TOAST_DURATION_MS = 1800;

export type ActionToastIcon = 'sound-on' | 'sound-off' | 'mute' | 'unmute' | 'dnd' | 'check';

export interface ActionToastOptions {
  icon?: ActionToastIcon;
  durationMs?: number;
}

export interface ActionToastDeps {
  isViewerOpen?: () => boolean;
}

export interface ActionToastHandle {
  show: (message: string, opts?: ActionToastOptions) => void;
  hide: () => void;
  dispose: () => void;
}

const ICON_SVG: Record<ActionToastIcon, string> = {
  'sound-on':
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>',
  'sound-off':
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/></svg>',
  mute:
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.7 3A6 6 0 0 1 18 8a21.3 21.3 0 0 0 .6 5"/><path d="M17 17H3s3-2 3-9a4.67 4.67 0 0 1 .3-1.7"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/><line x1="2" y1="2" x2="22" y2="22"/></svg>',
  unmute:
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>',
  dnd:
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>',
  check:
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>',
};

const isDarkMode = (doc: Document, win: Window): boolean => {
  if (doc.documentElement?.hasAttribute(ATTR_DARK)) return true;
  if (doc.documentElement?.classList?.contains('__fb-dark-mode')) return true;
  if (doc.documentElement?.classList?.contains('__fb-light-mode')) return false;
  if (typeof win.__fmessDark === 'boolean') return win.__fmessDark;
  return win.matchMedia?.('(prefers-color-scheme: dark)').matches === true;
};

const TOAST_CSS = `
#${ID_ACTION_TOAST} {
  --at-ease: cubic-bezier(0.23, 1, 0.32, 1);
  --at-bg: rgba(255, 255, 255, 0.9);
  --at-border: rgba(15, 23, 42, 0.12);
  --at-shadow: 0 10px 28px rgba(15, 23, 42, 0.14), 0 2px 6px rgba(15, 23, 42, 0.06), inset 0 1px 0 rgba(255, 255, 255, 0.72);
  --at-text: #0f172a;
  --at-icon: #4f46e5;

  position: fixed !important;
  z-index: 2147483635 !important;
  pointer-events: none !important;
  user-select: none !important;
  display: inline-flex !important;
  align-items: center !important;
  gap: 8px !important;
  max-width: min(380px, calc(100vw - 32px)) !important;
  padding: 7px 14px !important;
  border-radius: 999px !important;
  box-sizing: border-box !important;
  background: var(--at-bg) !important;
  backdrop-filter: blur(18px) saturate(160%) !important;
  -webkit-backdrop-filter: blur(18px) saturate(160%) !important;
  border: 1px solid var(--at-border) !important;
  box-shadow: var(--at-shadow) !important;
  color: var(--at-text) !important;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif !important;
  font-size: 12.5px !important;
  font-weight: 560 !important;
  line-height: 1.3 !important;
  white-space: nowrap !important;
  overflow: hidden !important;
  text-overflow: ellipsis !important;
  opacity: 0 !important;
  transform: translate3d(-50%, -4px, 0) scale(0.97) !important;
  transition: opacity 120ms var(--at-ease), transform 140ms var(--at-ease) !important;
}
#${ID_ACTION_TOAST}[data-dark="1"],
html:is([${ATTR_DARK}], .__fb-dark-mode) #${ID_ACTION_TOAST} {
  --at-bg: rgba(22, 24, 32, 0.9);
  --at-border: rgba(255, 255, 255, 0.14);
  --at-shadow: 0 12px 32px rgba(0, 0, 0, 0.48), 0 2px 8px rgba(0, 0, 0, 0.3), inset 0 1px 0 rgba(255, 255, 255, 0.08);
  --at-text: #f8fafc;
  --at-icon: #818cf8;
}
#${ID_ACTION_TOAST}[data-visible="1"] {
  opacity: 1 !important;
  transform: translate3d(-50%, 0, 0) scale(1) !important;
}
#${ID_ACTION_TOAST} .fmess-at-icon {
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
  flex: none !important;
  color: var(--at-icon) !important;
}
#${ID_ACTION_TOAST} .fmess-at-text {
  overflow: hidden !important;
  text-overflow: ellipsis !important;
}
html[data-fmess-motion="off"] #${ID_ACTION_TOAST} {
  transition-duration: 0.01ms !important;
  transform: translate3d(-50%, 0, 0) !important;
}
@media (prefers-reduced-motion: reduce) {
  html:not([data-fmess-motion="on"]) #${ID_ACTION_TOAST} {
    transform: translate3d(-50%, 0, 0) !important;
    transition: opacity 100ms ease !important;
  }
}
`;

export function installActionToast(rt: Runtime, deps?: ActionToastDeps): ActionToastHandle {
  const { win, doc } = rt;

  const style = doc.createElement('style');
  style.id = ID_ACTION_TOAST_STYLE;
  style.textContent = TOAST_CSS;
  rt.withRoot((root) => root.append(style));

  let pill: HTMLDivElement | null = null;
  let iconEl: HTMLSpanElement | null = null;
  let textEl: HTMLSpanElement | null = null;
  let dismissTimer: TimerId | 0 = 0;
  let cleanupTimer: TimerId | 0 = 0;
  let visible = false;

  const clearTimers = (): void => {
    if (dismissTimer) {
      rt.clearTimeout(dismissTimer);
      dismissTimer = 0;
    }
    if (cleanupTimer) {
      rt.clearTimeout(cleanupTimer);
      cleanupTimer = 0;
    }
  };

  const ensurePill = (): HTMLDivElement => {
    if (pill?.isConnected) return pill;
    pill = doc.createElement('div');
    pill.id = ID_ACTION_TOAST;
    pill.setAttribute('role', 'status');
    pill.setAttribute('aria-live', 'polite');
    pill.dataset.visible = '0';
    iconEl = doc.createElement('span');
    iconEl.className = 'fmess-at-icon';
    iconEl.setAttribute('aria-hidden', 'true');
    textEl = doc.createElement('span');
    textEl.className = 'fmess-at-text';
    pill.append(iconEl, textEl);
    (doc.body || doc.documentElement).append(pill);
    return pill;
  };

  const positionPill = (el: HTMLDivElement): void => {
    const vw = win.innerWidth || 1200;
    const header = doc.querySelector<HTMLElement>(`[${ATTR_UI}="chat-header"]`);
    const headerRect = header?.getBoundingClientRect();
    const main = doc.querySelector<HTMLElement>('[role="main"]');
    const mainRect = main?.getBoundingClientRect();
    const anchorRect =
      headerRect && headerRect.width > 0 ? headerRect : mainRect && mainRect.width > 0 ? mainRect : null;
    const rawCenterX = anchorRect ? anchorRect.left + anchorRect.width / 2 : vw / 2;
    const measuredW = el.getBoundingClientRect().width;
    const halfW = Math.min((measuredW > 0 ? measuredW : 160) / 2, Math.max(0, (vw - 32) / 2));
    const centerX = Math.round(Math.max(halfW + 12, Math.min(vw - halfW - 12, rawCenterX)));

    let bandPx = 0;
    try {
      const rawBand =
        typeof win.getComputedStyle === 'function' && doc.documentElement
          ? win.getComputedStyle(doc.documentElement).getPropertyValue('--tm-band')
          : '';
      const parsed = Number.parseFloat(rawBand);
      if (Number.isFinite(parsed) && parsed > 0) bandPx = parsed;
    } catch {}

    const headerBottom = headerRect && headerRect.height > 0 ? headerRect.bottom : 0;
    const top = Math.round(Math.max(headerBottom + 12, bandPx + 14));

    el.style.left = `${centerX}px`;
    el.style.top = `${top}px`;
  };

  const hide = (): void => {
    clearTimers();
    if (!visible && !pill) return;
    visible = false;
    if (pill) {
      pill.dataset.visible = '0';
      cleanupTimer = rt.setTimeout(() => {
        cleanupTimer = 0;
        if (!visible && pill) {
          pill.remove();
          pill = null;
          iconEl = null;
          textEl = null;
        }
      }, 150);
    }
  };

  const show = (message: string, opts?: ActionToastOptions): void => {
    const trimmed = message.trim();
    if (!trimmed) return;
    if (deps?.isViewerOpen?.()) {
      hide();
      return;
    }
    clearTimers();
    const el = ensurePill();
    el.dataset.dark = isDarkMode(doc, win) ? '1' : '0';
    const icon = opts?.icon;
    if (iconEl) {
      if (icon && icon in ICON_SVG) {
        iconEl.innerHTML = ICON_SVG[icon];
        iconEl.style.display = '';
      } else {
        iconEl.innerHTML = '';
        iconEl.style.display = 'none';
      }
    }
    if (textEl) textEl.textContent = trimmed;
    positionPill(el);
    visible = true;
    rt.requestAnimationFrame(() => {
      if (visible && pill) pill.dataset.visible = '1';
    });
    const duration =
      typeof opts?.durationMs === 'number' && Number.isFinite(opts.durationMs) && opts.durationMs > 0
        ? Math.round(opts.durationMs)
        : DEFAULT_TOAST_DURATION_MS;
    dismissTimer = rt.setTimeout(() => {
      dismissTimer = 0;
      hide();
    }, duration);
  };

  return {
    show,
    hide,
    dispose() {
      clearTimers();
      visible = false;
      pill?.remove();
      pill = null;
      iconEl = null;
      textEl = null;
      style.remove();
    },
  };
}
