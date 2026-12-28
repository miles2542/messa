import type { Runtime } from '../runtime.ts';
import {
  ATTR_LIST_PANE,
  ATTR_MAIN,
  ATTR_OVERLAY_SCROLLBARS,
  ATTR_UI,
  ID_SCROLL_INDICATOR,
  ID_SPLASH,
  bumpPerfStat,
} from '../theme/contract.ts';

export interface ScrollbarsHandle {
  getLastScrollAt: () => number;
}

const OVERLAY_SELECTOR = `[role="dialog"], [role="menu"], [${ATTR_UI}="search-card"]`;
const UNCOVERED_SCROLLER_SELECTOR = `[${ATTR_LIST_PANE}], [role="log"]`;

export function installScrollbars(rt: Runtime): ScrollbarsHandle {
  const { win, doc, perf } = rt;
  let overlayScrollbars = false;

  const measureScrollbars = (root: HTMLElement): void => {
    const host = doc.createElement('div');
    host.style.cssText = 'position: absolute; top: -200px; left: 0; width: 0; height: 0; overflow: hidden;';
    const box = doc.createElement('div');
    box.style.cssText = 'width: 100px; height: 100px; overflow: scroll;';
    host.attachShadow({ mode: 'closed' }).append(box);
    root.append(host);
    overlayScrollbars = box.offsetWidth === box.clientWidth;
    host.remove();
    root.toggleAttribute(ATTR_OVERLAY_SCROLLBARS, overlayScrollbars);
  };

  if (!win.opener) {
    rt.withRoot((root) => {
      root.setAttribute(ATTR_MAIN, '');
      measureScrollbars(root);
    });
  }

  const scrollStyle = doc.createElement('style');
  scrollStyle.textContent = `
    html[${ATTR_MAIN}][${ATTR_OVERLAY_SCROLLBARS}], html[${ATTR_MAIN}][${ATTR_OVERLAY_SCROLLBARS}] * { scrollbar-width: thin !important; }
    html[${ATTR_MAIN}]:not([${ATTR_OVERLAY_SCROLLBARS}]), html[${ATTR_MAIN}]:not([${ATTR_OVERLAY_SCROLLBARS}]) * { scrollbar-width: none !important; }
    html[${ATTR_MAIN}]:not([${ATTR_OVERLAY_SCROLLBARS}]) ::-webkit-scrollbar, html[${ATTR_MAIN}]:not([${ATTR_OVERLAY_SCROLLBARS}])::-webkit-scrollbar { width: 0; height: 0; display: none; }
    #${ID_SCROLL_INDICATOR} {
      position: fixed; z-index: 2147483646; top: 0; left: 0; width: 6px; border-radius: 3px;
      background: rgba(128, 128, 128, 0.55); pointer-events: none;
      opacity: 0; transition: opacity 0.3s;
      contain: layout style size paint;
    }
  `;
  rt.withRoot((root) => root.append(scrollStyle));

  const indicator = doc.createElement('div');
  indicator.id = ID_SCROLL_INDICATOR;
  rt.withRoot((root) => root.append(indicator));

  let lastScrollAt = -Infinity;
  let hideIndicator: ReturnType<typeof rt.setTimeout> | undefined;
  let scrolled: Element | null = null;
  let indicatorFrame = 0;
  let indicatorVisible = false;
  let indicatorHeight = 0;
  let indicatorTransform = '';
  let coverScroller: Element | null = null;
  let cachedBox: DOMRect | null = null;
  let coverChecked = false;
  let covered = false;

  const isSplashActive = (): boolean => Boolean(doc.getElementById(ID_SPLASH)?.isConnected);

  const resetCover = (): void => {
    coverScroller = null;
    cachedBox = null;
    coverChecked = false;
    covered = false;
  };

  const setIndicatorVisible = (visible: boolean): void => {
    if (indicatorVisible === visible) return;
    indicatorVisible = visible;
    indicator.style.willChange = visible ? 'transform, opacity' : 'auto';
    indicator.style.opacity = visible ? '1' : '0';
    bumpPerfStat('scrollbarIndicatorWrites', win);
  };

  const drawIndicator = (): void => {
    indicatorFrame = 0;
    const scroller = scrolled;
    scrolled = null;
    if (!scroller?.isConnected || isSplashActive()) {
      rt.clearTimeout(hideIndicator);
      resetCover();
      setIndicatorVisible(false);
      return;
    }
    const range = scroller.scrollHeight - scroller.clientHeight;
    if (range <= 1) {
      rt.clearTimeout(hideIndicator);
      resetCover();
      setIndicatorVisible(false);
      return;
    }
    if (scroller !== coverScroller) {
      coverScroller = scroller;
      cachedBox = null;
      coverChecked = false;
      covered = false;
    }
    const box = cachedBox ?? (cachedBox = scroller.getBoundingClientRect());
    const roundedHeight = Math.round(Math.max(24, (box.height * scroller.clientHeight) / scroller.scrollHeight));
    const heightChanged = indicatorHeight === 0 || Math.abs(roundedHeight - indicatorHeight) >= 2;
    const effectiveHeight = heightChanged ? roundedHeight : indicatorHeight;
    const top = box.top + ((box.height - effectiveHeight) * scroller.scrollTop) / range;
    const x = Math.round(box.right - 9);
    const y = Math.round(top);
    if (!coverChecked) {
      const overlayOpen = Boolean(doc.querySelector(OVERLAY_SELECTOR)?.isConnected);
      const isMainScroller = Boolean(scroller.closest(UNCOVERED_SCROLLER_SELECTOR));
      if (overlayOpen || !isMainScroller) {
        coverChecked = true;
        bumpPerfStat('scrollbarHitTests', win);
        covered = [top + 2, top + effectiveHeight / 2, top + effectiveHeight - 2].some((sampleY) => {
          const el = doc.elementFromPoint(box.right - 6, sampleY);
          return Boolean(el && !scroller.contains(el));
        });
      }
    }
    rt.clearTimeout(hideIndicator);
    if (covered) {
      setIndicatorVisible(false);
      hideIndicator = rt.setTimeout(resetCover, 800);
      return;
    }
    if (heightChanged) {
      indicatorHeight = roundedHeight;
      indicator.style.height = `${roundedHeight}px`;
      bumpPerfStat('scrollbarIndicatorWrites', win);
    }
    const transform = `translate3d(${x}px, ${y}px, 0)`;
    if (transform !== indicatorTransform) {
      indicatorTransform = transform;
      indicator.style.transform = transform;
      bumpPerfStat('scrollbarIndicatorWrites', win);
    }
    setIndicatorVisible(true);
    hideIndicator = rt.setTimeout(() => {
      setIndicatorVisible(false);
      resetCover();
    }, 800);
  };

  doc.addEventListener(
    'scroll',
    (event) => {
      if (isSplashActive()) return;
      lastScrollAt = perf.now();
      if (overlayScrollbars || win.opener || !(event.target instanceof Element)) return;
      scrolled = event.target;
      if (!indicatorFrame) indicatorFrame = rt.requestAnimationFrame(drawIndicator);
    },
    { capture: true, passive: true },
  );

  if (typeof win.addEventListener === 'function') {
    win.addEventListener('resize', resetCover, { passive: true });
  }

  return {
    getLastScrollAt: () => lastScrollAt,
  };
}
