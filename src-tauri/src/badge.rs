use std::sync::atomic::{AtomicI64, Ordering};

use tauri::{Manager, Runtime, WebviewWindow};

use crate::{settings, MAIN_WINDOW};

/// Visual style of the taskbar unread indicator on Windows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BadgeStyle {
    Dot,
    Number,
}

impl BadgeStyle {
    pub fn from_setting(value: &str) -> Self {
        match value.trim() {
            "dot" => Self::Dot,
            _ => Self::Number,
        }
    }
}

/// The unread chat count inject.js last reported.
static UNREAD: AtomicI64 = AtomicI64::new(0);

#[cfg(target_os = "windows")]
static LAST_OVERLAY: std::sync::Mutex<Option<(BadgeStyle, i64, u32)>> = std::sync::Mutex::new(None);

/// Called by inject.js with the number of unread chats in the list. (The page
/// title counts Facebook's own notifications, so it can't be used.)
#[tauri::command]
pub fn set_unread_count<R: Runtime>(app: tauri::AppHandle<R>, count: i64) {
    #[cfg(debug_assertions)]
    eprintln!("[messa] unread chats: {count}");
    UNREAD.store(count, Ordering::Relaxed);
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        refresh(&window);
    }
}

/// Shows the last reported count, or nothing when the badge is turned off.
pub fn refresh<R: Runtime>(window: &WebviewWindow<R>) {
    let settings = settings::current(window.app_handle());
    let count = if settings.badge {
        UNREAD.load(Ordering::Relaxed)
    } else {
        0
    };
    let style = BadgeStyle::from_setting(&settings.badge_style);
    show(window, count, style);
}

/// Clears the cached overlay state and re-applies the badge (used after DPI
/// changes or taskbar button rebuilds).
#[cfg(target_os = "windows")]
pub fn reapply<R: Runtime>(window: &WebviewWindow<R>) {
    if let Ok(mut last) = LAST_OVERLAY.lock() {
        *last = None;
    }
    refresh(window);
}

#[cfg(not(target_os = "windows"))]
fn show<R: Runtime>(window: &WebviewWindow<R>, count: i64, _style: BadgeStyle) {
    let _ = window.set_badge_count((count > 0).then_some(count));
}

/// Windows uses an overlay icon rather than a native numeric badge.
#[cfg(target_os = "windows")]
fn show<R: Runtime>(window: &WebviewWindow<R>, count: i64, style: BadgeStyle) {
    let size = taskbar_badge_size(window);
    let key = if count > 0 {
        let clamped = match style {
            BadgeStyle::Dot => 1,
            BadgeStyle::Number => count.min(10),
        };
        Some((style, clamped, size))
    } else {
        None
    };

    if LAST_OVERLAY.lock().is_ok_and(|last| *last == key) {
        return;
    }

    let icon = key
        .and_then(|_| badge_rgba_sized(style, count, size))
        .map(|rgba| tauri::image::Image::new_owned(rgba, size, size));
    if window.set_overlay_icon(icon).is_ok() {
        if let Ok(mut last) = LAST_OVERLAY.lock() {
            *last = key;
        }
    }
}

#[cfg(target_os = "windows")]
fn taskbar_badge_size<R: Runtime>(window: &WebviewWindow<R>) -> u32 {
    use windows_sys::Win32::UI::{
        HiDpi::{GetDpiForWindow, GetSystemMetricsForDpi},
        WindowsAndMessaging::{GetSystemMetrics, SM_CXSMICON},
    };
    // SAFETY: Win32 DPI and metric queries accept any HWND and fall back cleanly.
    let metric = unsafe {
        let dpi = window
            .hwnd()
            .ok()
            .map(|hwnd| GetDpiForWindow(hwnd.0))
            .unwrap_or(0);
        if dpi > 0 {
            GetSystemMetricsForDpi(SM_CXSMICON, dpi)
        } else {
            GetSystemMetrics(SM_CXSMICON)
        }
    };
    metric.clamp(16, 64) as u32
}

#[cfg(any(target_os = "windows", test))]
const BADGE_SIZE: u32 = 16;

// Compact 3x5 bitmap font fallback for GDI failures and non-Windows unit tests.
#[cfg(any(target_os = "windows", test))]
const DIGITS: [[u8; 5]; 10] = [
    [0b111, 0b101, 0b101, 0b101, 0b111],
    [0b010, 0b110, 0b010, 0b010, 0b111],
    [0b111, 0b001, 0b111, 0b100, 0b111],
    [0b111, 0b001, 0b111, 0b001, 0b111],
    [0b101, 0b101, 0b111, 0b001, 0b001],
    [0b111, 0b100, 0b111, 0b001, 0b111],
    [0b111, 0b100, 0b111, 0b101, 0b111],
    [0b111, 0b001, 0b010, 0b010, 0b010],
    [0b111, 0b101, 0b111, 0b101, 0b111],
    [0b111, 0b101, 0b111, 0b001, 0b111],
];

#[cfg(any(target_os = "windows", test))]
fn badge_rgba_sized(style: BadgeStyle, count: i64, size: u32) -> Option<Vec<u8>> {
    if count <= 0 || size == 0 {
        return None;
    }
    match style {
        BadgeStyle::Dot => Some(render_dot_badge(size)),
        BadgeStyle::Number => {
            #[cfg(target_os = "windows")]
            if let Some(rgba) = render_system_font_badge(count, size) {
                return Some(rgba);
            }
            Some(render_bitmap_badge(count, size))
        }
    }
}

#[cfg(any(target_os = "windows", test))]
fn render_dot_badge(size: u32) -> Vec<u8> {
    let scale = 4u32;
    let hi = size * scale;
    let center = (hi as f32 - 1.0) / 2.0;
    let radius = center + 0.5;
    let samples = (scale * scale) as f32;
    let mut out = vec![0u8; (size * size * 4) as usize];
    for dy in 0..size {
        for dx in 0..size {
            let mut sum_a = 0.0f32;
            for sy in 0..scale {
                let y = (dy * scale + sy) as f32;
                for sx in 0..scale {
                    let x = (dx * scale + sx) as f32;
                    let dist = ((x - center).powi(2) + (y - center).powi(2)).sqrt();
                    sum_a += (radius - dist).clamp(0.0, 1.0);
                }
            }
            let a = ((sum_a / samples) * 255.0).round().clamp(0.0, 255.0) as u8;
            if a > 0 {
                let i = ((dy * size + dx) * 4) as usize;
                out[i] = 0xE5;
                out[i + 1] = 0x39;
                out[i + 2] = 0x35;
                out[i + 3] = a;
            }
        }
    }
    out
}

#[cfg(target_os = "windows")]
fn render_system_font_badge(count: i64, size: u32) -> Option<Vec<u8>> {
    use std::ptr::null_mut;
    use windows_sys::Win32::{
        Foundation::RECT,
        Graphics::Gdi::{
            CreateCompatibleDC, CreateDIBSection, CreateFontIndirectW, DeleteDC, DeleteObject,
            DrawTextW, SelectObject, SetBkMode, SetTextColor, ANTIALIASED_QUALITY, BITMAPINFO,
            BITMAPINFOHEADER, BI_RGB, CLIP_DEFAULT_PRECIS, DEFAULT_CHARSET, DEFAULT_PITCH,
            DIB_RGB_COLORS, DT_CENTER, DT_NOPREFIX, DT_SINGLELINE, DT_VCENTER, FF_SWISS,
            FW_SEMIBOLD, LOGFONTW, OUT_TT_PRECIS, TRANSPARENT,
        },
        UI::WindowsAndMessaging::{
            SystemParametersInfoW, NONCLIENTMETRICSW, SPI_GETNONCLIENTMETRICS,
        },
    };

    let label = if count <= 9 {
        count.to_string()
    } else {
        "9+".to_string()
    };
    let wide: Vec<u16> = label.encode_utf16().chain(Some(0)).collect();

    let scale = 4u32;
    let hi = size.checked_mul(scale)?;
    let font_height = -((hi as f32 * if label.len() == 1 { 0.72 } else { 0.58 }).round() as i32);

    let mut lf: LOGFONTW = unsafe { std::mem::zeroed() };
    let mut got_system_font = false;
    unsafe {
        let mut ncm: NONCLIENTMETRICSW = std::mem::zeroed();
        ncm.cbSize = std::mem::size_of::<NONCLIENTMETRICSW>() as u32;
        if SystemParametersInfoW(
            SPI_GETNONCLIENTMETRICS,
            ncm.cbSize,
            (&mut ncm as *mut NONCLIENTMETRICSW).cast(),
            0,
        ) != 0
            && ncm.lfMessageFont.lfFaceName[0] != 0
        {
            lf = ncm.lfMessageFont;
            got_system_font = true;
        }
    }
    if !got_system_font {
        for (dst, ch) in lf.lfFaceName.iter_mut().zip("Segoe UI".encode_utf16()) {
            *dst = ch;
        }
    }
    lf.lfHeight = font_height;
    lf.lfWidth = 0;
    lf.lfEscapement = 0;
    lf.lfOrientation = 0;
    lf.lfItalic = 0;
    lf.lfUnderline = 0;
    lf.lfStrikeOut = 0;
    lf.lfWeight = FW_SEMIBOLD as i32;
    lf.lfCharSet = DEFAULT_CHARSET;
    lf.lfOutPrecision = OUT_TT_PRECIS;
    lf.lfClipPrecision = CLIP_DEFAULT_PRECIS;
    lf.lfQuality = ANTIALIASED_QUALITY;
    lf.lfPitchAndFamily = DEFAULT_PITCH | FF_SWISS;

    let mut mask = vec![0u8; (hi * hi) as usize];
    let mut min_x = hi;
    let mut min_y = hi;
    let mut max_x = 0u32;
    let mut max_y = 0u32;
    let mut found_ink = false;

    // SAFETY: All GDI objects are checked for null and restored/deleted before returning.
    unsafe {
        let hdc = CreateCompatibleDC(null_mut());
        if hdc.is_null() {
            return None;
        }

        let bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: hi as i32,
                biHeight: -(hi as i32), // top-down DIB
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB,
                biSizeImage: 0,
                biXPelsPerMeter: 0,
                biYPelsPerMeter: 0,
                biClrUsed: 0,
                biClrImportant: 0,
            },
            bmiColors: [std::mem::zeroed()],
        };

        let mut bits: *mut core::ffi::c_void = null_mut();
        let hbm = CreateDIBSection(hdc, &bmi, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
        if hbm.is_null() || bits.is_null() {
            if !hbm.is_null() {
                DeleteObject(hbm.cast());
            }
            DeleteDC(hdc);
            return None;
        }

        let old_bm = SelectObject(hdc, hbm.cast());
        let hfont = CreateFontIndirectW(&lf);
        if hfont.is_null() {
            SelectObject(hdc, old_bm);
            DeleteObject(hbm.cast());
            DeleteDC(hdc);
            return None;
        }
        let old_font = SelectObject(hdc, hfont.cast());

        let total_bytes = (hi * hi * 4) as usize;
        std::ptr::write_bytes(bits.cast::<u8>(), 0, total_bytes);
        SetBkMode(hdc, TRANSPARENT as i32);
        SetTextColor(hdc, 0x00FF_FFFF);

        let mut rect = RECT {
            left: 0,
            top: 0,
            right: hi as i32,
            bottom: hi as i32,
        };
        DrawTextW(
            hdc,
            wide.as_ptr(),
            -1,
            &mut rect,
            DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX,
        );

        let src = std::slice::from_raw_parts(bits.cast::<u8>(), total_bytes);
        for y in 0..hi {
            let row = (y * hi) as usize;
            for x in 0..hi {
                // BGRA pixel on black background: red channel (offset +2) holds coverage.
                let lum = src[(row + x as usize) * 4 + 2];
                mask[row + x as usize] = lum;
                if lum > 8 {
                    found_ink = true;
                    min_x = min_x.min(x);
                    min_y = min_y.min(y);
                    max_x = max_x.max(x);
                    max_y = max_y.max(y);
                }
            }
        }

        SelectObject(hdc, old_font);
        SelectObject(hdc, old_bm);
        DeleteObject(hfont.cast());
        DeleteObject(hbm.cast());
        DeleteDC(hdc);
    }

    if !found_ink {
        return None;
    }

    let center = (hi as f32 - 1.0) / 2.0;
    let radius = center + 0.5;
    let ink_cx = (min_x as f32 + max_x as f32) / 2.0;
    let ink_cy = (min_y as f32 + max_y as f32) / 2.0;
    let shift_x = (ink_cx - center).round() as i32;
    let shift_y = (ink_cy - center).round() as i32;

    let mut hi_cov = vec![0.0f32; (hi * hi) as usize];
    let mut hi_alpha = vec![0.0f32; (hi * hi) as usize];
    for y in 0..hi {
        let sy = y as i32 + shift_y;
        for x in 0..hi {
            let sx = x as i32 + shift_x;
            let dist = ((x as f32 - center).powi(2) + (y as f32 - center).powi(2)).sqrt();
            let alpha = (radius - dist).clamp(0.0, 1.0);
            let idx = (y * hi + x) as usize;
            hi_alpha[idx] = alpha;
            if alpha <= 0.0 {
                continue;
            }
            let lum = if sx >= 0 && sx < hi as i32 && sy >= 0 && sy < hi as i32 {
                mask[(sy as u32 * hi + sx as u32) as usize]
            } else {
                0
            };
            hi_cov[idx] = (lum as f32 / 255.0).powf(0.8);
        }
    }

    // 4x4 premultiplied-alpha box filter down to native icon size.
    let samples = (scale * scale) as f32;
    let mut out_cov = vec![0.0f32; (size * size) as usize];
    let mut out_alpha = vec![0u8; (size * size) as usize];
    let mut peak_cov = 0.0f32;
    for dy in 0..size {
        for dx in 0..size {
            let mut sum_a = 0.0f32;
            let mut sum_ca = 0.0f32;
            for sy in 0..scale {
                for sx in 0..scale {
                    let idx = (((dy * scale + sy) * hi) + (dx * scale + sx)) as usize;
                    let a = hi_alpha[idx];
                    sum_a += a;
                    sum_ca += hi_cov[idx] * a;
                }
            }
            let out_idx = (dy * size + dx) as usize;
            let a_byte = ((sum_a / samples) * 255.0).round().clamp(0.0, 255.0) as u8;
            out_alpha[out_idx] = a_byte;
            if sum_a > 0.0 {
                let cov = sum_ca / sum_a;
                out_cov[out_idx] = cov;
                if a_byte == 255 {
                    peak_cov = peak_cov.max(cov);
                }
            }
        }
    }

    // Normalize against peak interior coverage so thin strokes stay crisp pure white at 16px.
    let norm = if peak_cov > 0.0 && peak_cov < 1.0 {
        1.0 / peak_cov
    } else {
        1.0
    };
    let mut out = vec![0u8; (size * size * 4) as usize];
    for i in 0..(size * size) as usize {
        let a = out_alpha[i];
        if a == 0 {
            continue;
        }
        let cov = (out_cov[i] * norm).clamp(0.0, 1.0);
        out[i * 4] = (0xE5 as f32 * (1.0 - cov) + 255.0 * cov).round() as u8;
        out[i * 4 + 1] = (0x39 as f32 * (1.0 - cov) + 255.0 * cov).round() as u8;
        out[i * 4 + 2] = (0x35 as f32 * (1.0 - cov) + 255.0 * cov).round() as u8;
        out[i * 4 + 3] = a;
    }

    Some(out)
}

#[cfg(any(target_os = "windows", test))]
fn render_bitmap_badge(count: i64, size: u32) -> Vec<u8> {
    let center = (size as f32 - 1.0) / 2.0;
    let mut rgba = Vec::with_capacity((size * size * 4) as usize);
    for y in 0..size {
        for x in 0..size {
            let distance = ((x as f32 - center).powi(2) + (y as f32 - center).powi(2)).sqrt();
            let alpha = ((center + 0.5 - distance).clamp(0.0, 1.0) * 255.0) as u8;
            rgba.extend_from_slice(&[0xE5, 0x39, 0x35, alpha]);
        }
    }

    if count <= 9 {
        draw_glyph(&mut rgba, size, &DIGITS[count as usize], 5, 3);
    } else {
        draw_glyph(&mut rgba, size, &DIGITS[9], 2, 3);
        draw_glyph(&mut rgba, size, &[0b000, 0b010, 0b111, 0b010, 0b000], 9, 3);
    }
    rgba
}

#[cfg(any(target_os = "windows", test))]
fn draw_glyph(rgba: &mut [u8], size: u32, glyph: &[u8; 5], x: usize, y: usize) {
    let at = |cell: usize| cell * size as usize / BADGE_SIZE as usize;
    for (row, &bits) in glyph.iter().enumerate() {
        for col in 0..3 {
            if bits & (1 << (2 - col)) == 0 {
                continue;
            }
            for py in at(y + row * 2)..at(y + row * 2 + 2) {
                for px in at(x + col * 2)..at(x + col * 2 + 2) {
                    let offset = (py * size as usize + px) * 4;
                    rgba[offset..offset + 3].copy_from_slice(&[255, 255, 255]);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn number_badge(count: i64) -> Option<Vec<u8>> {
        badge_rgba_sized(BadgeStyle::Number, count, BADGE_SIZE)
    }

    #[test]
    fn zero_or_negative_count_clears_overlay() {
        for style in [BadgeStyle::Dot, BadgeStyle::Number] {
            assert!(badge_rgba_sized(style, 0, BADGE_SIZE).is_none());
            assert!(badge_rgba_sized(style, -1, BADGE_SIZE).is_none());
        }
    }

    #[test]
    fn single_digit_badges_are_distinct_with_white_ink_and_red_disc() {
        let badges: Vec<_> = (1..=9).map(|count| number_badge(count).unwrap()).collect();
        for (i, badge) in badges.iter().enumerate() {
            assert_eq!(badge.len(), (BADGE_SIZE * BADGE_SIZE * 4) as usize);
            assert!(badge.chunks_exact(4).any(|p| p == [255, 255, 255, 255]));
            assert!(badge.chunks_exact(4).any(|p| p == [0xE5, 0x39, 0x35, 255]));
            assert_eq!(badge[3], 0);
            assert!(!badges[..i].contains(badge));
        }
    }

    #[test]
    fn large_counts_share_the_overflow_badge() {
        let overflow = number_badge(10);
        assert_ne!(overflow, number_badge(9));
        assert_eq!(overflow, number_badge(i64::MAX));
    }

    #[test]
    fn dot_badges_render_crisp_red_disc_without_white_ink() {
        for size in [16u32, 24, 32] {
            let dot = badge_rgba_sized(BadgeStyle::Dot, 5, size).expect("renders dot badge");
            let num = badge_rgba_sized(BadgeStyle::Number, 5, size).expect("renders number badge");
            assert_eq!(dot.len(), (size * size * 4) as usize);
            assert_eq!(dot[3], 0);
            assert!(dot.chunks_exact(4).any(|p| p == [0xE5, 0x39, 0x35, 255]));
            assert!(!dot.chunks_exact(4).any(|p| p == [255, 255, 255, 255]));
            assert_ne!(dot, num);
        }
    }

    #[test]
    fn number_badges_scale_cleanly_across_sizes() {
        for size in [16u32, 24, 32] {
            let badge =
                badge_rgba_sized(BadgeStyle::Number, 3, size).expect("renders sized number badge");
            assert_eq!(badge.len(), (size * size * 4) as usize);
            assert_eq!(badge[3], 0);
            assert!(badge.chunks_exact(4).any(|p| p == [255, 255, 255, 255]));
            assert!(badge.chunks_exact(4).any(|p| p == [0xE5, 0x39, 0x35, 255]));
        }
    }
}
