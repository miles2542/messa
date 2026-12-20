import type { Runtime } from '../runtime.ts';
import { ATTR_MAIN, ATTR_OVERLAY_SCROLLBARS, ID_SCROLL_INDICATOR } from '../theme/contract.ts';

export interface ScrollbarsHandle {
  getLastScrollAt: () => number;
}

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
    html[${ATTR_MAIN}]:not([${ATTR_OVERLAY_SCROLLBARS}]) ::-webkit-scrollbar, html[${ATTR_MAIN}]:not([${ATTR_OVERLAY_SCROLLBARS}])::-webkit-scrollbar { width: 0; height: 0; }
    #${ID_SCROLL_INDICATOR} {
      position: fixed; z-index: 2147483646; top: 0; left: 0; width: 6px; border-radius: 3px;
      background: rgba(128, 128, 128, 0.55); pointer-events: none;
      opacity: 0; transition: opacity 0.3s;
      /* A layer of its own: moving it neither lays out nor repaints the page. */
      will-change: transform, opacity;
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
  let indicatorHeight = 0;
  let coverScroller: Element | null = null;
  let coverCheckedAt = -Infinity;
  let covered = false;

  const drawIndicator = (now: number): void => {
    indicatorFrame = 0;
    const scroller = scrolled;
    scrolled = null;
    if (!scroller?.isConnected) return;
    const range = scroller.scrollHeight - scroller.clientHeight;
    if (range <= 1) return;
    const box = scroller.getBoundingClientRect();
    const height = Math.max(24, (box.height * scroller.clientHeight) / scroller.scrollHeight);
    const top = box.top + ((box.height - height) * scroller.scrollTop) / range;
    if (scroller !== coverScroller || now - coverCheckedAt > 250) {
      coverScroller = scroller;
      coverCheckedAt = now;
      covered = [top + 2, top + height / 2, top + height - 2].some((y) => {
        const el = doc.elementFromPoint(box.right - 6, y);
        return Boolean(el && !scroller.contains(el));
      });
    }
    rt.clearTimeout(hideIndicator);
    if (covered) {
      indicator.style.opacity = '0';
      return;
    }
    if (height !== indicatorHeight) {
      indicatorHeight = height;
      indicator.style.height = `${height}px`;
    }
    indicator.style.transform = `translate(${box.right - 9}px, ${top}px)`;
    indicator.style.opacity = '1';
    hideIndicator = rt.setTimeout(() => {
      indicator.style.opacity = '0';
      coverScroller = null;
    }, 800);
  };

  doc.addEventListener(
    'scroll',
    (event) => {
      lastScrollAt = perf.now();
      if (overlayScrollbars || win.opener || !(event.target instanceof Element)) return;
      scrolled = event.target;
      if (!indicatorFrame) indicatorFrame = rt.requestAnimationFrame(drawIndicator);
    },
    { capture: true, passive: true },
  );

  return {
    getLastScrollAt: () => lastScrollAt,
  };
}
