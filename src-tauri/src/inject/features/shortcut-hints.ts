// Hold-Ctrl 1–9 sidebar/search badges (default 140 ms hold delay, zero flicker on quick taps)
// and live hover tooltip shortcut hints for shortcut-bound UI buttons.
import { chatLinks, isVisible } from '../dom/queries.ts';
import type { Runtime, TimerId } from '../runtime.ts';
import { ATTR_DARK, ATTR_UI, ID_ACCOUNT } from '../theme/contract.ts';
import { extractThreadKey } from './mru-switcher.ts';
import { formatChordInline, type ShortcutActionId, type ShortcutBindingStore } from './shortcut-registry.ts';

export const CTRL_HOLD_DELAY_MS = 140;
export const MAX_CTRL_HOLD_DELAY_MS = 1000;
export const ID_HINTS_STYLE = 'fmess-shortcut-hints-style';
export const ID_BADGE_LAYER = 'fmess-ctrl-jump-badges';

export interface JumpTargetResolution {
  targets: HTMLElement[];
  clipRect?: DOMRect | null;
  suppressed?: boolean;
}

export interface ShortcutHintsDeps {
  onChatsPage: () => boolean;
  isOverlayActive: () => boolean;
  holdDelayMs?: number | null;
  resolveJumpTargets?: () => JumpTargetResolution;
}

export interface ShortcutHintsHandle {
  hideBadges: () => void;
  setHoldDelayMs: (delayMs: number | null | undefined) => void;
  dispose: () => void;
}

export function normalizeHoldDelayMs(value: number | null | undefined): number {
  if (value === null || value === undefined) return CTRL_HOLD_DELAY_MS;
  const n = Number(value);
  if (!Number.isFinite(n)) return CTRL_HOLD_DELAY_MS;
  if (n <= 0) return 0;
  return Math.min(MAX_CTRL_HOLD_DELAY_MS, Math.max(1, Math.round(n)));
}

const UI_MARK_TO_ACTION: Readonly<Record<string, ShortcutActionId>> = {
  'voice-clip': 'voice-clip',
  attach: 'attach-file',
  sticker: 'sticker-picker',
  gif: 'gif-picker',
  emoji: 'emoji-picker',
  info: 'toggle-info',
};

const isDarkMode = (doc: Document, win: Window): boolean => {
  if (doc.documentElement.hasAttribute(ATTR_DARK)) return true;
  if (doc.documentElement.classList?.contains('__fb-dark-mode')) return true;
  if (doc.documentElement.classList?.contains('__fb-light-mode')) return false;
  if (typeof win.__fmessDark === 'boolean') return win.__fmessDark;
  return win.matchMedia?.('(prefers-color-scheme: dark)').matches === true;
};

export function installShortcutHints(
  rt: Runtime,
  store: ShortcutBindingStore,
  deps: ShortcutHintsDeps,
): ShortcutHintsHandle {
  const { win, doc } = rt;
  let holdDelayMs = normalizeHoldDelayMs(deps.holdDelayMs);

  const style = doc.createElement('style');
  style.id = ID_HINTS_STYLE;
  style.textContent = `
    #${ID_BADGE_LAYER} {
      --hb-ease: cubic-bezier(0.23, 1, 0.32, 1);
      position: fixed;
      inset: 0;
      z-index: 2147483640;
      pointer-events: none;
    }
    #${ID_BADGE_LAYER} .fmess-jump-badge {
      position: fixed;
      min-width: 22px;
      height: 22px;
      padding: 0 5px;
      border-radius: 6px;
      box-sizing: border-box;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif;
      font-size: 11px;
      font-weight: 650;
      font-variant-numeric: tabular-nums;
      line-height: 1;
      background: #ffffff;
      color: #1e293b;
      border: 1px solid rgba(15, 23, 42, 0.16);
      box-shadow: 0 1.5px 0 rgba(15, 23, 42, 0.14), 0 2px 6px rgba(15, 23, 42, 0.08);
      pointer-events: none;
      opacity: 0;
      transform: translate3d(0, 0, 0) scale(0.95);
      transition: opacity 80ms var(--hb-ease), transform 80ms var(--hb-ease);
    }
    #${ID_BADGE_LAYER} .fmess-jump-badge[data-active="1"] {
      background: var(--hb-active-bg, #eef2ff);
      color: var(--hb-active-text, #4338ca);
      border-color: var(--hb-active-border, rgba(79, 70, 229, 0.34));
      box-shadow: 0 1.5px 0 rgba(79, 70, 229, 0.2), 0 2px 6px rgba(79, 70, 229, 0.1);
    }
    #${ID_BADGE_LAYER}[data-dark="1"] .fmess-jump-badge {
      background: #262a33;
      color: #f1f5f9;
      border-color: rgba(255, 255, 255, 0.16);
      box-shadow: 0 1.5px 0 rgba(0, 0, 0, 0.56), 0 2px 8px rgba(0, 0, 0, 0.42);
    }
    #${ID_BADGE_LAYER}[data-dark="1"] .fmess-jump-badge[data-active="1"] {
      background: var(--hb-active-bg, #252842);
      color: var(--hb-active-text, #c7d2fe);
      border-color: var(--hb-active-border, rgba(129, 140, 248, 0.42));
      box-shadow: 0 1.5px 0 rgba(0, 0, 0, 0.6), 0 2px 8px rgba(0, 0, 0, 0.45);
    }
    #${ID_BADGE_LAYER}[data-visible="1"] .fmess-jump-badge {
      opacity: 1;
      transform: translate3d(0, 0, 0) scale(1);
      transition: opacity 125ms var(--hb-ease), transform 125ms var(--hb-ease);
    }
    [${ATTR_UI}="tooltip-kbd"] {
      position: fixed;
      z-index: 2147483645;
      display: inline-flex;
      align-items: center;
      padding: 2px 6px;
      border-radius: 5px;
      background: rgba(15, 23, 42, 0.92);
      color: #f8fafc;
      border: 1px solid rgba(255, 255, 255, 0.14);
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.28);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif;
      font-size: 11px;
      font-weight: 550;
      font-variant-numeric: tabular-nums;
      line-height: 1.3;
      white-space: nowrap;
      pointer-events: none;
    }
    html[data-fmess-motion="off"] #${ID_BADGE_LAYER} .fmess-jump-badge {
      transition-duration: 0.01ms !important;
      transform: none !important;
    }
    @media (prefers-reduced-motion: reduce) {
      html:not([data-fmess-motion="on"]) #${ID_BADGE_LAYER} .fmess-jump-badge {
        transform: none !important;
        transition: opacity 100ms ease !important;
      }
    }
  `;
  rt.withRoot((root) => root.append(style));

  // --- 1. Hold-Ctrl 1–9 sidebar badges ---
  let badgeLayer: HTMLElement | null = null;
  let holdTimer: TimerId | 0 = 0;
  let hideTimer: TimerId | 0 = 0;
  let badgesShown = false;

  const clearHoldTimer = (): void => {
    if (holdTimer) {
      rt.clearTimeout(holdTimer);
      holdTimer = 0;
    }
  };

  const clearHideTimer = (): void => {
    if (hideTimer) {
      rt.clearTimeout(hideTimer);
      hideTimer = 0;
    }
  };

  const hideBadges = (): void => {
    clearHoldTimer();
    if (!badgesShown && !badgeLayer) return;
    badgesShown = false;
    if (badgeLayer) {
      badgeLayer.dataset.visible = '0';
      clearHideTimer();
      hideTimer = rt.setTimeout(() => {
        hideTimer = 0;
        if (!badgesShown && badgeLayer) badgeLayer.replaceChildren();
      }, 95);
    }
  };

  const showBadges = (): void => {
    if (holdDelayMs === 0 || !deps.onChatsPage() || deps.isOverlayActive()) return;
    const resolved = deps.resolveJumpTargets?.();
    if (resolved?.suppressed) return;
    const targets = (resolved ? resolved.targets : chatLinks(doc)).slice(0, 9);
    if (!targets.length) return;
    const clipRect = resolved?.clipRect ?? null;
    clearHideTimer();
    if (!badgeLayer?.isConnected) {
      badgeLayer = doc.createElement('div');
      badgeLayer.id = ID_BADGE_LAYER;
      badgeLayer.setAttribute('aria-hidden', 'true');
      badgeLayer.dataset.visible = '0';
      (doc.body || doc.documentElement).append(badgeLayer);
    }
    badgeLayer.dataset.dark = isDarkMode(doc, win) ? '1' : '0';
    badgeLayer.replaceChildren();
    const activeKey = extractThreadKey(rt.loc.pathname);
    const frag = doc.createDocumentFragment();
    let placed = 0;
    targets.forEach((target, idx) => {
      const rect = target.getBoundingClientRect();
      if (
        rect.width <= 0 ||
        rect.height <= 0 ||
        rect.bottom < 0 ||
        rect.top > win.innerHeight ||
        rect.right <= 0 ||
        rect.left >= win.innerWidth
      ) {
        return;
      }
      if (
        clipRect &&
        clipRect.width > 0 &&
        clipRect.height > 0 &&
        (rect.bottom <= clipRect.top + 4 || rect.top >= clipRect.bottom - 4)
      ) {
        return;
      }
      const badge = doc.createElement('span');
      badge.className = 'fmess-jump-badge';
      const href =
        (target as HTMLAnchorElement).href ||
        target.getAttribute('href') ||
        target.querySelector<HTMLAnchorElement>('a[href*="/messages/"]')?.getAttribute('href') ||
        '';
      const linkKey = extractThreadKey(href);
      if (activeKey && linkKey === activeKey) badge.dataset.active = '1';
      badge.textContent = String(idx + 1);
      // Trailing keycap on the right edge of the row; gracefully tucks bottom-right on narrow rails.
      const narrow = rect.width < 96;
      const rightBound = clipRect && clipRect.width > 0 ? Math.min(rect.right, clipRect.right) : rect.right;
      const left = Math.max(4, narrow ? Math.round(rightBound - 26) : Math.round(rightBound - 34));
      const rawTop = narrow
        ? Math.round(rect.bottom - 26)
        : Math.round(rect.top + Math.max(4, (rect.height - 22) / 2));
      const topMin = clipRect && clipRect.height > 0 ? Math.max(4, Math.round(clipRect.top + 4)) : 4;
      const topMax =
        clipRect && clipRect.height > 0
          ? Math.min(win.innerHeight - 26, Math.round(clipRect.bottom - 26))
          : win.innerHeight - 26;
      const top = topMax >= topMin ? Math.max(topMin, Math.min(topMax, rawTop)) : rawTop;
      badge.style.left = `${left}px`;
      badge.style.top = `${top}px`;
      frag.append(badge);
      placed += 1;
    });
    if (!placed) return;
    badgeLayer.append(frag);
    badgesShown = true;
    // Trigger CSS transition on next frame from scale(0.95)/opacity:0 -> 1.
    rt.requestAnimationFrame(() => {
      if (badgesShown && badgeLayer) badgeLayer.dataset.visible = '1';
    });
  };

  const setHoldDelayMs = (delayMs: number | null | undefined): void => {
    holdDelayMs = normalizeHoldDelayMs(delayMs);
    if (holdDelayMs === 0) hideBadges();
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Control' && !event.altKey && !event.shiftKey && !event.metaKey) {
      if (holdDelayMs === 0 || event.repeat || badgesShown || holdTimer) return;
      if (!deps.onChatsPage() || deps.isOverlayActive()) return;
      holdTimer = rt.setTimeout(() => {
        holdTimer = 0;
        showBadges();
      }, holdDelayMs);
      return;
    }
    // Any non-Control key immediately cancels the hold timer or dismisses badges.
    hideBadges();
  };

  const onKeyUp = (event: KeyboardEvent): void => {
    if (event.key === 'Control') hideBadges();
  };

  const onVisibilityChange = (): void => {
    if (doc.hidden) hideBadges();
  };

  win.addEventListener('keydown', onKeyDown, true);
  win.addEventListener('keyup', onKeyUp, true);
  win.addEventListener('blur', hideBadges);
  win.addEventListener('mousedown', hideBadges, true);
  win.addEventListener('scroll', hideBadges, true);
  win.addEventListener('wheel', hideBadges, { capture: true, passive: true });
  doc.addEventListener('visibilitychange', onVisibilityChange);

  // --- 2. Hover tooltip shortcut hints ---
  let hoveredAction: ShortcutActionId | null = null;
  let tooltipRaf = 0;
  let tooltipChip: HTMLElement | null = null;
  let observerConnected = false;

  const actionForElement = (el: Element | null): ShortcutActionId | null => {
    if (!el) return null;
    const marked = el.closest(`[${ATTR_UI}]`);
    const mark = marked?.getAttribute(ATTR_UI);
    if (mark && mark in UI_MARK_TO_ACTION) return UI_MARK_TO_ACTION[mark]!;
    if (el.closest(`#${ID_ACCOUNT}`)) return 'account-menu';
    return null;
  };

  const clearInjectedTooltips = (): void => {
    tooltipChip?.remove();
    tooltipChip = null;
  };

  const syncAccountTitle = (): void => {
    const btn = doc.getElementById(ID_ACCOUNT);
    if (!btn) return;
    const chord = formatChordInline(store.getChord('account-menu'));
    const base = rt.say('Account', 'Tài khoản');
    btn.title = chord ? `${base} (${chord})` : base;
  };

  const syncTooltip = (): void => {
    tooltipRaf = 0;
    if (!hoveredAction || hoveredAction === 'account-menu') {
      clearInjectedTooltips();
      return;
    }
    const chord = formatChordInline(store.getChord(hoveredAction));
    if (!chord) {
      clearInjectedTooltips();
      return;
    }
    const tooltips = [...doc.querySelectorAll<HTMLElement>('[role="tooltip"]')].filter(isVisible);
    const tip = tooltips.at(-1);
    if (!tip) {
      clearInjectedTooltips();
      return;
    }
    if (!tooltipChip?.isConnected) {
      tooltipChip = doc.createElement('span');
      tooltipChip.setAttribute(ATTR_UI, 'tooltip-kbd');
      tooltipChip.setAttribute('aria-hidden', 'true');
      (doc.body || doc.documentElement).append(tooltipChip);
    }
    if (tooltipChip.textContent !== chord) tooltipChip.textContent = chord;
    const rect = tip.getBoundingClientRect();
    const chipRect = tooltipChip.getBoundingClientRect();
    const chipW = chipRect.width || 64;
    const chipH = chipRect.height || 20;
    const margin = 6;
    const left =
      rect.right + margin + chipW <= win.innerWidth - 4
        ? Math.round(rect.right + margin)
        : Math.max(4, Math.round(rect.left - margin - chipW));
    const top = Math.max(4, Math.min(win.innerHeight - chipH - 4, Math.round(rect.top + (rect.height - chipH) / 2)));
    tooltipChip.style.left = `${left}px`;
    tooltipChip.style.top = `${top}px`;
  };

  const scheduleTooltipSync = (): void => {
    if (!hoveredAction || tooltipRaf) return;
    tooltipRaf = rt.requestAnimationFrame(syncTooltip);
  };

  const tooltipObserver =
    typeof MutationObserver === 'function'
      ? new MutationObserver(() => {
          if (hoveredAction && hoveredAction !== 'account-menu') scheduleTooltipSync();
        })
      : null;

  const connectTooltipObserver = (): void => {
    if (!tooltipObserver || observerConnected) return;
    const target = doc.body || doc.documentElement;
    if (!target) return;
    tooltipObserver.observe(target, { childList: true, subtree: true });
    observerConnected = true;
  };

  const disconnectTooltipObserver = (): void => {
    if (!tooltipObserver || !observerConnected) return;
    tooltipObserver.disconnect();
    observerConnected = false;
  };

  const onPointerOver = (event: PointerEvent): void => {
    if (event.pointerType && event.pointerType !== 'mouse' && event.pointerType !== 'pen') return;
    const target = event.target instanceof Element ? event.target : null;
    const next = actionForElement(target);
    if (next === hoveredAction) return;
    hoveredAction = next;
    clearInjectedTooltips();
    if (hoveredAction === 'account-menu') {
      disconnectTooltipObserver();
      syncAccountTitle();
    } else if (hoveredAction) {
      connectTooltipObserver();
      scheduleTooltipSync();
    } else {
      disconnectTooltipObserver();
    }
  };

  const onPointerOut = (event: PointerEvent): void => {
    if (!hoveredAction) return;
    const related = event.relatedTarget instanceof Element ? event.relatedTarget : null;
    if (actionForElement(related) === hoveredAction) return;
    hoveredAction = null;
    disconnectTooltipObserver();
    clearInjectedTooltips();
  };

  rt.withRoot(() => {
    syncAccountTitle();
  });

  doc.addEventListener('pointerover', onPointerOver, true);
  doc.addEventListener('pointerout', onPointerOut, true);
  const unsubscribe = store.subscribe(() => {
    syncAccountTitle();
    if (hoveredAction && hoveredAction !== 'account-menu') scheduleTooltipSync();
  });

  return {
    hideBadges,
    setHoldDelayMs,
    dispose() {
      hideBadges();
      clearInjectedTooltips();
      if (tooltipRaf) rt.cancelAnimationFrame(tooltipRaf);
      disconnectTooltipObserver();
      win.removeEventListener('keydown', onKeyDown, true);
      win.removeEventListener('keyup', onKeyUp, true);
      win.removeEventListener('blur', hideBadges);
      win.removeEventListener('mousedown', hideBadges, true);
      win.removeEventListener('scroll', hideBadges, true);
      win.removeEventListener('wheel', hideBadges, true);
      doc.removeEventListener('visibilitychange', onVisibilityChange);
      doc.removeEventListener('pointerover', onPointerOver, true);
      doc.removeEventListener('pointerout', onPointerOut, true);
      unsubscribe();
      badgeLayer?.remove();
      style.remove();
    },
  };
}
