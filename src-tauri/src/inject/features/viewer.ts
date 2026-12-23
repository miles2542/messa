import type { Runtime } from '../runtime.ts';
import { markAttr, unmarkAttr } from '../theme/contract.ts';

export interface ViewerZoomState {
  img: HTMLImageElement;
  src: string;
  page: string;
  base: DOMRect;
  stage: { left: number; top: number; right: number; bottom: number };
  scale: number;
  x: number;
  y: number;
}

export interface ViewerHandle {
  isViewerOpen: () => boolean;
  isZoomed: () => boolean;
  zoomIn: () => void;
  zoomOut: () => void;
  placeViewerClose: () => void;
  dropStaleZoom: () => void;
  resetZoom: (animate?: boolean) => void;
  listenForViewerWheel: (on: boolean) => void;
  setViewerOpen: (open: boolean) => void;
}

export interface ZoomFactorController {
  (event: { deltaY: number; deltaMode: number; ctrlKey: boolean }): number;
  setActive: (on: boolean) => void;
}

/** Tracks Ctrl key state and converts wheel/pinch events into zoom scale multipliers. */
export function createZoomFactorController(
  win: Pick<Window, 'addEventListener'> & Partial<Pick<Window, 'removeEventListener'>>,
  options?: { lazy?: boolean },
): ZoomFactorController {
  let ctrlKeyDown = false;
  let active = false;
  const onKeyOrMove = (event: Event): void => {
    ctrlKeyDown = Boolean((event as { ctrlKey?: boolean }).ctrlKey);
  };
  const onBlur = (): void => {
    ctrlKeyDown = false;
  };
  const setActive = (on: boolean): void => {
    if (on === active) return;
    active = on;
    if (on) {
      for (const type of ['keydown', 'keyup', 'mousemove'] as const) {
        win.addEventListener(type, onKeyOrMove, { capture: true, passive: true });
      }
      win.addEventListener('blur', onBlur);
    } else {
      ctrlKeyDown = false;
      for (const type of ['keydown', 'keyup', 'mousemove'] as const) {
        win.removeEventListener?.(type, onKeyOrMove, { capture: true });
      }
      win.removeEventListener?.('blur', onBlur);
    }
  };
  if (!options?.lazy) setActive(true);
  const factor = ((event: { deltaY: number; deltaMode: number; ctrlKey: boolean }) => {
    const pixels = event.deltaY * (event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? 800 : 1);
    if (event.ctrlKey && !ctrlKeyDown && Math.abs(pixels) < 50) return Math.exp(-pixels / 100);
    return 2 ** (-Math.min(Math.max(pixels, -120), 120) * 0.002);
  }) as ZoomFactorController;
  factor.setActive = setActive;
  return factor;
}

const ZOOM_MAX = 8;
const ZOOM_DOUBLE_CLICK = 2.5;
const ZOOM_STEP = 1.25;
const ZOOM_SNAP_EPSILON = 0.01;
const KEY_PAN_STEP_PX = 80;
const KEY_PAN_COARSE_PX = 240;
const DRAG_THRESHOLD_PX = 4;

const isReducedMotion = (doc: Document, win: Window): boolean => {
  const pref = doc.documentElement?.getAttribute('data-fmess-motion');
  if (pref === 'off') return true;
  if (pref === 'on') return false;
  return win.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
};

const isInteractiveOrScrollable = (target: EventTarget | null, boundary: Element | null, doc: Document): boolean => {
  let el: Element | null = target instanceof Element ? target : null;
  if (!el) return false;
  if (el.closest('video, [role="slider"], [role="tablist"], [role="listbox"]')) return true;
  if (el.closest('button, a[href], [role="button"], input, textarea, select, [contenteditable="true"]')) {
    return true;
  }
  const win = doc.defaultView;
  if (!win?.getComputedStyle) return false;
  for (; el && el !== boundary && el !== doc.body && el !== doc.documentElement; el = el.parentElement) {
    const style = win.getComputedStyle(el);
    const canScrollY =
      (style.overflowY === 'auto' || style.overflowY === 'scroll' || style.overflowY === 'overlay') &&
      el.scrollHeight > el.clientHeight + 1;
    const canScrollX =
      (style.overflowX === 'auto' || style.overflowX === 'scroll' || style.overflowX === 'overlay') &&
      el.scrollWidth > el.clientWidth + 1;
    if (canScrollY || canScrollX) return true;
  }
  return false;
};

const setStyle = (el: HTMLElement, prop: string, value: string): void => {
  if (el.style.getPropertyValue(prop) !== value) el.style.setProperty(prop, value, 'important');
};

export function createViewer(rt: Runtime): ViewerHandle {
  const { win, doc, loc } = rt;
  let viewerOpen = false;
  let markedCloseBox: HTMLElement | null = null;
  let zoom: ViewerZoomState | null = null;
  let drag: { x: number; y: number; fromX: number; fromY: number; pointerId: number } | null = null;
  let dragged = false;

  const setMarkedCloseBox = (next: HTMLElement | null): void => {
    if (next === markedCloseBox) return;
    if (markedCloseBox) unmarkAttr(markedCloseBox, 'viewer-close', win);
    markedCloseBox = next;
    if (next) markAttr(next, 'viewer-close', win);
  };

  const viewerCloseBox = (): HTMLElement | null => {
    const box = [...doc.querySelectorAll('[role="dialog"] > div > a[href="/"]')]
      .map((logo) => logo.parentElement)
      .find((el): el is HTMLElement => Boolean(el && el.getBoundingClientRect().width > 0));
    const found = box?.querySelector('[role="button"]') ? box : null;
    setMarkedCloseBox(found);
    return found;
  };

  const viewerBar = (): Element | null => {
    if (!doc.querySelector('a[download]')) return null;
    const link = [...doc.querySelectorAll('a[download]')].find((a) => {
      if (a.closest('[role="main"]')) return false;
      const box = a.getBoundingClientRect();
      return box.width > 0 && box.top < 120;
    });
    return link?.closest('div:has([role="button"])') ?? null;
  };

  const viewerLayer = (): Element | null => {
    for (let el = viewerBar(); el; el = el.parentElement) {
      if (el.getBoundingClientRect().width >= win.innerWidth - 1 && el.querySelector('img, video')) return el;
    }
    return null;
  };

  const isViewerOpen = (): boolean => {
    if (loc.pathname.startsWith('/messenger_media')) return true;
    return Boolean(viewerCloseBox() || viewerBar());
  };

  const placeViewerClose = (): void => {
    const closeBox = viewerCloseBox();
    const dialog = closeBox?.parentElement;
    const close = closeBox?.querySelector<HTMLElement>('[role="button"]');
    if (!close || !closeBox || !dialog) return;
    const neighbour = [...dialog.querySelectorAll('a[role="link"], [role="button"]')]
      .filter((el) => !closeBox.contains(el))
      .map((el) => [el, el.getBoundingClientRect()] as const)
      .filter(([, box]) => box.width > 0 && box.height <= 48 && box.top < 120)
      .sort((a, b) => b[1].right - a[1].right)[0];
    if (!neighbour) return;
    const [like, box] = neighbour;
    const looks = getComputedStyle(like);
    for (const prop of ['width', 'height', 'background-color', 'color', 'opacity']) {
      setStyle(close, prop, looks.getPropertyValue(prop));
    }
    setStyle(closeBox, 'left', `${Math.round(box.right + 8)}px`);
    setStyle(closeBox, 'right', 'auto');
    setStyle(closeBox, 'top', `${Math.round(box.top)}px`);
  };

  const viewerPhoto = (): HTMLImageElement | null => {
    const layer = viewerLayer();
    const scope = layer ?? doc;
    const activeVideo = [...scope.querySelectorAll<HTMLVideoElement>(layer ? 'video' : '[role="dialog"] video')].find(
      (v) => v.getBoundingClientRect().width > 100 && v.getBoundingClientRect().height > 100,
    );
    if (activeVideo) return null;
    const pixels = (img: HTMLImageElement) => img.naturalWidth * img.naturalHeight;
    const covers = (img: HTMLImageElement) => (getComputedStyle(img).objectFit === 'cover' ? 1 : 0);
    return (
      [...scope.querySelectorAll<HTMLImageElement>(layer ? 'img' : '[role="dialog"] img')]
        .filter((el) => el.getBoundingClientRect().width > 100)
        .sort((a, b) => covers(a) - covers(b) || pixels(b) - pixels(a))[0] ?? null
    );
  };

  const isOn = (el: Element, x: number, y: number): boolean => {
    const box = el.getBoundingClientRect();
    return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
  };

  let transformFrame = 0;
  let pendingAnimate = false;

  const cancelTransformFrame = (): void => {
    if (transformFrame) {
      rt.cancelAnimationFrame(transformFrame);
      transformFrame = 0;
    }
    pendingAnimate = false;
  };

  const flushZoomTransform = (): void => {
    transformFrame = 0;
    if (!zoom) return;
    const animate = pendingAnimate && !isReducedMotion(doc, win);
    pendingAnimate = false;
    Object.assign(zoom.img.style, {
      transition: animate ? 'transform 160ms cubic-bezier(0.23, 1, 0.32, 1)' : '',
      transform: `translate3d(${zoom.x}px, ${zoom.y}px, 0) scale(${zoom.scale})`,
      willChange: zoom.scale > 1 ? 'transform' : '',
      cursor: drag ? 'grabbing' : 'grab',
      touchAction: zoom.scale > 1 ? 'none' : '',
    });
  };

  const resetZoom = (animate?: boolean): void => {
    cancelTransformFrame();
    if (!zoom) return;
    const shouldAnimate = Boolean(animate) && !isReducedMotion(doc, win);
    Object.assign(zoom.img.style, {
      transition: shouldAnimate ? 'transform 160ms cubic-bezier(0.23, 1, 0.32, 1)' : '',
      transform: '',
      willChange: '',
      cursor: '',
      touchAction: '',
    });
    zoom = null;
  };

  const dropStaleZoom = (): void => {
    if (zoom && (!zoom.img.isConnected || zoom.page !== loc.href || zoom.src !== zoom.img.src)) resetZoom();
  };

  const startZoom = (): ViewerZoomState | null => {
    if (zoom) return zoom;
    const img = viewerPhoto();
    if (!img) return null;
    const stage = { left: 0, top: 0, right: win.innerWidth, bottom: win.innerHeight };
    for (let el = img.parentElement; el; el = el.parentElement) {
      if (getComputedStyle(el).overflow === 'visible') continue;
      const box = el.getBoundingClientRect();
      Object.assign(stage, {
        left: Math.max(stage.left, box.left),
        top: Math.max(stage.top, box.top),
        right: Math.min(stage.right, box.right),
        bottom: Math.min(stage.bottom, box.bottom),
      });
    }
    img.style.transformOrigin = '0 0';
    zoom = { img, src: img.src, page: loc.href, base: img.getBoundingClientRect(), stage, scale: 1, x: 0, y: 0 };
    return zoom;
  };

  const clampOffset = (offset: number, start: number, size: number, stageStart: number, stageEnd: number): number => {
    const a = stageStart - start;
    const b = stageEnd - size - start;
    return Math.min(Math.max(offset, Math.min(a, b)), Math.max(a, b));
  };

  const applyZoom = (scale: number, x: number, y: number, animate?: boolean): void => {
    if (!zoom) return;
    const bounded = Math.min(Math.max(scale, 1), ZOOM_MAX);
    zoom.scale = bounded <= 1 + ZOOM_SNAP_EPSILON ? 1 : bounded;
    if (zoom.scale === 1) {
      resetZoom(animate);
      return;
    }
    const { base, stage } = zoom;
    zoom.x = clampOffset(x, base.left, base.width * zoom.scale, stage.left, stage.right);
    zoom.y = clampOffset(y, base.top, base.height * zoom.scale, stage.top, stage.bottom);
    if (animate) {
      cancelTransformFrame();
      pendingAnimate = true;
      flushZoomTransform();
      return;
    }
    if (!transformFrame) {
      transformFrame = rt.requestAnimationFrame(flushZoomTransform);
    }
  };

  const zoomAt = (scale: number, x: number, y: number, animate?: boolean): void => {
    if (!zoom) return;
    const pointX = (x - zoom.base.left - zoom.x) / zoom.scale;
    const pointY = (y - zoom.base.top - zoom.y) / zoom.scale;
    const next = Math.min(Math.max(scale, 1), ZOOM_MAX);
    applyZoom(next, x - zoom.base.left - next * pointX, y - zoom.base.top - next * pointY, animate);
  };

  const zoomStep = (multiplier: number): void => {
    dropStaleZoom();
    if (!viewerOpen && !isViewerOpen()) return;
    if (!zoom && multiplier < 1) return;
    if (!startZoom() || !zoom) return;
    const cx = (zoom.stage.left + zoom.stage.right) / 2;
    const cy = (zoom.stage.top + zoom.stage.bottom) / 2;
    zoomAt(zoom.scale * multiplier, cx, cy, true);
  };

  const zoomFactor = createZoomFactorController(win, { lazy: true });

  const onViewerWheel = (event: WheelEvent): void => {
    if (!viewerOpen) return;
    dropStaleZoom();
    if (event.deltaY === 0 && event.deltaX === 0) return;
    if (!event.ctrlKey && event.shiftKey) {
      if (zoom && zoom.scale > 1) {
        event.preventDefault();
        event.stopPropagation();
        applyZoom(zoom.scale, zoom.x - (event.deltaX || event.deltaY), zoom.y);
      }
      return;
    }
    if (event.deltaY === 0) return;
    if (!zoom && event.deltaY > 0) return;
    const boundary = viewerLayer();
    if (isInteractiveOrScrollable(event.target, boundary, doc)) return;
    const targetEl = event.target instanceof Element ? event.target : null;
    if (!event.ctrlKey) {
      const bar = viewerBar();
      if (bar && targetEl && bar.contains(targetEl)) return;
      if (targetEl?.closest('[role="list"], [role="listbox"], a[href*="/messenger_media"]')) return;
    }
    const photo = zoom?.img ?? viewerPhoto();
    if (!photo) return;
    const onPhoto = isOn(photo, event.clientX, event.clientY);
    const onStage = event.ctrlKey
      ? onPhoto || Boolean(boundary?.contains(event.target as Node))
      : onPhoto;
    if (!onStage) return;
    event.preventDefault();
    event.stopPropagation();
    if (!startZoom() || !zoom) return;
    const nextScale = zoom.scale * zoomFactor(event);
    zoomAt(nextScale, event.clientX, event.clientY);
  };

  const listenForViewerWheel = (on: boolean): void => {
    zoomFactor.setActive(on);
    if (on) win.addEventListener('wheel', onViewerWheel, { capture: true, passive: false });
    else win.removeEventListener('wheel', onViewerWheel, { capture: true });
  };

  doc.addEventListener(
    'keydown',
    (event) => {
      if (!zoom || event.isComposing || event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      dropStaleZoom();
      if (!zoom || !isViewerOpen()) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        resetZoom(true);
        return;
      }
      if (zoom.scale > 1 && !event.ctrlKey && !event.altKey && !event.metaKey) {
        const step = event.shiftKey ? KEY_PAN_COARSE_PX : KEY_PAN_STEP_PX;
        if (event.key === 'ArrowLeft') {
          event.preventDefault();
          event.stopPropagation();
          applyZoom(zoom.scale, zoom.x + step, zoom.y, true);
        } else if (event.key === 'ArrowRight') {
          event.preventDefault();
          event.stopPropagation();
          applyZoom(zoom.scale, zoom.x - step, zoom.y, true);
        } else if (event.key === 'ArrowUp') {
          event.preventDefault();
          event.stopPropagation();
          applyZoom(zoom.scale, zoom.x, zoom.y + step, true);
        } else if (event.key === 'ArrowDown') {
          event.preventDefault();
          event.stopPropagation();
          applyZoom(zoom.scale, zoom.x, zoom.y - step, true);
        }
      }
    },
    true,
  );

  doc.addEventListener(
    'dblclick',
    (event) => {
      const photo = viewerOpen ? viewerPhoto() : null;
      if (!photo || !isOn(photo, event.clientX, event.clientY)) return;
      event.preventDefault();
      if (zoom) {
        resetZoom(true);
        return;
      }
      startZoom();
      zoomAt(ZOOM_DOUBLE_CLICK, event.clientX, event.clientY, true);
    },
    true,
  );

  doc.addEventListener(
    'pointerdown',
    (event) => {
      if (!zoom || event.button !== 0 || !isOn(zoom.img, event.clientX, event.clientY)) return;
      if (drag) return;
      if (!(event.target instanceof Node) || !event.target.contains(zoom.img)) return;
      event.preventDefault();
      drag = {
        x: event.clientX - zoom.x,
        y: event.clientY - zoom.y,
        fromX: event.clientX,
        fromY: event.clientY,
        pointerId: event.pointerId,
      };
      dragged = false;
      try {
        zoom.img.setPointerCapture?.(event.pointerId);
      } catch {}
      zoom.img.style.cursor = 'grabbing';
    },
    true,
  );

  doc.addEventListener(
    'pointermove',
    (event) => {
      if (!drag || !zoom || event.pointerId !== drag.pointerId) return;
      dragged ||= Math.hypot(event.clientX - drag.fromX, event.clientY - drag.fromY) > DRAG_THRESHOLD_PX;
      applyZoom(zoom.scale, event.clientX - drag.x, event.clientY - drag.y);
    },
    true,
  );

  const endDrag = (event: PointerEvent): void => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const pointerId = drag.pointerId;
    drag = null;
    if (zoom) {
      try {
        zoom.img.releasePointerCapture?.(pointerId);
      } catch {}
      zoom.img.style.cursor = 'grab';
    }
    rt.setTimeout(() => {
      dragged = false;
    });
  };

  doc.addEventListener('pointerup', endDrag, true);
  doc.addEventListener('pointercancel', endDrag, true);

  doc.addEventListener(
    'click',
    (event) => {
      if (!dragged) return;
      dragged = false;
      event.preventDefault();
      event.stopPropagation();
    },
    true,
  );

  doc.addEventListener('dragstart', (event) => {
    if (zoom) event.preventDefault();
  }, true);
  win.addEventListener('resize', () => resetZoom());

  return {
    isViewerOpen,
    isZoomed: () => Boolean(zoom && zoom.scale > 1),
    zoomIn: () => zoomStep(ZOOM_STEP),
    zoomOut: () => zoomStep(1 / ZOOM_STEP),
    placeViewerClose,
    dropStaleZoom,
    resetZoom,
    listenForViewerWheel,
    setViewerOpen: (open) => {
      viewerOpen = open;
      if (open) viewerCloseBox();
      else setMarkedCloseBox(null);
    },
  };
}
