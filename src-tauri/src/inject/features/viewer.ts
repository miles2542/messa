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
    if (!ctrlKeyDown && Math.abs(pixels) < 50) return Math.exp(-pixels / 100);
    return 2 ** (-Math.min(Math.max(pixels, -120), 120) * 0.002);
  }) as ZoomFactorController;
  factor.setActive = setActive;
  return factor;
}

const ZOOM_MAX = 8;
const ZOOM_DOUBLE_CLICK = 2.5;

const setStyle = (el: HTMLElement, prop: string, value: string): void => {
  if (el.style.getPropertyValue(prop) !== value) el.style.setProperty(prop, value, 'important');
};

export function createViewer(rt: Runtime): ViewerHandle {
  const { win, doc, loc } = rt;
  let viewerOpen = false;
  let markedCloseBox: HTMLElement | null = null;
  let zoom: ViewerZoomState | null = null;
  let drag: { x: number; y: number; fromX: number; fromY: number } | null = null;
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
    const pixels = (img: HTMLImageElement) => img.naturalWidth * img.naturalHeight;
    const covers = (img: HTMLImageElement) => (getComputedStyle(img).objectFit === 'cover' ? 1 : 0);
    const layer = viewerLayer();
    return (
      [...(layer ?? doc).querySelectorAll<HTMLImageElement>(layer ? 'img' : '[role="dialog"] img')]
        .filter((img) => img.getBoundingClientRect().width > 100)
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
    const animate = pendingAnimate;
    pendingAnimate = false;
    Object.assign(zoom.img.style, {
      transition: animate ? 'transform 0.2s' : '',
      transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})`,
      willChange: zoom.scale > 1 ? 'transform' : '',
      cursor: drag ? 'grabbing' : 'grab',
    });
  };

  const resetZoom = (animate?: boolean): void => {
    cancelTransformFrame();
    if (!zoom) return;
    Object.assign(zoom.img.style, {
      transition: animate ? 'transform 0.2s' : '',
      transform: '',
      willChange: '',
      cursor: '',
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
    zoom.scale = Math.min(Math.max(scale, 1), ZOOM_MAX);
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

  const zoomFactor = createZoomFactorController(win, { lazy: true });

  const onViewerWheel = (event: WheelEvent): void => {
    if (!viewerOpen) return;
    if (event.ctrlKey) {
      event.preventDefault();
      if (!startZoom() || !zoom) return;
      zoomAt(zoom.scale * zoomFactor(event), event.clientX, event.clientY);
    } else if (zoom) {
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? 800 : 1;
      const swap = event.shiftKey && !event.deltaX;
      const dx = (swap ? event.deltaY : event.deltaX) * unit;
      const dy = (swap ? 0 : event.deltaY) * unit;
      applyZoom(zoom.scale, zoom.x - dx, zoom.y - dy);
    } else {
      return;
    }
    event.stopPropagation();
  };

  const listenForViewerWheel = (on: boolean): void => {
    zoomFactor.setActive(on);
    if (on) win.addEventListener('wheel', onViewerWheel, { capture: true, passive: false });
    else win.removeEventListener('wheel', onViewerWheel, { capture: true });
  };

  doc.addEventListener(
    'keydown',
    (event) => {
      if (!zoom || event.key !== 'Escape' || event.isComposing) return;
      dropStaleZoom();
      if (!zoom || !isViewerOpen()) return;
      event.preventDefault();
      event.stopPropagation();
      resetZoom(true);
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
      if (!(event.target instanceof Node) || !event.target.contains(zoom.img)) return;
      event.preventDefault();
      drag = { x: event.clientX - zoom.x, y: event.clientY - zoom.y, fromX: event.clientX, fromY: event.clientY };
      dragged = false;
      zoom.img.style.cursor = 'grabbing';
    },
    true,
  );

  doc.addEventListener(
    'pointermove',
    (event) => {
      if (!drag || !zoom) return;
      dragged ||= Math.hypot(event.clientX - drag.fromX, event.clientY - drag.fromY) > 3;
      applyZoom(zoom.scale, event.clientX - drag.x, event.clientY - drag.y);
    },
    true,
  );

  doc.addEventListener(
    'pointerup',
    () => {
      if (!drag) return;
      drag = null;
      if (zoom) zoom.img.style.cursor = 'grab';
      rt.setTimeout(() => {
        dragged = false;
      });
    },
    true,
  );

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
