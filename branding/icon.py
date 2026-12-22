"""Messa app icon: a luminous cobalt-to-violet crystal speech bubble wrapped in a
sweeping frosted optical ribbon with iridescent caustics.

    python branding/icon.py OUT_DIR            # icon-16.svg ... icon-1024.svg
    python branding/icon.py --themes OUT_DIR   # zalo-256.svg ... teams-512.svg

Render the high-resolution SVG at 2048x2048 with transparent background (e.g.
Chrome headless --headless=new --force-device-scale-factor=1
--default-background-color=00000000 --window-size=2048,2048), then downsample
with premultiplied-alpha Lanczos into app-icon.png, src-tauri/icons/*.png,
multi-size icon.ico (16/24/32/48/64/128/256), and src-tauri/icons/themes/*.png.
"""
import math
import pathlib
import re
import sys

SVG_LARGE_BODY = """  <defs>
    <filter id="g02e_l_shadow" x="-12%" y="-12%" width="124%" height="126%">
      <feDropShadow dx="0" dy="10" stdDeviation="10" flood-color="#1E1B4B" flood-opacity="0.26"/>
      <feDropShadow dx="0" dy="4" stdDeviation="7" flood-color="#6366F1" flood-opacity="0.18"/>
    </filter>
    <filter id="g02e_l_ao" x="-20%" y="-20%" width="140%" height="140%">
      <feDropShadow dx="0" dy="14" stdDeviation="14" flood-color="#1E1B4B" flood-opacity="0.30"/>
    </filter>
    <linearGradient id="g02e_l_back" x1="4%" y1="0%" x2="96%" y2="100%">
      <stop offset="0%" stop-color="#38BDF8"/>
      <stop offset="46%" stop-color="#4F46E5"/>
      <stop offset="100%" stop-color="#4C1D95"/>
    </linearGradient>
    <radialGradient id="g02e_l_backGlow" cx="32%" cy="22%" r="60%">
      <stop offset="0%" stop-color="#A5F3FC" stop-opacity="0.40"/>
      <stop offset="55%" stop-color="#C4B5FD" stop-opacity="0.16"/>
      <stop offset="100%" stop-color="#C4B5FD" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="g02e_l_mid" x1="0%" y1="100%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#3730A3"/>
      <stop offset="48%" stop-color="#6366F1"/>
      <stop offset="100%" stop-color="#22D3EE"/>
    </linearGradient>
    <linearGradient id="g02e_l_front" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.97"/>
      <stop offset="34%" stop-color="#ECFEFF" stop-opacity="0.91"/>
      <stop offset="70%" stop-color="#E0E7FF" stop-opacity="0.88"/>
      <stop offset="100%" stop-color="#C4B5FD" stop-opacity="0.91"/>
    </linearGradient>
    <linearGradient id="g02e_l_caustic" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#67E8F9" stop-opacity="0.95"/>
      <stop offset="38%" stop-color="#38BDF8" stop-opacity="0.88"/>
      <stop offset="72%" stop-color="#818CF8" stop-opacity="0.88"/>
      <stop offset="100%" stop-color="#A855F7" stop-opacity="0.90"/>
    </linearGradient>
    <linearGradient id="g02e_l_sheen" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.14"/>
      <stop offset="44%" stop-color="#FFFFFF" stop-opacity="0.96"/>
      <stop offset="76%" stop-color="#E0F2FE" stop-opacity="0.54"/>
      <stop offset="100%" stop-color="#F5D0FE" stop-opacity="0.30"/>
    </linearGradient>
    <linearGradient id="g02e_l_rim" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.99"/>
      <stop offset="38%" stop-color="#A5F3FC" stop-opacity="0.90"/>
      <stop offset="72%" stop-color="#DDD6FE" stop-opacity="0.88"/>
      <stop offset="100%" stop-color="#F0ABFC" stop-opacity="0.86"/>
    </linearGradient>
    <linearGradient id="g02e_l_edgeIridescent" x1="0%" y1="100%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#67E8F9" stop-opacity="0.92"/>
      <stop offset="52%" stop-color="#A7F3D0" stop-opacity="0.86"/>
      <stop offset="100%" stop-color="#E879F9" stop-opacity="0.72"/>
    </linearGradient>
    <clipPath id="g02e_l_frontClip">
      <path d="M174 612 C148 524 206 434 322 398 C442 360 546 396 632 320 C698 262 742 208 796 234 C858 264 892 372 854 486 C818 594 716 670 584 666 C458 662 376 648 268 712 C218 742 188 698 174 612 Z"/>
    </clipPath>
    <clipPath id="g02e_l_midClip">
      <path d="M710 278 C836 398 872 586 774 716 C680 842 496 876 352 814 L228 858 C206 866 186 846 196 824 L236 694 C346 676 482 640 578 560 C658 494 686 394 710 278 Z"/>
    </clipPath>
  </defs>
  <g filter="url(#g02e_l_shadow)" transform="translate(-121.64,-134.04) scale(1.24)">
    <path d="M174 612 C122 480 168 318 292 238 C418 156 598 172 710 278 C758 326 788 384 800 442 C728 374 608 354 502 404 C396 454 322 560 256 666 C226 714 190 658 174 612 Z" fill="url(#g02e_l_back)" stroke="#E0E7FF" stroke-width="4.5" stroke-opacity="0.54"/>
    <path d="M174 612 C122 480 168 318 292 238 C418 156 598 172 710 278 C758 326 788 384 800 442 C728 374 608 354 502 404 C396 454 322 560 256 666 C226 714 190 658 174 612 Z" fill="url(#g02e_l_backGlow)"/>
    <path d="M300 254 C418 180 580 192 686 284" fill="none" stroke="#FFFFFF" stroke-width="9" stroke-linecap="round" stroke-opacity="0.58"/>
    <path d="M710 278 C836 398 872 586 774 716 C680 842 496 876 352 814 L228 858 C206 866 186 846 196 824 L236 694 C346 676 482 640 578 560 C658 494 686 394 710 278 Z" fill="url(#g02e_l_mid)" stroke="#C7D2FE" stroke-width="4" stroke-opacity="0.44"/>
    <g clip-path="url(#g02e_l_midClip)">
      <path d="M276 784 C438 842 626 818 742 706" fill="none" stroke="#A5F3FC" stroke-width="11" stroke-linecap="round" stroke-opacity="0.38"/>
    </g>
    <g filter="url(#g02e_l_ao)">
      <path d="M174 612 C148 524 206 434 322 398 C442 360 546 396 632 320 C698 262 742 208 796 234 C858 264 892 372 854 486 C818 594 716 670 584 666 C458 662 376 648 268 712 C218 742 188 698 174 612 Z" fill="url(#g02e_l_front)"/>
      <g clip-path="url(#g02e_l_frontClip)">
        <path d="M144 628 C174 476 318 366 504 366 C644 366 762 316 854 220 L904 464 C744 572 584 602 430 652 C320 688 232 744 170 750 Z" fill="url(#g02e_l_caustic)" stroke="url(#g02e_l_edgeIridescent)" stroke-width="11"/>
        <path d="M266 714 C424 588 612 496 836 428 L890 524 C684 644 532 716 368 770 Z" fill="#FFFFFF" fill-opacity="0.30"/>
        <path d="M230 526 C312 442 424 434 532 406 C634 380 720 314 786 280" fill="none" stroke="url(#g02e_l_sheen)" stroke-width="24" stroke-linecap="round"/>
        <path d="M848 480 C814 584 718 658 588 660" fill="none" stroke="#FFFFFF" stroke-width="7.5" stroke-linecap="round" stroke-opacity="0.90"/>
        <path d="M202 576 C196 508 244 442 332 412 C436 378 538 408 624 336" fill="none" stroke="#FFFFFF" stroke-width="4.5" stroke-linecap="round" stroke-opacity="0.74"/>
      </g>
      <path d="M174 612 C148 524 206 434 322 398 C442 360 546 396 632 320 C698 262 742 208 796 234 C858 264 892 372 854 486 C818 594 716 670 584 666 C458 662 376 648 268 712 C218 742 188 698 174 612 Z" fill="none" stroke="url(#g02e_l_rim)" stroke-width="7"/>
    </g>
  </g>"""

SVG_SMALL_BODY = """  <defs>
    <linearGradient id="g02e_s_back" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#38BDF8"/>
      <stop offset="55%" stop-color="#4F46E5"/>
      <stop offset="100%" stop-color="#4C1D95"/>
    </linearGradient>
    <linearGradient id="g02e_s_mid" x1="0%" y1="100%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#3730A3"/>
      <stop offset="100%" stop-color="#06B6D4"/>
    </linearGradient>
    <linearGradient id="g02e_s_front" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF"/>
      <stop offset="48%" stop-color="#E0E7FF"/>
      <stop offset="100%" stop-color="#A855F7"/>
    </linearGradient>
    <linearGradient id="g02e_s_caustic" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#67E8F9"/>
      <stop offset="52%" stop-color="#818CF8"/>
      <stop offset="100%" stop-color="#6D28D9"/>
    </linearGradient>
    <clipPath id="g02e_s_frontClip">
      <path d="M116 644 C84 538 152 430 292 384 C432 338 558 386 660 300 C744 228 796 154 866 182 C944 214 988 348 942 486 C900 612 780 704 626 698 C476 694 372 674 238 758 C176 798 138 746 116 644 Z"/>
    </clipPath>
  </defs>
  <path d="M116 644 C56 488 112 290 264 192 C416 94 636 112 768 238 C828 296 862 364 876 434 C788 354 648 330 520 388 C392 448 302 574 218 704 C180 762 136 696 116 644 Z" fill="url(#g02e_s_back)"/>
  <path d="M768 238 C918 384 962 612 842 768 C730 916 510 958 334 880 L196 918 C168 928 144 904 156 878 L202 726 C324 710 492 666 608 572 C706 492 738 372 768 238 Z" fill="url(#g02e_s_mid)"/>
  <path d="M116 644 C84 538 152 430 292 384 C432 338 558 386 660 300 C744 228 796 154 866 182 C944 214 988 348 942 486 C900 612 780 704 626 698 C476 694 372 674 238 758 C176 798 138 746 116 644 Z" fill="url(#g02e_s_front)"/>
  <g clip-path="url(#g02e_s_frontClip)">
    <path d="M116 644 C56 488 112 290 264 192 C416 94 636 112 768 238 C828 296 862 364 876 434 C788 354 648 330 520 388 C392 448 302 574 218 704 C180 762 136 696 116 644 Z" fill="url(#g02e_s_caustic)" stroke="#A5F3FC" stroke-width="24"/>
  </g>
  <path d="M116 644 C84 538 152 430 292 384 C432 338 558 386 660 300 C744 228 796 154 866 182 C944 214 988 348 942 486 C900 612 780 704 626 698 C476 694 372 674 238 758 C176 798 138 746 116 644 Z" fill="none" stroke="#ECFEFF" stroke-width="20"/>
  <path d="M210 530 C300 438 432 422 558 390 C680 358 784 280 854 242" fill="none" stroke="#FFFFFF" stroke-width="28" stroke-linecap="round" stroke-opacity="0.90"/>"""


def superellipse(cx, cy, w, h, n, steps=720):
    pts = []
    for i in range(steps):
        t = 2 * math.pi * i / steps
        c, s = math.cos(t), math.sin(t)
        pts.append(
            f"{cx + (w / 2) * math.copysign(abs(c) ** (2 / n), c):.2f},"
            f"{cy + (h / 2) * math.copysign(abs(s) ** (2 / n), s):.2f}"
        )
    return "M" + " L".join(pts) + " Z"


SQUIRCLE = superellipse(512, 512, 824, 824, 5.0)
BRANDS = pathlib.Path(__file__).parent / "brands"


def svg(size):
    body = SVG_SMALL_BODY if size <= 32 else SVG_LARGE_BODY
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 1024 1024">\n'
        f"{body}\n"
        f"</svg>\n"
    )


def inner(svg_text):
    return svg_text[svg_text.index(">", svg_text.index("<svg")) + 1 : svg_text.rindex("</svg>")]


def brand(name):
    logo = (BRANDS / f"{name}.svg").read_text(encoding="utf-8")
    if name == "zalo":
        return f'<g filter="url(#logoshadow)"><g transform="translate(100,100) scale({824 / 50:.4f})">{inner(logo)}</g></g>'
    if name == "teams":
        return (
            f'<g filter="url(#logoshadow)"><path d="{SQUIRCLE}" fill="#ffffff"/></g>\n'
            f'<g transform="translate(176,176) scale(28)">{inner(logo)}</g>'
        )
    paths = [
        p
        for p in re.findall(r"<path[^>]*/>", logo)
        if 'filter="url(#a)"' not in p and "linearGradient1780" not in p
    ]
    defs = re.search(r"<defs>.*?</defs>", logo).group(0)
    return (
        f'<g filter="url(#logoshadow)"><path d="{SQUIRCLE}" fill="url(#wa)"/></g>\n'
        f'{defs}<g transform="translate({512 - 87.2 * 3.6:.1f},{512 - 87.2 * 3.6:.1f}) scale(3.6)">{"".join(paths)}</g>'
    )


def themed(size, name):
    """A brand's logo with Messa's icon as a badge in the bottom-right corner."""
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 1024 1024">
<defs>
  <filter id="logoshadow" filterUnits="userSpaceOnUse" x="0" y="0" width="1024" height="1024"><feDropShadow dx="0" dy="8" stdDeviation="8" flood-color="#000" flood-opacity="0.35"/></filter>
  <filter id="badgeshadow" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="6" stdDeviation="10" flood-color="#0F172A" flood-opacity="0.45"/></filter>
  <linearGradient id="wa" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5FE07A"/><stop offset="1" stop-color="#1FAF4B"/></linearGradient>
</defs>
{brand(name)}
<g filter="url(#badgeshadow)" transform="translate(556,556) scale(0.45)">
{SVG_LARGE_BODY}
</g>
</svg>
'''


if __name__ == "__main__":
    if sys.argv[1] == "--themes":
        out = pathlib.Path(sys.argv[2])
        out.mkdir(parents=True, exist_ok=True)
        for name in ("zalo", "whatsapp", "teams"):
            for size in (256, 512):
                (out / f"{name}-{size}.svg").write_text(themed(size, name), encoding="utf-8")
        sys.exit()
    out = pathlib.Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    for size in (16, 32, 64, 128, 256, 512, 1024):
        (out / f"icon-{size}.svg").write_text(svg(size), encoding="utf-8")
