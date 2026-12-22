import type { Runtime } from '../runtime.ts';
import { ID_SPLASH } from '../theme/contract.ts';

export interface SplashDeps {
  isPinnedReady: () => boolean;
}

export interface SplashHandle {
  notifyReady: () => void;
}

const SLOW_BOOT_MS = 2200;
const EXIT_CLEANUP_MS = 280;

function buildMessaCrystalSvg(): string {
  return `<svg class="fmess-splash-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" aria-hidden="true">
    <defs>
      <filter id="fmsp_shadow" x="-18%" y="-18%" width="136%" height="140%">
        <feDropShadow dx="0" dy="10" stdDeviation="10" flood-color="#1E1B4B" flood-opacity="0.26"/>
        <feDropShadow dx="0" dy="4" stdDeviation="7" flood-color="#6366F1" flood-opacity="0.18"/>
      </filter>
      <filter id="fmsp_ao" x="-22%" y="-22%" width="144%" height="144%">
        <feDropShadow dx="0" dy="14" stdDeviation="14" flood-color="#1E1B4B" flood-opacity="0.30"/>
      </filter>
      <linearGradient id="fmsp_back" x1="4%" y1="0%" x2="96%" y2="100%">
        <stop offset="0%" stop-color="#38BDF8"/>
        <stop offset="46%" stop-color="#4F46E5"/>
        <stop offset="100%" stop-color="#4C1D95"/>
      </linearGradient>
      <radialGradient id="fmsp_backGlow" cx="32%" cy="22%" r="60%">
        <stop offset="0%" stop-color="#A5F3FC" stop-opacity="0.40"/>
        <stop offset="55%" stop-color="#C4B5FD" stop-opacity="0.16"/>
        <stop offset="100%" stop-color="#C4B5FD" stop-opacity="0"/>
      </radialGradient>
      <linearGradient id="fmsp_mid" x1="0%" y1="100%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#3730A3"/>
        <stop offset="48%" stop-color="#6366F1"/>
        <stop offset="100%" stop-color="#22D3EE"/>
      </linearGradient>
      <linearGradient id="fmsp_front" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.97"/>
        <stop offset="34%" stop-color="#ECFEFF" stop-opacity="0.91"/>
        <stop offset="70%" stop-color="#E0E7FF" stop-opacity="0.88"/>
        <stop offset="100%" stop-color="#C4B5FD" stop-opacity="0.91"/>
      </linearGradient>
      <linearGradient id="fmsp_caustic" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#67E8F9" stop-opacity="0.95"/>
        <stop offset="38%" stop-color="#38BDF8" stop-opacity="0.88"/>
        <stop offset="72%" stop-color="#818CF8" stop-opacity="0.88"/>
        <stop offset="100%" stop-color="#A855F7" stop-opacity="0.90"/>
      </linearGradient>
      <linearGradient id="fmsp_sheen" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.14"/>
        <stop offset="44%" stop-color="#FFFFFF" stop-opacity="0.96"/>
        <stop offset="76%" stop-color="#E0F2FE" stop-opacity="0.54"/>
        <stop offset="100%" stop-color="#F5D0FE" stop-opacity="0.30"/>
      </linearGradient>
      <linearGradient id="fmsp_rim" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.99"/>
        <stop offset="38%" stop-color="#A5F3FC" stop-opacity="0.90"/>
        <stop offset="72%" stop-color="#DDD6FE" stop-opacity="0.88"/>
        <stop offset="100%" stop-color="#F0ABFC" stop-opacity="0.86"/>
      </linearGradient>
      <linearGradient id="fmsp_edgeIrid" x1="0%" y1="100%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#67E8F9" stop-opacity="0.92"/>
        <stop offset="52%" stop-color="#A7F3D0" stop-opacity="0.86"/>
        <stop offset="100%" stop-color="#E879F9" stop-opacity="0.72"/>
      </linearGradient>
      <linearGradient id="fmsp_prismBand" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#38BDF8" stop-opacity="0"/>
        <stop offset="22%" stop-color="#67E8F9" stop-opacity="0.40"/>
        <stop offset="46%" stop-color="#FFFFFF" stop-opacity="0.82"/>
        <stop offset="68%" stop-color="#C4B5FD" stop-opacity="0.44"/>
        <stop offset="100%" stop-color="#C4B5FD" stop-opacity="0"/>
      </linearGradient>
      <clipPath id="fmsp_frontClip">
        <path d="M174 612 C148 524 206 434 322 398 C442 360 546 396 632 320 C698 262 742 208 796 234 C858 264 892 372 854 486 C818 594 716 670 584 666 C458 662 376 648 268 712 C218 742 188 698 174 612 Z"/>
      </clipPath>
      <clipPath id="fmsp_midClip">
        <path d="M710 278 C836 398 872 586 774 716 C680 842 496 876 352 814 L228 858 C206 866 186 846 196 824 L236 694 C346 676 482 640 578 560 C658 494 686 394 710 278 Z"/>
      </clipPath>
    </defs>
    <g filter="url(#fmsp_shadow)" transform="translate(-121.64,-134.04) scale(1.24)">
      <g class="fmess-ml-back">
        <path d="M174 612 C122 480 168 318 292 238 C418 156 598 172 710 278 C758 326 788 384 800 442 C728 374 608 354 502 404 C396 454 322 560 256 666 C226 714 190 658 174 612 Z" fill="url(#fmsp_back)" stroke="#E0E7FF" stroke-width="4.5" stroke-opacity="0.54"/>
        <path d="M174 612 C122 480 168 318 292 238 C418 156 598 172 710 278 C758 326 788 384 800 442 C728 374 608 354 502 404 C396 454 322 560 256 666 C226 714 190 658 174 612 Z" fill="url(#fmsp_backGlow)"/>
        <path d="M300 254 C418 180 580 192 686 284" fill="none" stroke="#FFFFFF" stroke-width="9" stroke-linecap="round" stroke-opacity="0.58"/>
        <path class="fmess-ridge-trace" d="M300 254 C418 180 580 192 686 284" fill="none" stroke="#ECFEFF" stroke-width="15" stroke-linecap="round"/>
      </g>
      <g class="fmess-ml-mid">
        <path d="M710 278 C836 398 872 586 774 716 C680 842 496 876 352 814 L228 858 C206 866 186 846 196 824 L236 694 C346 676 482 640 578 560 C658 494 686 394 710 278 Z" fill="url(#fmsp_mid)" stroke="#C7D2FE" stroke-width="4" stroke-opacity="0.44"/>
        <g clip-path="url(#fmsp_midClip)">
          <path d="M276 784 C438 842 626 818 742 706" fill="none" stroke="#A5F3FC" stroke-width="11" stroke-linecap="round" stroke-opacity="0.38"/>
          <path class="fmess-tail-trace" d="M276 784 C438 842 626 818 742 706" fill="none" stroke="#ECFEFF" stroke-width="16" stroke-linecap="round"/>
        </g>
      </g>
      <g class="fmess-ml-front" filter="url(#fmsp_ao)">
        <path d="M174 612 C148 524 206 434 322 398 C442 360 546 396 632 320 C698 262 742 208 796 234 C858 264 892 372 854 486 C818 594 716 670 584 666 C458 662 376 648 268 712 C218 742 188 698 174 612 Z" fill="url(#fmsp_front)"/>
        <g clip-path="url(#fmsp_frontClip)">
          <path d="M144 628 C174 476 318 366 504 366 C644 366 762 316 854 220 L904 464 C744 572 584 602 430 652 C320 688 232 744 170 750 Z" fill="url(#fmsp_caustic)" stroke="url(#fmsp_edgeIrid)" stroke-width="11"/>
          <path d="M266 714 C424 588 612 496 836 428 L890 524 C684 644 532 716 368 770 Z" fill="#FFFFFF" fill-opacity="0.30"/>
          <path d="M230 526 C312 442 424 434 532 406 C634 380 720 314 786 280" fill="none" stroke="url(#fmsp_sheen)" stroke-width="24" stroke-linecap="round"/>
          <path class="fmess-ribbon-trace" d="M230 526 C312 442 424 434 532 406 C634 380 720 314 786 280" fill="none" stroke="#FFFFFF" stroke-width="30" stroke-linecap="round"/>
          <g class="fmess-prism-sweep">
            <rect x="210" y="150" width="290" height="680" transform="skewX(-24)" fill="url(#fmsp_prismBand)"/>
          </g>
          <path d="M848 480 C814 584 718 658 588 660" fill="none" stroke="#FFFFFF" stroke-width="7.5" stroke-linecap="round" stroke-opacity="0.90"/>
          <path d="M202 576 C196 508 244 442 332 412 C436 378 538 408 624 336" fill="none" stroke="#FFFFFF" stroke-width="4.5" stroke-linecap="round" stroke-opacity="0.74"/>
        </g>
        <path d="M174 612 C148 524 206 434 322 398 C442 360 546 396 632 320 C698 262 742 208 796 234 C858 264 892 372 854 486 C818 594 716 670 584 666 C458 662 376 648 268 712 C218 742 188 698 174 612 Z" fill="none" stroke="url(#fmsp_rim)" stroke-width="7"/>
      </g>
    </g>
  </svg>`;
}

function buildWordmarkSvg(dark: boolean): string {
  const fillStops = dark
    ? '<stop offset="0%" stop-color="#FFFFFF"/><stop offset="38%" stop-color="#E6F2FF"/><stop offset="72%" stop-color="#C7D2FE"/><stop offset="100%" stop-color="#A5B4FC"/>'
    : '<stop offset="0%" stop-color="#0A0E24"/><stop offset="46%" stop-color="#1E1B4B"/><stop offset="82%" stop-color="#3730A3"/><stop offset="100%" stop-color="#4F46E5"/>';
  const rimStart = dark ? '#FFFFFF' : '#38BDF8';
  const rimStartOp = dark ? '0.72' : '0.36';
  const rimMid = dark ? '#A5F3FC' : '#6366F1';
  const rimMidOp = dark ? '0.42' : '0.28';
  const rimEndOp = dark ? '0.52' : '0.26';
  const sheenCyan = dark ? '#67E8F9' : '#38BDF8';
  const sheenCyanOp = dark ? '0.72' : '0.56';
  const sheenCoreOp = dark ? '0.98' : '0.88';
  const sheenEndOp = dark ? '0.76' : '0.54';
  const shadowColor = dark ? '#000000' : '#312E81';
  const shadowOp = dark ? '0.48' : '0.16';
  const topOp1 = dark ? '0.68' : '0.28';
  const topOp2 = dark ? '0.18' : '0.08';

  return `<svg class="fmess-splash-word" width="186" height="76" viewBox="0 0 186 76" overflow="visible" fill="none" aria-label="Messa">
    <defs>
      <linearGradient id="fmsp_wf" x1="0%" y1="0%" x2="100%" y2="100%">${fillStops}</linearGradient>
      <linearGradient id="fmsp_wtop" x1="0%" y1="0%" x2="0%" y2="100%">
        <stop offset="0%" stop-color="#FFFFFF" stop-opacity="${topOp1}"/>
        <stop offset="42%" stop-color="#A5F3FC" stop-opacity="${topOp2}"/>
        <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0"/>
      </linearGradient>
      <linearGradient id="fmsp_wrim" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="${rimStart}" stop-opacity="${rimStartOp}"/>
        <stop offset="50%" stop-color="${rimMid}" stop-opacity="${rimMidOp}"/>
        <stop offset="100%" stop-color="#C4B5FD" stop-opacity="${rimEndOp}"/>
      </linearGradient>
      <linearGradient id="fmsp_ws" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#38BDF8" stop-opacity="0"/>
        <stop offset="26%" stop-color="${sheenCyan}" stop-opacity="${sheenCyanOp}"/>
        <stop offset="50%" stop-color="#FFFFFF" stop-opacity="${sheenCoreOp}"/>
        <stop offset="74%" stop-color="#C4B5FD" stop-opacity="${sheenEndOp}"/>
        <stop offset="100%" stop-color="#C4B5FD" stop-opacity="0"/>
      </linearGradient>
      <filter id="fmsp_wd" x="-12%" y="-18%" width="124%" height="148%">
        <feDropShadow dx="0" dy="2.5" stdDeviation="3.2" flood-color="${shadowColor}" flood-opacity="${shadowOp}"/>
      </filter>
      <clipPath id="fmsp_wc">
        <text x="5" y="56" font-family='"Segoe UI Variable Display","Inter","Segoe UI",system-ui,-apple-system,sans-serif' font-size="50" font-weight="600" letter-spacing="0.09em">Messa</text>
      </clipPath>
    </defs>
    <g filter="url(#fmsp_wd)">
      <text x="5" y="56" font-family='"Segoe UI Variable Display","Inter","Segoe UI",system-ui,-apple-system,sans-serif' font-size="50" font-weight="600" letter-spacing="0.09em" fill="url(#fmsp_wf)" stroke="url(#fmsp_wrim)" stroke-width="0.78">Messa</text>
    </g>
    <g clip-path="url(#fmsp_wc)">
      <rect x="0" y="10" width="186" height="30" fill="url(#fmsp_wtop)"/>
      <rect class="fmess-wm-sheen" x="-20" y="-8" width="126" height="94" transform="skewX(-22)" fill="url(#fmsp_ws)"/>
    </g>
  </svg>`;
}

function buildRibbonSvg(dark: boolean): string {
  const op1 = dark ? '0.74' : '0.58';
  const op2 = dark ? '0.84' : '0.66';
  const op3 = dark ? '0.72' : '0.54';
  const midColor = dark ? '#818CF8' : '#4F46E5';
  const glintCore = dark ? '#FFFFFF' : '#38BDF8';

  return `<svg class="fmess-splash-ribbon" viewBox="0 0 420 44" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id="fmsp_fl1" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#38BDF8" stop-opacity="0"/>
        <stop offset="16%" stop-color="#38BDF8" stop-opacity="${op1}"/>
        <stop offset="52%" stop-color="${midColor}" stop-opacity="${op2}"/>
        <stop offset="86%" stop-color="#C4B5FD" stop-opacity="${op3}"/>
        <stop offset="100%" stop-color="#C4B5FD" stop-opacity="0"/>
      </linearGradient>
      <linearGradient id="fmsp_fl2" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#67E8F9" stop-opacity="0"/>
        <stop offset="48%" stop-color="${glintCore}" stop-opacity="0.98"/>
        <stop offset="100%" stop-color="#C4B5FD" stop-opacity="0"/>
      </linearGradient>
    </defs>
    <path class="fmess-flow-base" d="M 10 18 C 76 34, 168 30, 246 18 C 310 8, 366 12, 410 18" stroke="url(#fmsp_fl1)" stroke-width="2.1" stroke-linecap="round"/>
    <path class="fmess-flow-glint" d="M 10 18 C 76 34, 168 30, 246 18 C 310 8, 366 12, 410 18" stroke="url(#fmsp_fl2)" stroke-width="2.6" stroke-linecap="round"/>
    <path class="fmess-flow-minor" d="M 42 27 C 106 39, 192 35, 272 24 C 324 17, 362 19, 392 23" stroke="url(#fmsp_fl1)" stroke-width="1.25" stroke-linecap="round" opacity="0.58"/>
    <path class="fmess-flow-minor-glint" d="M 42 27 C 106 39, 192 35, 272 24 C 324 17, 362 19, 392 23" stroke="url(#fmsp_fl2)" stroke-width="1.5" stroke-linecap="round" opacity="0.72"/>
  </svg>`;
}

export function installSplash(rt: Runtime, deps: SplashDeps): SplashHandle {
  const { win, doc, loc } = rt;
  if (win.opener || !win.__fmessSplashLogo || !/^\/messages(\/|$)/.test(loc.pathname)) {
    return { notifyReady: () => {} };
  }

  const dark = win.__fmessDark ?? matchMedia('(prefers-color-scheme: dark)').matches;
  const useCustomIcon = Boolean(win.__fmessCustomIcon);
  const lang = (win.__fmessSettings as { lang?: string } | undefined)?.lang;
  const slowBootLabel =
    lang === 'vi'
      ? 'Đang mở cuộc trò chuyện…'
      : rt.say('Opening your chats…', 'Đang mở cuộc trò chuyện…');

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
      background: ${dark ? '#1C1C1D' : '#FFFFFF'};
      color: ${dark ? '#F4F5F8' : '#0F172A'};
      font-family: "Segoe UI Variable Text", "Inter", "Segoe UI", system-ui, -apple-system, sans-serif;
      user-select: none;
      transition: opacity 240ms cubic-bezier(0.23, 1, 0.32, 1);
    }
    #${ID_SPLASH}.done {
      opacity: 0;
      pointer-events: none;
    }
    #${ID_SPLASH}.done,
    #${ID_SPLASH}.done *,
    #${ID_SPLASH}.done *::before,
    #${ID_SPLASH}.done *::after {
      animation: none !important;
    }
    #${ID_SPLASH} .fmess-splash-stage {
      position: relative;
      display: flex;
      flex-direction: column;
      align-items: center;
      transform: translateY(-2px);
    }
    #${ID_SPLASH} .fmess-splash-lockup {
      position: relative;
      display: flex;
      align-items: center;
      gap: 28px;
      padding: 0 14px 32px 10px;
      transition:
        transform 250ms cubic-bezier(0.23, 1, 0.32, 1),
        opacity 220ms cubic-bezier(0.23, 1, 0.32, 1);
    }
    #${ID_SPLASH}.done .fmess-splash-lockup {
      transform: translateX(10px) scale(1.03);
      opacity: 0;
    }
    #${ID_SPLASH} .fmess-splash-icon {
      position: relative;
      width: 112px;
      height: 112px;
      flex: none;
      display: grid;
      place-items: center;
    }
    #${ID_SPLASH} .fmess-splash-svg {
      width: 100%;
      height: 100%;
      display: block;
      overflow: visible;
    }
    #${ID_SPLASH} .fmess-splash-custom {
      position: relative;
      width: 96px;
      height: 96px;
      border-radius: 22px;
      overflow: hidden;
      box-shadow: 0 12px 26px -10px rgba(30, 27, 75, 0.28);
      animation: fmess-rf-bloom 560ms cubic-bezier(0.22, 1, 0.36, 1) both;
    }
    #${ID_SPLASH} .fmess-splash-custom img {
      width: 100%;
      height: 100%;
      display: block;
      object-fit: contain;
    }
    #${ID_SPLASH} .fmess-splash-custom::after {
      content: "";
      position: absolute;
      inset: -30%;
      background: linear-gradient(115deg, transparent 36%, rgba(255, 255, 255, 0.50) 50%, transparent 64%);
      transform: translateX(-115%);
      animation: fmess-custom-sheen 3000ms cubic-bezier(0.38, 0.02, 0.16, 1) 450ms infinite;
    }
    #${ID_SPLASH} .fmess-ml-back {
      transform-box: fill-box;
      transform-origin: center;
      animation: fmess-rf-bloom 540ms cubic-bezier(0.23, 1, 0.32, 1) 0ms both;
    }
    #${ID_SPLASH} .fmess-ml-mid {
      transform-box: fill-box;
      transform-origin: center;
      animation: fmess-rf-bloom 560ms cubic-bezier(0.23, 1, 0.32, 1) 55ms both;
    }
    #${ID_SPLASH} .fmess-ml-front {
      transform-box: fill-box;
      transform-origin: center;
      animation: fmess-rf-bloom 600ms cubic-bezier(0.22, 1, 0.36, 1) 115ms both;
    }
    #${ID_SPLASH} .fmess-ridge-trace {
      stroke-dasharray: 195 920;
      stroke-dashoffset: 245;
      opacity: 0;
      animation: fmess-opt-ridge 3400ms cubic-bezier(0.38, 0.02, 0.16, 1) 380ms infinite;
    }
    #${ID_SPLASH} .fmess-ribbon-trace {
      stroke-dasharray: 230 1120;
      stroke-dashoffset: 280;
      opacity: 0;
      animation: fmess-opt-ribbon 3400ms cubic-bezier(0.38, 0.02, 0.16, 1) 490ms infinite;
    }
    #${ID_SPLASH} .fmess-prism-sweep {
      transform: translateX(-620px);
      opacity: 0;
      animation: fmess-opt-slab 3400ms cubic-bezier(0.38, 0.02, 0.16, 1) 460ms infinite;
    }
    #${ID_SPLASH} .fmess-tail-trace {
      stroke-dasharray: 190 900;
      stroke-dashoffset: 230;
      opacity: 0;
      animation: fmess-opt-tail 3400ms cubic-bezier(0.38, 0.02, 0.16, 1) 640ms infinite;
    }
    #${ID_SPLASH} .fmess-splash-word-wrap {
      display: flex;
      align-items: center;
      opacity: 0;
      animation: fmess-word-glide 580ms cubic-bezier(0.23, 1, 0.32, 1) 150ms both;
    }
    #${ID_SPLASH} .fmess-wm-sheen {
      transform: translateX(-280px);
      opacity: 0;
      animation: fmess-wm-glaze 3400ms cubic-bezier(0.38, 0.02, 0.16, 1) 660ms infinite;
    }
    #${ID_SPLASH} .fmess-splash-ribbon {
      position: absolute;
      left: -14px;
      right: -14px;
      bottom: 0;
      width: calc(100% + 28px);
      height: 44px;
      overflow: visible;
      pointer-events: none;
    }
    #${ID_SPLASH} .fmess-flow-base {
      stroke-dasharray: 520;
      stroke-dashoffset: 520;
      animation: fmess-draw-flow 740ms cubic-bezier(0.22, 1, 0.36, 1) 40ms both;
    }
    #${ID_SPLASH} .fmess-flow-minor {
      stroke-dasharray: 460;
      stroke-dashoffset: 460;
      animation: fmess-draw-flow 800ms cubic-bezier(0.22, 1, 0.36, 1) 120ms both;
    }
    #${ID_SPLASH} .fmess-flow-glint {
      stroke-dasharray: 96 520;
      stroke-dashoffset: 110;
      animation: fmess-wave-travel 3400ms cubic-bezier(0.38, 0.02, 0.16, 1) 520ms infinite;
    }
    #${ID_SPLASH} .fmess-flow-minor-glint {
      stroke-dasharray: 64 460;
      stroke-dashoffset: 80;
      animation: fmess-minor-travel 3400ms cubic-bezier(0.38, 0.02, 0.16, 1) 620ms infinite;
    }
    #${ID_SPLASH} .fmess-splash-status {
      position: absolute;
      top: calc(100% + 16px);
      left: 50%;
      transform: translate(-50%, 4px);
      white-space: nowrap;
      font: 400 12.5px/1.4 "Segoe UI Variable Text", "Inter", "Segoe UI", system-ui, sans-serif;
      color: ${dark ? '#8E95A5' : '#6B7280'};
      opacity: 0;
      pointer-events: none;
      transition:
        opacity 320ms cubic-bezier(0.23, 1, 0.32, 1),
        transform 320ms cubic-bezier(0.23, 1, 0.32, 1);
    }
    #${ID_SPLASH}[data-slow-boot="true"] .fmess-splash-status {
      opacity: 1;
      transform: translate(-50%, 0);
    }
    @media (max-width: 470px) {
      #${ID_SPLASH} .fmess-splash-lockup {
        flex-direction: column;
        gap: 14px;
        padding: 0 12px 30px;
      }
      #${ID_SPLASH} .fmess-splash-icon { width: 96px; height: 96px; }
      #${ID_SPLASH} .fmess-splash-word { width: 156px; height: 64px; }
      #${ID_SPLASH} .fmess-splash-ribbon { left: -10px; right: -10px; width: calc(100% + 20px); height: 34px; }
    }
    @keyframes fmess-rf-bloom {
      0%   { opacity: 0.12; transform: translate(-8px, 6px) scale(0.945); }
      100% { opacity: 1;    transform: translate(0, 0) scale(1); }
    }
    @keyframes fmess-word-glide {
      0%   { opacity: 0; transform: translateY(10px); }
      100% { opacity: 1; transform: translateY(0); }
    }
    @keyframes fmess-draw-flow { to { stroke-dashoffset: 0; } }
    @keyframes fmess-opt-ridge {
      0%   { stroke-dashoffset: 245; opacity: 0; }
      10%  { opacity: 0.92; }
      42%  { stroke-dashoffset: -540; opacity: 0.14; }
      52%  { stroke-dashoffset: -560; opacity: 0; }
      100% { stroke-dashoffset: -560; opacity: 0; }
    }
    @keyframes fmess-opt-ribbon {
      0%   { stroke-dashoffset: 280; opacity: 0; }
      14%  { opacity: 0.98; }
      48%  { stroke-dashoffset: -750; opacity: 0.18; }
      58%  { stroke-dashoffset: -770; opacity: 0; }
      100% { stroke-dashoffset: -770; opacity: 0; }
    }
    @keyframes fmess-opt-slab {
      0%   { transform: translateX(-620px); opacity: 0; }
      12%  { opacity: 0.90; }
      52%  { transform: translateX(640px); opacity: 0.25; }
      62%  { transform: translateX(680px); opacity: 0; }
      100% { transform: translateX(680px); opacity: 0; }
    }
    @keyframes fmess-opt-tail {
      0%   { stroke-dashoffset: 230; opacity: 0; }
      16%  { opacity: 0.88; }
      50%  { stroke-dashoffset: -580; opacity: 0; }
      100% { stroke-dashoffset: -580; opacity: 0; }
    }
    @keyframes fmess-wm-glaze {
      0%   { transform: translateX(-280px); opacity: 0; }
      14%  { opacity: 0.96; }
      54%  { transform: translateX(460px); opacity: 0.22; }
      66%  { transform: translateX(490px); opacity: 0; }
      100% { transform: translateX(490px); opacity: 0; }
    }
    @keyframes fmess-wave-travel {
      0%   { stroke-dashoffset: 110; opacity: 0; }
      14%  { opacity: 1; }
      56%  { stroke-dashoffset: -460; opacity: 0.20; }
      66%  { opacity: 0; }
      100% { stroke-dashoffset: -460; opacity: 0; }
    }
    @keyframes fmess-minor-travel {
      0%   { stroke-dashoffset: 80; opacity: 0; }
      16%  { opacity: 0.85; }
      58%  { stroke-dashoffset: -400; opacity: 0.12; }
      68%  { opacity: 0; }
      100% { stroke-dashoffset: -400; opacity: 0; }
    }
    @keyframes fmess-custom-sheen {
      0%, 10% { transform: translateX(-115%); opacity: 0; }
      20%     { opacity: 1; }
      58%     { transform: translateX(115%); opacity: 0; }
      100%    { transform: translateX(115%); opacity: 0; }
    }
    @keyframes fmess-rm-pulse {
      0%, 100% { opacity: 0.45; }
      50%      { opacity: 0.92; }
    }
    #${ID_SPLASH}[data-motion="off"] * {
      animation-duration: 0.01ms !important;
      animation-iteration-count: 1 !important;
      transition-duration: 120ms !important;
    }
    #${ID_SPLASH}[data-motion="off"] .fmess-flow-base {
      stroke-dashoffset: 0 !important;
      animation: fmess-rm-pulse 2400ms ease-in-out infinite !important;
    }
    @media (prefers-reduced-motion: reduce) {
      #${ID_SPLASH}:not([data-motion="on"]) * {
        animation-duration: 0.01ms !important;
        animation-iteration-count: 1 !important;
        transition-duration: 120ms !important;
      }
      #${ID_SPLASH}:not([data-motion="on"]) .fmess-flow-base {
        stroke-dashoffset: 0 !important;
        animation: fmess-rm-pulse 2400ms ease-in-out infinite !important;
      }
    }
  `;

  const iconHtml = useCustomIcon
    ? `<div class="fmess-splash-custom"><img alt="" src="${win.__fmessSplashLogo}"></div>`
    : buildMessaCrystalSvg();

  const splash = doc.createElement('div');
  splash.id = ID_SPLASH;
  const motionPref = win.__fmessSettings?.motion;
  if (motionPref === 'on' || motionPref === 'off') {
    splash.setAttribute('data-motion', motionPref);
  }
  splash.innerHTML = `<div class="fmess-splash-stage"><div class="fmess-splash-lockup"><div class="fmess-splash-icon">${iconHtml}</div><div class="fmess-splash-word-wrap">${buildWordmarkSvg(dark)}</div>${buildRibbonSvg(dark)}</div><div class="fmess-splash-status">${slowBootLabel}</div></div>`;

  const ObserverCtor =
    (win as unknown as { MutationObserver?: typeof MutationObserver }).MutationObserver ??
    (typeof MutationObserver === 'function' ? MutationObserver : undefined);

  let finished = false;
  let firstRowAt = 0;
  let checkFrame = 0;
  let pinnedCapTimer: ReturnType<typeof rt.setTimeout> | 0 = 0;
  let slowBootTimer: ReturnType<typeof rt.setTimeout> | 0 = 0;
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
    if (slowBootTimer) {
      rt.clearTimeout(slowBootTimer);
      slowBootTimer = 0;
    }
    if (hardTimeout) {
      rt.clearTimeout(hardTimeout);
      hardTimeout = 0;
    }
    splash.classList.add('done');
    rt.setTimeout(() => {
      splash.remove();
      splashStyle.remove();
    }, EXIT_CLEANUP_MS);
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

  slowBootTimer = rt.setTimeout(() => {
    if (!finished) splash.setAttribute('data-slow-boot', 'true');
  }, SLOW_BOOT_MS);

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
