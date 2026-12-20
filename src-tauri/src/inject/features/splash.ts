import type { Runtime } from '../runtime.ts';
import { ID_SPLASH } from '../theme/contract.ts';

export interface SplashDeps {
  isPinnedReady: () => boolean;
}

export function installSplash(rt: Runtime, deps: SplashDeps): void {
  const { win, doc, loc } = rt;
  if (win.opener || !win.__fmessSplashLogo || !/^\/messages(\/|$)/.test(loc.pathname)) return;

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
      transition: opacity 0.3s ease;
    }
    #${ID_SPLASH}.done { opacity: 0; pointer-events: none; }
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
      background: #ff6a13;
      animation: fmess-slide 1.1s ease-in-out infinite;
    }
    @keyframes fmess-breathe { 50% { transform: scale(0.95); } }
    @keyframes fmess-slide { from { transform: translateX(-100%); } to { transform: translateX(250%); } }
  `;
  const splash = doc.createElement('div');
  splash.id = ID_SPLASH;
  splash.innerHTML = `<img alt="" src="${win.__fmessSplashLogo}"><span>Messa</span><i></i>`;
  rt.withRoot((root) => root.append(splashStyle, splash));

  const shownAt = Date.now();
  let firstRowAt = 0;
  const waitForChats = rt.setInterval(() => {
    const hasRow = Boolean(doc.querySelector('[role="grid"] [role="row"]'));
    if (hasRow && !firstRowAt) firstRowAt = Date.now();
    const ready =
      (hasRow && (deps.isPinnedReady() || Date.now() - firstRowAt >= 1500)) ||
      Boolean(doc.querySelector('input[name="email"], input[name="pass"]')) ||
      !/^\/messages(\/|$)/.test(loc.pathname) ||
      Date.now() - shownAt > 20000;
    if (!ready) return;
    rt.clearInterval(waitForChats);
    splash.classList.add('done');
    rt.setTimeout(() => {
      splash.remove();
      splashStyle.remove();
    }, 400);
  }, 100);
}
