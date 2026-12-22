import type { Runtime } from '../runtime.ts';
import { ID_SPLASH } from '../theme/contract.ts';

export interface SplashDeps {
  isPinnedReady: () => boolean;
}

export interface SplashHandle {
  notifyReady: () => void;
}

export function installSplash(rt: Runtime, deps: SplashDeps): SplashHandle {
  const { win, doc, loc } = rt;
  if (win.opener || !win.__fmessSplashLogo || !/^\/messages(\/|$)/.test(loc.pathname)) {
    return { notifyReady: () => {} };
  }

  const dark = win.__fmessDark ?? matchMedia('(prefers-color-scheme: dark)').matches;
  const splashStyle = doc.createElement('style');
  splashStyle.textContent = `
    #${ID_SPLASH} {
      position: fixed;
      inset: 0;
      /* Below only the window's drag strip. */
      z-index: 2147483646;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 16px;
      background: ${dark ? '#1c1c1d' : '#ffffff'};
      color: ${dark ? '#e4e6eb' : '#050505'};
      font: 600 22px/1 -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
      letter-spacing: -0.01em;
      transition: opacity 0.12s ease;
    }
    #${ID_SPLASH}.done { opacity: 0; pointer-events: none; }
    #${ID_SPLASH}.done, #${ID_SPLASH}.done *, #${ID_SPLASH}.done *::before, #${ID_SPLASH}.done *::after {
      animation: none !important;
    }
    #${ID_SPLASH} img { width: 112px; height: 112px; animation: fmess-breathe 1.8s ease-in-out infinite; }
    #${ID_SPLASH} i {
      position: relative;
      width: 120px;
      height: 3px;
      margin-top: 6px;
      border-radius: 2px;
      overflow: hidden;
      background: ${dark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(0, 0, 0, 0.08)'};
    }
    #${ID_SPLASH} i::after {
      content: '';
      position: absolute;
      inset: 0;
      width: 40%;
      border-radius: 2px;
      background: linear-gradient(90deg, #38BDF8, #4F46E5, #C4B5FD);
      animation: fmess-slide 1.1s ease-in-out infinite;
    }
    @keyframes fmess-breathe { 50% { transform: scale(0.95); } }
    @keyframes fmess-slide { from { transform: translateX(-100%); } to { transform: translateX(250%); } }
  `;
  const splash = doc.createElement('div');
  splash.id = ID_SPLASH;
  splash.innerHTML = `<img alt="" src="${win.__fmessSplashLogo}"><span>Messa</span><i></i>`;

  const ObserverCtor =
    (win as unknown as { MutationObserver?: typeof MutationObserver }).MutationObserver ??
    (typeof MutationObserver === 'function' ? MutationObserver : undefined);

  let finished = false;
  let firstRowAt = 0;
  let checkFrame = 0;
  let pinnedCapTimer: ReturnType<typeof rt.setTimeout> | 0 = 0;
  let hardTimeout: ReturnType<typeof rt.setTimeout> | 0 = 0;
  let observer: MutationObserver | null = null;

  const finish = (): void => {
    if (finished) return;
    finished = true;
    observer?.disconnect();
    observer = null;
    if (checkFrame) {
      rt.cancelAnimationFrame(checkFrame);
      checkFrame = 0;
    }
    if (pinnedCapTimer) {
      rt.clearTimeout(pinnedCapTimer);
      pinnedCapTimer = 0;
    }
    if (hardTimeout) {
      rt.clearTimeout(hardTimeout);
      hardTimeout = 0;
    }
    splash.classList.add('done');
    rt.setTimeout(() => {
      splash.remove();
      splashStyle.remove();
    }, 150);
  };

  const checkReady = (): void => {
    if (finished) return;
    if (!/^\/messages(\/|$)/.test(loc.pathname) || doc.querySelector('input[name="email"], input[name="pass"]')) {
      finish();
      return;
    }
    if (doc.querySelector('[role="grid"] [role="row"]')) {
      if (!firstRowAt) {
        firstRowAt = Date.now();
        pinnedCapTimer = rt.setTimeout(finish, 1500);
      }
      if (deps.isPinnedReady() || Date.now() - firstRowAt >= 1500) {
        finish();
      }
    }
  };

  const scheduleCheck = (): void => {
    if (finished || checkFrame) return;
    checkFrame = rt.requestAnimationFrame(() => {
      checkFrame = 0;
      checkReady();
    });
  };

  hardTimeout = rt.setTimeout(finish, 20000);
  rt.withRoot((root) => {
    root.append(splashStyle, splash);
    if (finished) return;
    if (ObserverCtor) {
      observer = new ObserverCtor(scheduleCheck);
      observer.observe(root, { childList: true, subtree: true });
    }
    checkReady();
  });

  return {
    notifyReady: () => {
      if (!finished) checkReady();
    },
  };
}
