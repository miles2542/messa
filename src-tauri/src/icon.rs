//! A picture chosen in Settings is Messa's icon. Otherwise, with the Zalo,
//! WhatsApp or Teams theme, it becomes that app's logo with Messa's own as a
//! badge (branding/icon.py --themes), unless turned off in Settings; otherwise
//! it is Messa's.
//! Only while Messa runs, on its windows, taskbar button and tray; Start and
//! app launchers keep the icon it was installed with.

use std::{
    fs,
    path::PathBuf,
    sync::{Mutex, OnceLock},
};

#[cfg(windows)]
use std::path::Path;

use tauri::{image::Image, AppHandle, Manager, Runtime, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

use crate::{
    i18n::{self, pick, Lang},
    settings::{self, Settings},
};

static DEFAULT_SPLASH_LOGO: OnceLock<String> = OnceLock::new();
static CUSTOM_SPLASH_LOGO: Mutex<Option<Option<String>>> = Mutex::new(None);

/// Larger than any icon needs to be. The picture also goes into the script of
/// every page load, for the loading screen, so it must stay small.
const MAX_CUSTOM_SIZE: usize = 1024 * 1024;
#[cfg(any(windows, test))]
const SMALL_MAX: u32 = 256;
#[cfg(windows)]
const ICO_SIZES: &[u32] = &[16, 24, 32, 48, 64, 256];
#[cfg(any(windows, test))]
const PNG_MAGIC: &[u8] = b"\x89PNG\r\n\x1a\n";

/// The icon at 256 (windows, tray) and whether the theme ships its own icon.
/// Themes the user adds, and Messenger's own look, get Messa's.
fn icon(theme: Option<&str>) -> (&'static [u8], bool) {
    match theme {
        Some("zalo") => (include_bytes!("../icons/themes/zalo-256.png"), true),
        Some("whatsapp") => (include_bytes!("../icons/themes/whatsapp-256.png"), true),
        Some("teams") => (include_bytes!("../icons/themes/teams-256.png"), true),
        _ => (include_bytes!("../icons/128x128@2x.png"), false),
    }
}

/// The chosen picture, as a copy kept beside the settings.
fn custom_path<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    Some(app.path().app_config_dir().ok()?.join("app-icon"))
}

/// Whether settings select an icon different from the bundled default.
pub fn has_override(settings: &Settings) -> bool {
    settings.custom_icon
        || (settings.theme_icon
            && matches!(
                settings.theme.as_deref(),
                Some("zalo" | "whatsapp" | "teams")
            ))
}

/// Reads the custom icon bytes from disk when enabled and readable.
fn read_custom<R: Runtime>(app: &AppHandle<R>, settings: &Settings) -> Option<Vec<u8>> {
    settings
        .custom_icon
        .then(|| fs::read(custom_path(app)?).ok())
        .flatten()
}

fn data_uri(bytes: &[u8]) -> String {
    use base64::Engine;

    let mime = if bytes.starts_with(&[0, 0, 1, 0]) {
        "image/x-icon"
    } else {
        "image/png"
    };
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    format!("data:{mime};base64,{encoded}")
}

fn invalidate_splash_cache() {
    if let Ok(mut guard) = CUSTOM_SPLASH_LOGO.lock() {
        *guard = None;
    }
}

/// Cached data URI for the loading-screen logo. Custom icons are read and
/// encoded once until changed or reset in Settings.
pub fn splash_logo_data_uri<R: Runtime>(app: &AppHandle<R>, custom_icon: bool) -> String {
    if custom_icon {
        if let Ok(guard) = CUSTOM_SPLASH_LOGO.lock() {
            if let Some(cached) = guard.as_ref() {
                if let Some(uri) = cached {
                    return uri.clone();
                }
                return DEFAULT_SPLASH_LOGO
                    .get_or_init(|| data_uri(icon(None).0))
                    .clone();
            }
        }
        let loaded = custom_path(app)
            .and_then(|path| fs::read(path).ok())
            .map(|bytes| data_uri(&bytes));
        if let Ok(mut guard) = CUSTOM_SPLASH_LOGO.lock() {
            *guard = Some(loaded.clone());
        }
        if let Some(uri) = loaded {
            return uri;
        }
    }
    DEFAULT_SPLASH_LOGO
        .get_or_init(|| data_uri(icon(None).0))
        .clone()
}

/// Stable 64-bit FNV-1a hash for naming cached taskbar `.ico` and toast icon files.
#[cfg(any(windows, test))]
fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &byte in bytes {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    hash
}

/// Downsamples/fits an RGBA image into a square `size x size` transparent
/// canvas using premultiplied-alpha filtering so edges stay clean.
#[cfg(any(windows, test))]
fn resize_rgba(rgba: &[u8], src_w: u32, src_h: u32, size: u32) -> Vec<u8> {
    let mut out = vec![0u8; (size * size * 4) as usize];
    if src_w == 0 || src_h == 0 || size == 0 || rgba.len() < (src_w as usize * src_h as usize * 4) {
        return out;
    }
    if src_w == size && src_h == size {
        out.copy_from_slice(&rgba[..(size * size * 4) as usize]);
        return out;
    }

    let scale = (f64::from(size) / f64::from(src_w)).min(f64::from(size) / f64::from(src_h));
    let dst_w = (f64::from(src_w) * scale).max(1.0);
    let dst_h = (f64::from(src_h) * scale).max(1.0);
    let off_x = (f64::from(size) - dst_w) * 0.5;
    let off_y = (f64::from(size) - dst_h) * 0.5;
    let inv_scale = 1.0 / scale;

    for dy in 0..size {
        let sy0 = (f64::from(dy) - off_y) * inv_scale;
        let sy1 = (f64::from(dy + 1) - off_y) * inv_scale;
        if sy1 <= 0.0 || sy0 >= f64::from(src_h) {
            continue;
        }
        let y_start = sy0.max(0.0);
        let y_end = sy1.min(f64::from(src_h));
        let iy0 = y_start.floor() as u32;
        let iy1 = (y_end.ceil() as u32).min(src_h);

        for dx in 0..size {
            let sx0 = (f64::from(dx) - off_x) * inv_scale;
            let sx1 = (f64::from(dx + 1) - off_x) * inv_scale;
            if sx1 <= 0.0 || sx0 >= f64::from(src_w) {
                continue;
            }
            let x_start = sx0.max(0.0);
            let x_end = sx1.min(f64::from(src_w));
            let ix0 = x_start.floor() as u32;
            let ix1 = (x_end.ceil() as u32).min(src_w);

            let (mut pr, mut pg, mut pb, mut pa, mut wsum) =
                (0.0f64, 0.0f64, 0.0f64, 0.0f64, 0.0f64);
            for sy in iy0..iy1 {
                let wy = (f64::from(sy + 1).min(y_end) - f64::from(sy).max(y_start)).max(0.0);
                if wy <= 0.0 {
                    continue;
                }
                for sx in ix0..ix1 {
                    let wx = (f64::from(sx + 1).min(x_end) - f64::from(sx).max(x_start)).max(0.0);
                    let w = wx * wy;
                    if w <= 0.0 {
                        continue;
                    }
                    let idx = ((sy * src_w + sx) * 4) as usize;
                    let a = f64::from(rgba[idx + 3]) / 255.0;
                    pr += f64::from(rgba[idx]) * a * w;
                    pg += f64::from(rgba[idx + 1]) * a * w;
                    pb += f64::from(rgba[idx + 2]) * a * w;
                    pa += a * w;
                    wsum += w;
                }
            }

            if wsum > 0.0 && pa > 0.0 {
                let out_idx = ((dy * size + dx) * 4) as usize;
                let a = (pa / wsum).clamp(0.0, 1.0);
                out[out_idx] = (pr / pa).round().clamp(0.0, 255.0) as u8;
                out[out_idx + 1] = (pg / pa).round().clamp(0.0, 255.0) as u8;
                out[out_idx + 2] = (pb / pa).round().clamp(0.0, 255.0) as u8;
                out[out_idx + 3] = (a * 255.0).round().clamp(0.0, 255.0) as u8;
            }
        }
    }
    out
}

/// Encodes an RGBA image into a multi-resolution 32-bit BGRA DIB `.ico`.
#[cfg(any(windows, test))]
fn encode_ico(image: &Image<'_>, sizes: &[u32]) -> Vec<u8> {
    let mut frames: Vec<(u32, Vec<u8>)> = Vec::with_capacity(sizes.len());
    for &size in sizes {
        if size == 0 || size > 256 {
            continue;
        }
        let rgba = resize_rgba(image.rgba(), image.width(), image.height(), size);
        let mask_row_bytes = size.div_ceil(32) * 4;
        let mask_len = (mask_row_bytes * size) as usize;
        let pixel_bytes = (size * size * 4) as usize;
        let mut frame = Vec::with_capacity(40 + pixel_bytes + mask_len);

        // BITMAPINFOHEADER (40 bytes)
        frame.extend_from_slice(&40u32.to_le_bytes());
        frame.extend_from_slice(&(size as i32).to_le_bytes());
        frame.extend_from_slice(&((size * 2) as i32).to_le_bytes());
        frame.extend_from_slice(&1u16.to_le_bytes());
        frame.extend_from_slice(&32u16.to_le_bytes());
        frame.extend_from_slice(&0u32.to_le_bytes());
        frame.extend_from_slice(&((pixel_bytes + mask_len) as u32).to_le_bytes());
        frame.extend_from_slice(&[0u8; 16]);

        // Bottom-up BGRA pixels
        for y in (0..size).rev() {
            let row = (y * size * 4) as usize;
            for x in 0..size {
                let idx = row + (x * 4) as usize;
                frame.push(rgba[idx + 2]);
                frame.push(rgba[idx + 1]);
                frame.push(rgba[idx]);
                frame.push(rgba[idx + 3]);
            }
        }

        // Bottom-up 1-bit AND mask (1 = transparent pixel)
        for y in (0..size).rev() {
            let row = (y * size * 4) as usize;
            let mut mask_row = vec![0u8; mask_row_bytes as usize];
            for x in 0..size {
                let a = rgba[row + (x * 4 + 3) as usize];
                if a == 0 {
                    mask_row[(x / 8) as usize] |= 0x80 >> (x % 8);
                }
            }
            frame.extend_from_slice(&mask_row);
        }

        frames.push((size, frame));
    }

    let count = frames.len() as u16;
    let mut ico = Vec::new();
    // ICONDIR (6 bytes)
    ico.extend_from_slice(&0u16.to_le_bytes());
    ico.extend_from_slice(&1u16.to_le_bytes());
    ico.extend_from_slice(&count.to_le_bytes());

    let mut offset: u32 = 6 + u32::from(count) * 16;
    for (size, data) in &frames {
        let dim = if *size >= 256 { 0u8 } else { *size as u8 };
        ico.push(dim);
        ico.push(dim);
        ico.push(0);
        ico.push(0);
        ico.extend_from_slice(&1u16.to_le_bytes());
        ico.extend_from_slice(&32u16.to_le_bytes());
        ico.extend_from_slice(&(data.len() as u32).to_le_bytes());
        ico.extend_from_slice(&offset.to_le_bytes());
        offset += data.len() as u32;
    }

    for (_, data) in &frames {
        ico.extend_from_slice(data);
    }
    ico
}

/// Encodes RGBA pixels as a PNG (Windows toasts read their icon from a PNG).
#[cfg(any(windows, test))]
fn encode_png(rgba: &[u8], width: u32, height: u32) -> Option<Vec<u8>> {
    let mut buf = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut buf, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().ok()?;
        writer.write_image_data(rgba).ok()?;
    }
    Some(buf)
}

/// Trims transparent padding around built-in theme icons so they fill the
/// Windows taskbar button footprint cleanly.
#[cfg(any(windows, test))]
fn trim_padding(image: &Image<'_>) -> Image<'static> {
    let w = image.width();
    let h = image.height();
    let rgba = image.rgba();
    if w == 0 || h == 0 || rgba.len() < (w as usize * h as usize * 4) {
        return Image::new_owned(rgba.to_vec(), w, h);
    }
    let (mut min_x, mut min_y, mut max_x, mut max_y) = (w, h, 0u32, 0u32);
    let mut found = false;
    for y in 0..h {
        let row = (y * w * 4) as usize;
        for x in 0..w {
            if rgba[row + (x * 4 + 3) as usize] >= 24 {
                found = true;
                min_x = min_x.min(x);
                min_y = min_y.min(y);
                max_x = max_x.max(x);
                max_y = max_y.max(y);
            }
        }
    }
    if !found {
        return Image::new_owned(rgba.to_vec(), w, h);
    }
    let bw = max_x - min_x + 1;
    let bh = max_y - min_y + 1;
    if bw as f64 / w as f64 >= 0.95 && bh as f64 / h as f64 >= 0.95 {
        return Image::new_owned(rgba.to_vec(), w, h);
    }
    let side = bw.max(bh).min(w).min(h);
    let cx = (min_x as i64 + max_x as i64 + 1) / 2;
    let cy = (min_y as i64 + max_y as i64 + 1) / 2;
    let start_x = (cx - side as i64 / 2).clamp(0, (w - side) as i64) as u32;
    let start_y = (cy - side as i64 / 2).clamp(0, (h - side) as i64) as u32;
    let mut cropped = vec![0u8; (side * side * 4) as usize];
    for y in 0..side {
        let src_off = (((start_y + y) * w + start_x) * 4) as usize;
        let dst_off = (y * side * 4) as usize;
        let len = (side * 4) as usize;
        cropped[dst_off..dst_off + len].copy_from_slice(&rgba[src_off..src_off + len]);
    }
    let target = w.min(SMALL_MAX);
    let resized = resize_rgba(&cropped, side, side, target);
    Image::new_owned(resized, target, target)
}

fn cap_small(image: Image<'static>) -> Image<'static> {
    #[cfg(windows)]
    {
        if image.width() > SMALL_MAX || image.height() > SMALL_MAX {
            let rgba = resize_rgba(image.rgba(), image.width(), image.height(), SMALL_MAX);
            return Image::new_owned(rgba, SMALL_MAX, SMALL_MAX);
        }
    }
    image
}

#[cfg(test)]
mod prep_stats {
    use std::cell::Cell;

    thread_local! {
        pub static DECODES: Cell<usize> = const { Cell::new(0) };
        pub static TRIMS: Cell<usize> = const { Cell::new(0) };
        pub static PNG_ENCODES: Cell<usize> = const { Cell::new(0) };
    }

    pub fn reset() {
        DECODES.with(|c| c.set(0));
        TRIMS.with(|c| c.set(0));
        PNG_ENCODES.with(|c| c.set(0));
    }

    pub fn snapshot() -> (usize, usize, usize) {
        (
            DECODES.with(Cell::get),
            TRIMS.with(Cell::get),
            PNG_ENCODES.with(Cell::get),
        )
    }

    pub fn decode() {
        DECODES.with(|c| c.set(c.get() + 1));
    }

    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn trim() {
        TRIMS.with(|c| c.set(c.get() + 1));
    }

    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn png_encode() {
        PNG_ENCODES.with(|c| c.set(c.get() + 1));
    }
}

struct ActiveIcon {
    #[cfg_attr(not(windows), allow(dead_code))]
    key: Option<String>,
    image: Image<'static>,
    #[cfg_attr(not(windows), allow(dead_code))]
    png: Option<Vec<u8>>,
}

/// Boot-local prepared app icon so startup decodes, trims, and encodes at most
/// once across notification registration, window icons, and the tray icon.
#[cfg(any(windows, test))]
pub enum BootIcon {
    /// Default Messa icon: reuses embedded PNG bytes without decoding unless
    /// a fallback image is needed.
    Default { apply_all: bool },
    /// Built-in theme or valid custom icon prepared once for boot.
    Override {
        key: Option<String>,
        image: Image<'static>,
        png: Option<Vec<u8>>,
    },
}

#[cfg(any(windows, test))]
impl BootIcon {
    /// Moves the notification variant key and optional PNG bytes out of this
    /// boot icon without cloning so `register_app_id` can take ownership.
    pub fn take_notification_icon(&mut self) -> (String, Option<Vec<u8>>) {
        match self {
            BootIcon::Default { .. } => ("default".to_string(), None),
            BootIcon::Override { key, png, .. } => match png.take() {
                Some(bytes) => (
                    key.clone().unwrap_or_else(|| "default".to_string()),
                    Some(bytes),
                ),
                None => ("default".to_string(), None),
            },
        }
    }
}

/// Prepares an icon variant from explicit inputs without touching global state.
/// When `include_png` is false, skips encoding a PNG copy for Windows notifications.
fn prepare_icon(
    custom_bytes: Option<Vec<u8>>,
    theme_name: Option<String>,
    #[cfg_attr(not(windows), allow(unused_variables))] include_png: bool,
) -> Option<ActiveIcon> {
    if let Some(bytes) = custom_bytes {
        #[cfg(test)]
        prep_stats::decode();
        if let Ok(image) = Image::from_bytes(&bytes) {
            #[cfg(windows)]
            let key = Some(format!("custom.{:016x}", fnv1a_64(&bytes)));
            #[cfg(not(windows))]
            let key = Some("custom".to_string());
            // Keep user-chosen custom icons untrimmed so intentional margins stay intact.
            let image = cap_small(image);
            #[cfg(windows)]
            let png = if include_png {
                if bytes.starts_with(PNG_MAGIC) {
                    Some(bytes)
                } else {
                    #[cfg(test)]
                    prep_stats::png_encode();
                    encode_png(image.rgba(), image.width(), image.height())
                }
            } else {
                None
            };
            #[cfg(not(windows))]
            let png = None;
            return Some(ActiveIcon { key, image, png });
        }
    }
    let (bytes, own) = icon(theme_name.as_deref());
    #[cfg(test)]
    prep_stats::decode();
    let image = Image::from_bytes(bytes).ok()?;
    // Trim transparent padding only for built-in theme icons; Messa's default
    // icon is already optically scaled for Windows 11.
    #[cfg(windows)]
    let image = if own {
        #[cfg(test)]
        prep_stats::trim();
        trim_padding(&image)
    } else {
        image
    };
    let image = cap_small(image);
    let key = theme_name.filter(|_| own);
    #[cfg(windows)]
    let key = key.map(|k| format!("{k}.{:08x}", fnv1a_64(image.rgba())));
    #[cfg(windows)]
    let png = if include_png && key.is_some() {
        #[cfg(test)]
        prep_stats::png_encode();
        encode_png(image.rgba(), image.width(), image.height()).or_else(|| Some(bytes.to_vec()))
    } else {
        None
    };
    #[cfg(not(windows))]
    let png = None;
    Some(ActiveIcon { key, image, png })
}

#[cfg(any(windows, test))]
fn prepare_boot_from(
    settings: &Settings,
    custom_bytes: Option<Vec<u8>>,
    include_png: bool,
) -> BootIcon {
    if !has_override(settings) {
        return BootIcon::Default { apply_all: false };
    }
    let theme_name = settings.theme.clone().filter(|_| settings.theme_icon);
    let valid_custom = custom_bytes.filter(|bytes| !bytes.is_empty());
    if valid_custom.is_none() && !icon(theme_name.as_deref()).1 {
        return BootIcon::Default { apply_all: true };
    }
    match prepare_icon(valid_custom, theme_name, include_png) {
        Some(ActiveIcon {
            key: None,
            png: None,
            ..
        }) => BootIcon::Default { apply_all: true },
        Some(ActiveIcon { key, image, png }) => BootIcon::Override { key, image, png },
        None => BootIcon::Default { apply_all: true },
    }
}

/// Resolves and prepares the active icon once for startup.
#[cfg(windows)]
pub fn prepare_boot<R: Runtime>(
    app: &AppHandle<R>,
    settings: &Settings,
    include_png: bool,
) -> BootIcon {
    let custom_bytes = read_custom(app, settings);
    prepare_boot_from(settings, custom_bytes, include_png)
}

/// Returns the active icon variant key (`None` for the default Messa icon,
/// `Some("<theme>.<hash>")` for a built-in theme icon, or `Some("custom.<hash>")`
/// for a chosen picture), window/tray image, and optional notification PNG.
fn active_icon<R: Runtime>(app: &AppHandle<R>) -> Option<ActiveIcon> {
    let settings = settings::current(app);
    let custom_bytes = read_custom(app, &settings);
    let theme_name = settings.theme.filter(|_| settings.theme_icon);
    prepare_icon(custom_bytes, theme_name, cfg!(windows))
}

/// The active icon's variant key (`default` for Messa's own) and PNG bytes for
/// Windows notifications (`None` bytes: keep the default icon).
#[cfg(windows)]
pub fn notification_icon<R: Runtime>(app: &AppHandle<R>) -> (String, Option<Vec<u8>>) {
    match active_icon(app) {
        Some(active) => match active.png {
            Some(png) => (
                active.key.unwrap_or_else(|| "default".to_string()),
                Some(png),
            ),
            None => ("default".to_string(), None),
        },
        None => ("default".to_string(), None),
    }
}

/// Asks for a .png or .ico picture, checks it and keeps a copy as the app's
/// icon. Returns false when the user cancelled.
#[tauri::command]
pub async fn choose_app_icon<R: Runtime>(app: AppHandle<R>) -> Result<bool, String> {
    let lang = i18n::current(&app);
    let picker = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        picker
            .dialog()
            .file()
            .set_title(pick(lang, "Choose an app icon", "Chọn biểu tượng ứng dụng"))
            .add_filter(pick(lang, "Picture", "Hình"), &["png", "ico"])
            .blocking_pick_file()
    })
    .await
    .map_err(|err| err.to_string())?;
    let Some(picked) = picked else {
        return Ok(false);
    };
    let path = picked.into_path().map_err(|err| err.to_string())?;
    let bytes = fs::read(&path).map_err(|err| match lang {
        Lang::En => format!("could not read {}: {err}", path.display()),
        Lang::Vi => format!("Không đọc được {}: {err}", path.display()),
    })?;
    if bytes.len() > MAX_CUSTOM_SIZE {
        return Err(pick(
            lang,
            "An icon can be at most 1 MB.",
            "Ảnh làm biểu tượng chỉ được nặng tối đa 1 MB.",
        )
        .into());
    }
    Image::from_bytes(&bytes).map_err(|_| {
        pick(
            lang,
            "This file isn't a .png or .ico picture Messa can use.",
            "Messa không dùng được file này làm biểu tượng (.png hoặc .ico).",
        )
    })?;
    let target = custom_path(&app).ok_or(pick(
        lang,
        "no config directory",
        "Không tìm thấy thư mục cài đặt",
    ))?;
    target
        .parent()
        .map_or(Ok(()), fs::create_dir_all)
        .and_then(|()| fs::write(&target, bytes))
        .map_err(|err| match lang {
            Lang::En => format!("could not save the icon to {}: {err}", target.display()),
            Lang::Vi => format!("Không lưu được biểu tượng vào {}: {err}", target.display()),
        })?;
    invalidate_splash_cache();
    settings::set_custom_icon(&app, true)?;
    apply(&app);
    Ok(true)
}

/// Goes back to Messa's icon, or the theme's.
#[tauri::command]
pub fn reset_app_icon<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    settings::set_custom_icon(&app, false)?;
    if let Some(path) = custom_path(&app) {
        let _ = fs::remove_file(path);
    }
    invalidate_splash_cache();
    apply(&app);
    Ok(())
}

/// Ensures `%LOCALAPPDATA%\...\icons\taskbar-{key}.ico` exists, returns its path
/// and bytes (reading from disk on cache hit to avoid re-encoding), and cleans
/// up stale taskbar `.ico` files.
#[cfg(windows)]
fn ensure_taskbar_ico<R: Runtime>(
    app: &AppHandle<R>,
    key: &str,
    image: &Image<'_>,
) -> Option<(PathBuf, Vec<u8>)> {
    let dir = app.path().app_cache_dir().ok()?.join("icons");
    fs::create_dir_all(&dir).ok()?;
    let target_name = format!("taskbar-{key}.ico");
    let target = dir.join(&target_name);
    let bytes = match fs::read(&target) {
        Ok(existing) if !existing.is_empty() => existing,
        _ => {
            let encoded = encode_ico(image, ICO_SIZES);
            fs::write(&target, &encoded).ok()?;
            encoded
        }
    };
    if let Ok(entries) = fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if name.starts_with("taskbar-") && name.ends_with(".ico") && name != target_name {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
    Some((target, bytes))
}

/// Tracks the last taskbar icon variant applied to each window label so we
/// only force Explorer to rebuild the taskbar button when it actually changes.
#[cfg(windows)]
fn applied_variants() -> &'static Mutex<std::collections::HashMap<String, Option<String>>> {
    static MAP: OnceLock<Mutex<std::collections::HashMap<String, Option<String>>>> =
        OnceLock::new();
    MAP.get_or_init(|| Mutex::new(std::collections::HashMap::new()))
}

/// Prevents synthetic tests and background probes from mutating the user's
/// Windows taskbar, Start Menu, or production AppUserModelID.
#[cfg(windows)]
fn should_skip_windows_taskbar() -> bool {
    #[cfg(debug_assertions)]
    {
        crate::test_env::is_active()
            || crate::probe::is_probe_mode()
            || crate::probe::probe_profile().is_some()
            || crate::probe::is_background_window()
    }
    #[cfg(not(debug_assertions))]
    {
        false
    }
}

#[cfg(windows)]
fn apply_windows_taskbar<R: Runtime>(window: &WebviewWindow<R>, variant: Option<(&str, &Path)>) {
    if should_skip_windows_taskbar() {
        return;
    }

    use windows::{
        core::PWSTR,
        Win32::{
            Foundation::HWND,
            Storage::EnhancedStorage::{
                PKEY_AppUserModel_ID, PKEY_AppUserModel_RelaunchCommand,
                PKEY_AppUserModel_RelaunchDisplayNameResource,
                PKEY_AppUserModel_RelaunchIconResource,
            },
            System::{
                Com::{CoCreateInstance, StructuredStorage::PROPVARIANT, CLSCTX_INPROC_SERVER},
                Variant::VT_LPWSTR,
            },
            UI::Shell::{
                ITaskbarList,
                PropertiesSystem::{IPropertyStore, SHGetPropertyStoreForWindow},
                TaskbarList,
            },
        },
    };

    let Ok(raw_hwnd) = window.hwnd() else {
        return;
    };
    let hwnd = HWND(raw_hwnd.0);
    let app = window.app_handle();
    let identifier = app.config().identifier.clone();
    let app_name = settings::current(app).app_name().to_owned();
    let variant_key = variant.map(|(k, _)| k.to_string());
    let app_id = match &variant_key {
        Some(key) => format!("{identifier}.{key}"),
        None => identifier,
    };
    let relaunch_cmd = std::env::current_exe()
        .ok()
        .map(|path| format!("\"{}\"", path.display()));
    let icon_resource = variant.map(|(_, path)| format!("{},0", path.display()));

    let changed = {
        let mut map = applied_variants().lock().unwrap_or_else(|e| e.into_inner());
        let label = window.label().to_string();
        match map.get(&label) {
            Some(prev) if prev == &variant_key => false,
            None if variant_key.is_none() => {
                map.insert(label, None);
                false
            }
            _ => {
                map.insert(label, variant_key.clone());
                true
            }
        }
    };

    let set_str = |store: &IPropertyStore,
                   key: *const windows::Win32::Foundation::PROPERTYKEY,
                   text: Option<&str>| {
        if let Some(text) = text {
            let wide: Vec<u16> = text.encode_utf16().chain(Some(0)).collect();
            let byte_len = wide.len() * std::mem::size_of::<u16>();
            // SAFETY: allocate with CoTaskMemAlloc so Windows Shell can safely copy/free it.
            unsafe {
                let buf = windows::Win32::System::Com::CoTaskMemAlloc(byte_len).cast::<u16>();
                if buf.is_null() {
                    return;
                }
                std::ptr::copy_nonoverlapping(wide.as_ptr(), buf, wide.len());
                let mut pv = PROPVARIANT::default();
                (*pv.Anonymous.Anonymous).vt = VT_LPWSTR;
                (*pv.Anonymous.Anonymous).Anonymous.pwszVal = PWSTR(buf);
                let _ = store.SetValue(key, &pv);
                let _ = windows::Win32::System::Com::StructuredStorage::PropVariantClear(&mut pv);
            }
        } else {
            let pv = PROPVARIANT::default();
            unsafe {
                let _ = store.SetValue(key, &pv);
            }
        }
    };

    // SAFETY: valid HWND for a live top-level Tauri window.
    unsafe {
        if let Ok(store) = SHGetPropertyStoreForWindow::<IPropertyStore>(hwnd) {
            set_str(&store, &PKEY_AppUserModel_ID, Some(&app_id));
            set_str(
                &store,
                &PKEY_AppUserModel_RelaunchCommand,
                relaunch_cmd.as_deref(),
            );
            set_str(
                &store,
                &PKEY_AppUserModel_RelaunchDisplayNameResource,
                Some(&app_name),
            );
            set_str(
                &store,
                &PKEY_AppUserModel_RelaunchIconResource,
                icon_resource.as_deref(),
            );
            let _ = store.Commit();
        }
    }

    if changed && window.is_visible().unwrap_or(false) {
        let win = window.clone();
        let focused = window.is_focused().unwrap_or(false);
        let hwnd_raw = raw_hwnd.0 as isize;
        let _ = app.run_on_main_thread(move || {
            let hwnd = HWND(hwnd_raw as *mut core::ffi::c_void);
            // SAFETY: COM call on UI thread; refreshes Windows 11 Explorer's
            // taskbar button so it drops the cached Start Menu shortcut icon.
            unsafe {
                if let Ok(taskbar) =
                    CoCreateInstance::<_, ITaskbarList>(&TaskbarList, None, CLSCTX_INPROC_SERVER)
                {
                    if taskbar.HrInit().is_ok() {
                        let _ = taskbar.DeleteTab(hwnd);
                        let _ = taskbar.AddTab(hwnd);
                        if focused {
                            let _ = taskbar.ActivateTab(hwnd);
                        }
                    }
                }
            }
            if win.label() == crate::MAIN_WINDOW {
                crate::badge::reapply(&win);
            }
        });
    }
}

/// Refreshes the Windows taskbar relaunch display name when the App name changes
/// in Settings without rebuilding the taskbar button.
#[cfg(windows)]
pub fn refresh_taskbar_app_name<R: Runtime>(app: &AppHandle<R>) {
    if should_skip_windows_taskbar() {
        return;
    }
    let Some(active) = active_icon(app) else {
        return;
    };
    let ico = active
        .key
        .as_deref()
        .and_then(|key| ensure_taskbar_ico(app, key, &active.image));
    let variant = match (active.key.as_deref(), ico.as_ref()) {
        (Some(k), Some((p, _))) => Some((k, p.as_path())),
        _ => None,
    };
    for window in tauri::Manager::webview_windows(app).values() {
        apply_windows_taskbar(window, variant);
    }
}

#[cfg(windows)]
fn apply_prepared_override<R: Runtime>(
    app: &AppHandle<R>,
    key: Option<&str>,
    image: Image<'static>,
) {
    let ico = key.and_then(|k| ensure_taskbar_ico(app, k, &image));
    let fallback_ico = if key.is_some() && ico.is_none() {
        Some(encode_ico(&image, ICO_SIZES))
    } else {
        None
    };
    let hwnd_bytes: &[u8] = ico
        .as_ref()
        .map(|(_, bytes)| bytes.as_slice())
        .or(fallback_ico.as_deref())
        .unwrap_or_else(|| icon(None).0);
    let variant = match (key, ico.as_ref()) {
        (Some(k), Some((p, _))) => Some((k, p.as_path())),
        _ => None,
    };

    for window in tauri::Manager::webview_windows(app).values() {
        apply_icon_to_window(window, &image, hwnd_bytes);
        apply_windows_taskbar(window, variant);
    }
    if let Some(tray) = app.tray_by_id("main") {
        let _ = tray.set_icon(Some(image));
    }
}

/// Applies the boot-prepared icon to windows and tray without re-decoding or
/// triggering a duplicate notification registration sync.
#[cfg(windows)]
pub fn apply_boot<R: Runtime>(app: &AppHandle<R>, boot_icon: BootIcon) {
    match boot_icon {
        BootIcon::Default { apply_all } => {
            let default_bytes = icon(None).0;
            let mut fallback_image: Option<Image<'static>> = None;
            let mut fallback = || {
                fallback_image
                    .get_or_insert_with(|| {
                        Image::from_bytes(default_bytes).expect("bundled default icon is valid")
                    })
                    .clone()
            };
            if apply_all {
                for window in tauri::Manager::webview_windows(app).values() {
                    apply_default_icon_to_window(window, default_bytes, &mut fallback);
                    apply_windows_taskbar(window, None);
                }
                if let Some(tray) = app.tray_by_id("main") {
                    let _ = tray.set_icon(Some(fallback()));
                }
            } else if let Some(window) = app.get_webview_window(crate::MAIN_WINDOW) {
                apply_default_icon_to_window(&window, default_bytes, &mut fallback);
                apply_windows_taskbar(&window, None);
            }
        }
        BootIcon::Override { key, image, .. } => {
            apply_prepared_override(app, key.as_deref(), image);
        }
    }
}

/// Shows the chosen theme's icon everywhere Messa has one.
pub fn apply<R: Runtime>(app: &AppHandle<R>) {
    if let Some(active) = active_icon(app) {
        #[cfg(windows)]
        apply_prepared_override(app, active.key.as_deref(), active.image);
        #[cfg(not(windows))]
        {
            for window in tauri::Manager::webview_windows(app).values() {
                let _ = window.set_icon(active.image.clone());
            }
            if let Some(tray) = app.tray_by_id("main") {
                let _ = tray.set_icon(Some(active.image));
            }
        }
    }
    #[cfg(windows)]
    crate::notify::refresh_icon(app);
}

/// For a window opened after the theme was applied (Settings, calls), and for
/// the main window on Windows so its taskbar icon gets a DPI-scaled `ICON_BIG`.
pub fn apply_to<R: Runtime>(window: &WebviewWindow<R>) {
    let app = tauri::Manager::app_handle(window);
    let Some(active) = active_icon(app) else {
        return;
    };
    #[cfg(windows)]
    {
        let ico = active
            .key
            .as_deref()
            .and_then(|key| ensure_taskbar_ico(app, key, &active.image));
        let fallback_ico = if active.key.is_some() && ico.is_none() {
            Some(encode_ico(&active.image, ICO_SIZES))
        } else {
            None
        };
        let hwnd_bytes: &[u8] = ico
            .as_ref()
            .map(|(_, bytes)| bytes.as_slice())
            .or(fallback_ico.as_deref())
            .unwrap_or_else(|| icon(None).0);
        apply_icon_to_window(window, &active.image, hwnd_bytes);
        apply_windows_taskbar(
            window,
            match (active.key.as_deref(), ico.as_ref()) {
                (Some(k), Some((p, _))) => Some((k, p.as_path())),
                _ => None,
            },
        );
    }
    #[cfg(not(windows))]
    let _ = window.set_icon(active.image);
}

#[cfg(windows)]
pub fn refresh_window_icons<R: Runtime>(window: &tauri::Window<R>) {
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let app = window.app_handle();
    let Some(active) = active_icon(app) else {
        return;
    };
    let ico = active
        .key
        .as_deref()
        .and_then(|key| ensure_taskbar_ico(app, key, &active.image));
    let fallback_ico = if active.key.is_some() && ico.is_none() {
        Some(encode_ico(&active.image, ICO_SIZES))
    } else {
        None
    };
    let hwnd_bytes: &[u8] = ico
        .as_ref()
        .map(|(_, bytes)| bytes.as_slice())
        .or(fallback_ico.as_deref())
        .unwrap_or_else(|| icon(None).0);
    let _ = apply_win32_hwnd_icons(hwnd.0, hwnd_bytes);
}

#[cfg(windows)]
pub fn release_window_icons<R: Runtime>(window: &tauri::Window<R>) {
    if let Ok(hwnd) = window.hwnd() {
        win32::release_hwnd(hwnd.0);
    }
    if let Ok(mut map) = applied_variants().lock() {
        map.remove(window.label());
    }
}

#[cfg(windows)]
fn apply_icon_to_window<R: Runtime>(
    window: &WebviewWindow<R>,
    image: &Image<'static>,
    hwnd_bytes: &[u8],
) {
    if let Ok(hwnd) = window.hwnd() {
        if apply_win32_hwnd_icons(hwnd.0, hwnd_bytes) {
            return;
        }
    }
    let _ = window.set_icon(image.clone());
}

#[cfg(windows)]
fn apply_default_icon_to_window<R: Runtime>(
    window: &WebviewWindow<R>,
    hwnd_bytes: &[u8],
    fallback_image: &mut impl FnMut() -> Image<'static>,
) {
    if let Ok(hwnd) = window.hwnd() {
        if apply_win32_hwnd_icons(hwnd.0, hwnd_bytes) {
            return;
        }
    }
    let _ = window.set_icon(fallback_image());
}

#[cfg(windows)]
fn apply_win32_hwnd_icons(hwnd: *mut core::ffi::c_void, bytes: &[u8]) -> bool {
    win32::apply_hwnd(hwnd, bytes)
}

/// Picks the best ICO directory entry for a target `(width, height)` box:
/// smallest entry >= target (highest bpp on ties), else largest entry.
#[cfg(any(windows, test))]
fn select_ico_entry(bytes: &[u8], target_w: i32, target_h: i32) -> Option<&[u8]> {
    if bytes.len() < 6 || bytes[0..4] != [0, 0, 1, 0] {
        return None;
    }
    let count = u16::from_le_bytes([bytes[4], bytes[5]]) as usize;
    let dir_end = 6usize.checked_add(count.checked_mul(16)?)?;
    if dir_end > bytes.len() {
        return None;
    }

    let mut best_ge: Option<(i32, u16, &[u8])> = None;
    let mut best_any: Option<(i32, u16, &[u8])> = None;

    for i in 0..count {
        let entry = &bytes[6 + i * 16..6 + (i + 1) * 16];
        let w = if entry[0] == 0 { 256 } else { entry[0] as i32 };
        let h = if entry[1] == 0 { 256 } else { entry[1] as i32 };
        let bpp = u16::from_le_bytes([entry[6], entry[7]]);
        let size = u32::from_le_bytes([entry[8], entry[9], entry[10], entry[11]]) as usize;
        let offset = u32::from_le_bytes([entry[12], entry[13], entry[14], entry[15]]) as usize;
        let Some(end) = offset.checked_add(size) else {
            continue;
        };
        if size == 0 || end > bytes.len() {
            continue;
        }
        let payload = &bytes[offset..end];
        let dim = w.min(h);

        if w >= target_w && h >= target_h {
            let better = match best_ge {
                None => true,
                Some((bw, bbpp, _)) => dim < bw || (dim == bw && bpp > bbpp),
            };
            if better {
                best_ge = Some((dim, bpp, payload));
            }
        }
        let better_any = match best_any {
            None => true,
            Some((bw, bbpp, _)) => dim > bw || (dim == bw && bpp > bbpp),
        };
        if better_any {
            best_any = Some((dim, bpp, payload));
        }
    }

    best_ge.or(best_any).map(|(_, _, payload)| payload)
}

#[cfg(windows)]
mod win32 {
    use std::{
        collections::HashMap,
        ffi::c_void,
        sync::{Mutex, OnceLock},
    };

    use windows_sys::Win32::UI::{
        HiDpi::{GetDpiForWindow, GetSystemMetricsForDpi},
        WindowsAndMessaging::{
            CreateIconFromResourceEx, DestroyIcon, GetSystemMetrics, SendMessageW, HICON, ICON_BIG,
            ICON_SMALL, LR_DEFAULTCOLOR, SM_CXICON, SM_CXSMICON, SM_CYICON, SM_CYSMICON,
            WM_SETICON,
        },
    };

    use super::{select_ico_entry, PNG_MAGIC};

    static OWNED_ICONS: OnceLock<Mutex<HashMap<isize, (isize, isize)>>> = OnceLock::new();

    fn owned_icons() -> &'static Mutex<HashMap<isize, (isize, isize)>> {
        OWNED_ICONS.get_or_init(|| Mutex::new(HashMap::new()))
    }

    fn icon_metrics(hwnd: *mut c_void) -> ((i32, i32), (i32, i32)) {
        // SAFETY: Win32 metric queries accept any HWND and return 0 on failure.
        unsafe {
            let dpi = GetDpiForWindow(hwnd);
            if dpi > 0 {
                (
                    (
                        GetSystemMetricsForDpi(SM_CXICON, dpi),
                        GetSystemMetricsForDpi(SM_CYICON, dpi),
                    ),
                    (
                        GetSystemMetricsForDpi(SM_CXSMICON, dpi),
                        GetSystemMetricsForDpi(SM_CYSMICON, dpi),
                    ),
                )
            } else {
                (
                    (GetSystemMetrics(SM_CXICON), GetSystemMetrics(SM_CYICON)),
                    (GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON)),
                )
            }
        }
    }

    pub(super) fn create_hicon(bytes: &[u8], width: i32, height: i32) -> Option<HICON> {
        let payload = if bytes.starts_with(PNG_MAGIC) {
            bytes
        } else {
            select_ico_entry(bytes, width, height)?
        };
        let len = u32::try_from(payload.len()).ok()?;
        // SAFETY: `payload` is a valid byte slice of length `len`; `CreateIconFromResourceEx`
        // decodes PNG or DIB icon resources and returns a newly allocated HICON or null.
        let hicon = unsafe {
            CreateIconFromResourceEx(
                payload.as_ptr(),
                len,
                1,
                0x0003_0000,
                width,
                height,
                LR_DEFAULTCOLOR,
            )
        };
        (!hicon.is_null()).then_some(hicon)
    }

    pub(super) fn apply_hwnd(hwnd: *mut c_void, bytes: &[u8]) -> bool {
        let ((big_w, big_h), (small_w, small_h)) = icon_metrics(hwnd);
        let Some(big) = create_hicon(bytes, big_w, big_h) else {
            return false;
        };
        let Some(small) = create_hicon(bytes, small_w, small_h) else {
            // SAFETY: `big` was just created by `CreateIconFromResourceEx`.
            unsafe {
                DestroyIcon(big);
            }
            return false;
        };

        // SAFETY: `hwnd` is a live top-level window handle and both HICONs are valid.
        unsafe {
            SendMessageW(hwnd, WM_SETICON, ICON_BIG as usize, big as isize);
            SendMessageW(hwnd, WM_SETICON, ICON_SMALL as usize, small as isize);
        }

        let prev = owned_icons()
            .lock()
            .ok()
            .and_then(|mut map| map.insert(hwnd as isize, (big as isize, small as isize)));
        if let Some((old_big, old_small)) = prev {
            // SAFETY: `old_big` and `old_small` were created by `create_hicon` and
            // have already been replaced on `hwnd`.
            unsafe {
                DestroyIcon(old_big as HICON);
                DestroyIcon(old_small as HICON);
            }
        }
        true
    }

    pub(super) fn release_hwnd(hwnd: *mut c_void) {
        let prev = owned_icons()
            .lock()
            .ok()
            .and_then(|mut map| map.remove(&(hwnd as isize)));
        if let Some((old_big, old_small)) = prev {
            // SAFETY: Window is destroyed; these HICONs were created by `create_hicon`.
            unsafe {
                DestroyIcon(old_big as HICON);
                DestroyIcon(old_small as HICON);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::themes::BUILT_IN;

    fn fake_ico(entries: &[(u8, u8, u16, &[u8])]) -> Vec<u8> {
        let mut out = vec![0, 0, 1, 0];
        out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        let mut offset = 6 + entries.len() * 16;
        for &(w, h, bpp, payload) in entries {
            out.push(w);
            out.push(h);
            out.push(0);
            out.push(0);
            out.extend_from_slice(&1u16.to_le_bytes());
            out.extend_from_slice(&bpp.to_le_bytes());
            out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
            out.extend_from_slice(&(offset as u32).to_le_bytes());
            offset += payload.len();
        }
        for &(_, _, _, payload) in entries {
            out.extend_from_slice(payload);
        }
        out
    }

    #[test]
    fn built_in_themes_have_their_own_icon() {
        for (id, _) in BUILT_IN {
            assert!(icon(Some(id)).1, "{id} should have its own bundled icon");
        }
        assert!(!icon(Some("added-by-the-user")).1);
        assert!(!icon(None).1);
    }

    #[test]
    fn fnv1a_differs_for_different_inputs() {
        assert_ne!(fnv1a_64(b"whatsapp"), fnv1a_64(b"zalo"));
        assert_eq!(fnv1a_64(b"same"), fnv1a_64(b"same"));
    }

    #[test]
    fn resize_rgba_centers_non_square_image_with_transparency() {
        let src = [255, 0, 0, 255].repeat(8);
        let out = resize_rgba(&src, 4, 2, 4);
        assert_eq!(out.len(), 4 * 4 * 4);
        assert_eq!(out[3], 0);
        let mid = 5 * 4;
        assert_eq!(&out[mid..mid + 4], &[255, 0, 0, 255]);
        let bot = (3 * 4 + 3) * 4;
        assert_eq!(out[bot + 3], 0);
    }

    #[test]
    fn encode_ico_builds_valid_multi_size_directory() {
        let rgba = [0x1d, 0xaa, 0x61, 0xff].repeat(4 * 4);
        let image = Image::new_owned(rgba, 4, 4);
        let sizes = [16, 32, 256];
        let ico = encode_ico(&image, &sizes);

        assert_eq!(u16::from_le_bytes([ico[0], ico[1]]), 0);
        assert_eq!(u16::from_le_bytes([ico[2], ico[3]]), 1);
        assert_eq!(u16::from_le_bytes([ico[4], ico[5]]), sizes.len() as u16);

        let mut expected_offset = 6 + sizes.len() * 16;
        for (i, &s) in sizes.iter().enumerate() {
            let e = 6 + i * 16;
            let dim = if s == 256 { 0 } else { s as u8 };
            assert_eq!(ico[e], dim);
            assert_eq!(ico[e + 1], dim);
            assert_eq!(u16::from_le_bytes([ico[e + 6], ico[e + 7]]), 32);
            let len = u32::from_le_bytes(ico[e + 8..e + 12].try_into().unwrap()) as usize;
            let off = u32::from_le_bytes(ico[e + 12..e + 16].try_into().unwrap()) as usize;
            assert_eq!(off, expected_offset);
            let mask_len = (s.div_ceil(32) * 4 * s) as usize;
            assert_eq!(len, 40 + (s * s * 4) as usize + mask_len);
            assert_eq!(
                u32::from_le_bytes(ico[off..off + 4].try_into().unwrap()),
                40
            );
            assert_eq!(
                i32::from_le_bytes(ico[off + 4..off + 8].try_into().unwrap()),
                s as i32
            );
            assert_eq!(
                i32::from_le_bytes(ico[off + 8..off + 12].try_into().unwrap()),
                (s * 2) as i32
            );
            assert_eq!(&ico[off + 40..off + 44], &[0x61, 0xaa, 0x1d, 0xff]);
            expected_offset += len;
        }
        assert_eq!(ico.len(), expected_offset);
    }

    #[test]
    fn encode_png_round_trips() {
        let rgba = [0x1d, 0xaa, 0x61, 0xff].repeat(4 * 4);
        let png = encode_png(&rgba, 4, 4).expect("encodes");
        assert!(png.starts_with(PNG_MAGIC));
        let image = Image::from_bytes(&png).expect("decodes");
        assert_eq!((image.width(), image.height()), (4, 4));
        assert_eq!(&image.rgba()[..4], &[0x1d, 0xaa, 0x61, 0xff]);
    }

    #[test]
    fn trim_padding_expands_padded_icon() {
        let (w, h) = (100u32, 100u32);
        let mut rgba = vec![0u8; (w * h * 4) as usize];
        for y in 10..90 {
            for x in 10..90 {
                let idx = ((y * w + x) * 4) as usize;
                rgba[idx..idx + 4].copy_from_slice(&[0x1d, 0xaa, 0x61, 0xff]);
            }
        }
        let image = Image::new_owned(rgba, w, h);
        let trimmed = trim_padding(&image);
        assert_eq!((trimmed.width(), trimmed.height()), (100, 100));
        assert_eq!(trimmed.rgba()[3], 255);
        assert_eq!(&trimmed.rgba()[..4], &[0x1d, 0xaa, 0x61, 0xff]);
    }

    #[test]
    fn select_ico_entry_prefers_smallest_entry_meeting_target() {
        let ico = fake_ico(&[
            (16, 16, 32, b"p16"),
            (32, 32, 32, b"p32"),
            (48, 48, 32, b"p48"),
            (0, 0, 32, b"p256"),
        ]);
        assert_eq!(select_ico_entry(&ico, 48, 48), Some(b"p48".as_slice()));
        assert_eq!(select_ico_entry(&ico, 40, 40), Some(b"p48".as_slice()));
        assert_eq!(select_ico_entry(&ico, 24, 24), Some(b"p32".as_slice()));
        assert_eq!(select_ico_entry(&ico, 64, 64), Some(b"p256".as_slice()));
    }

    #[test]
    fn select_ico_entry_falls_back_to_largest_when_all_smaller() {
        let ico = fake_ico(&[(16, 16, 32, b"p16"), (32, 32, 32, b"p32")]);
        assert_eq!(select_ico_entry(&ico, 48, 48), Some(b"p32".as_slice()));
    }

    #[cfg(windows)]
    #[test]
    fn win32_creates_hicons_for_default_and_theme_pngs_and_ico() {
        use windows_sys::Win32::UI::WindowsAndMessaging::DestroyIcon;

        for theme in [None, Some("zalo"), Some("whatsapp"), Some("teams")] {
            for (w, h) in [(48, 48), (24, 24)] {
                let hicon = win32::create_hicon(icon(theme).0, w, h)
                    .expect("expected valid HICON from bundled PNG");
                unsafe {
                    DestroyIcon(hicon);
                }
            }
        }

        let ico = include_bytes!("../icons/icon.ico");
        for (w, h) in [(48, 48), (24, 24)] {
            let hicon =
                win32::create_hicon(ico, w, h).expect("expected valid HICON from bundled ICO");
            unsafe {
                DestroyIcon(hicon);
            }
        }

        // Verify Win32 decodes our dynamically encoded multi-size BGRA .ico too.
        let wa = Image::from_bytes(icon(Some("whatsapp")).0).expect("valid whatsapp png");
        let encoded = encode_ico(&trim_padding(&wa), ICO_SIZES);
        for (w, h) in [(48, 48), (24, 24)] {
            let hicon = win32::create_hicon(&encoded, w, h)
                .expect("expected valid HICON from dynamically encoded ICO");
            unsafe {
                DestroyIcon(hicon);
            }
        }
    }

    #[test]
    fn boot_icon_default_skips_decode_trim_and_png_encode() {
        let settings = Settings::default();
        prep_stats::reset();
        let mut boot = prepare_boot_from(&settings, None, true);
        assert_eq!(prep_stats::snapshot(), (0, 0, 0));
        assert!(matches!(boot, BootIcon::Default { apply_all: false }));
        assert_eq!(boot.take_notification_icon(), ("default".to_string(), None));
    }

    #[test]
    fn boot_icon_theme_disabled_uses_default_without_decode() {
        let settings = Settings {
            theme: Some("teams".to_string()),
            theme_icon: false,
            ..Settings::default()
        };
        prep_stats::reset();
        let mut boot = prepare_boot_from(&settings, None, true);
        assert_eq!(prep_stats::snapshot(), (0, 0, 0));
        assert!(matches!(boot, BootIcon::Default { apply_all: false }));
        assert_eq!(boot.take_notification_icon(), ("default".to_string(), None));
    }

    #[test]
    fn boot_icon_built_in_themes_prepare_once_and_transfer_png() {
        for (id, _) in BUILT_IN {
            let settings = Settings {
                theme: Some((*id).to_string()),
                theme_icon: true,
                ..Settings::default()
            };
            prep_stats::reset();
            let mut boot = prepare_boot_from(&settings, None, true);
            let (decodes, trims, png_encodes) = prep_stats::snapshot();
            assert_eq!(decodes, 1, "{id} should decode once");
            #[cfg(windows)]
            {
                assert_eq!(trims, 1, "{id} should trim once");
                assert_eq!(png_encodes, 1, "{id} should encode PNG once");
            }
            #[cfg(not(windows))]
            assert_eq!((trims, png_encodes), (0, 0));

            let expected =
                prepare_icon(None, Some((*id).to_string()), cfg!(windows)).expect("expected icon");
            let (notif_key, notif_png) = boot.take_notification_icon();
            #[cfg(windows)]
            {
                assert!(notif_key.starts_with(&format!("{id}.")));
                let notif_png = notif_png.expect("theme notification PNG");
                assert!(notif_png.starts_with(PNG_MAGIC));
                assert_eq!(Some(notif_png), expected.png);
                assert_eq!(Some(notif_key), expected.key);
            }
            #[cfg(not(windows))]
            assert_eq!((notif_key, notif_png), ("default".to_string(), None));

            // Taking again yields default/None while image and key remain for apply_boot.
            assert_eq!(boot.take_notification_icon(), ("default".to_string(), None));
            match boot {
                BootIcon::Override { key, image, png } => {
                    assert!(png.is_none());
                    assert_eq!(key, expected.key);
                    assert_eq!(image.rgba(), expected.image.rgba());
                }
                BootIcon::Default { .. } => panic!("{id} should produce Override"),
            }
        }
    }

    #[test]
    fn boot_icon_theme_without_png_skips_png_encode() {
        let settings = Settings {
            theme: Some("whatsapp".to_string()),
            theme_icon: true,
            ..Settings::default()
        };
        prep_stats::reset();
        let mut boot = prepare_boot_from(&settings, None, false);
        let (decodes, trims, png_encodes) = prep_stats::snapshot();
        assert_eq!(decodes, 1);
        assert_eq!(png_encodes, 0);
        #[cfg(windows)]
        assert_eq!(trims, 1);
        #[cfg(not(windows))]
        assert_eq!(trims, 0);
        assert_eq!(boot.take_notification_icon(), ("default".to_string(), None));
        assert!(matches!(boot, BootIcon::Override { .. }));
    }

    #[test]
    fn boot_icon_custom_png_preserves_bytes_and_skips_trim_and_encode() {
        let custom_png = include_bytes!("../icons/128x128@2x.png").to_vec();
        let settings = Settings {
            custom_icon: true,
            ..Settings::default()
        };
        prep_stats::reset();
        let mut boot = prepare_boot_from(&settings, Some(custom_png.clone()), true);
        assert_eq!(prep_stats::snapshot(), (1, 0, 0));

        let (notif_key, notif_png) = boot.take_notification_icon();
        #[cfg(windows)]
        {
            assert!(notif_key.starts_with("custom."));
            assert_eq!(notif_png, Some(custom_png));
        }
        #[cfg(not(windows))]
        assert_eq!((notif_key, notif_png), ("default".to_string(), None));
        assert!(matches!(boot, BootIcon::Override { .. }));
    }

    #[test]
    fn boot_icon_custom_ico_encodes_png_once_without_trim() {
        let custom_ico = include_bytes!("../icons/icon.ico").to_vec();
        let settings = Settings {
            custom_icon: true,
            ..Settings::default()
        };
        prep_stats::reset();
        let mut boot = prepare_boot_from(&settings, Some(custom_ico), true);
        let (decodes, trims, png_encodes) = prep_stats::snapshot();
        assert_eq!(decodes, 1);
        assert_eq!(trims, 0);
        let (notif_key, notif_png) = boot.take_notification_icon();
        #[cfg(windows)]
        {
            assert_eq!(png_encodes, 1);
            assert!(notif_key.starts_with("custom."));
            let png = notif_png.expect("custom ICO notification PNG");
            assert!(png.starts_with(PNG_MAGIC));
            let decoded = Image::from_bytes(&png).expect("valid encoded PNG");
            match boot {
                BootIcon::Override { image, .. } => {
                    assert_eq!(
                        (decoded.width(), decoded.height()),
                        (image.width(), image.height())
                    );
                    assert_eq!(decoded.rgba(), image.rgba());
                }
                BootIcon::Default { .. } => panic!("expected Override"),
            }
        }
        #[cfg(not(windows))]
        {
            assert_eq!(png_encodes, 0);
            assert_eq!((notif_key, notif_png), ("default".to_string(), None));
            assert!(matches!(boot, BootIcon::Override { .. }));
        }
    }

    #[test]
    fn boot_icon_invalid_custom_falls_back_to_theme_or_default() {
        let theme_settings = Settings {
            custom_icon: true,
            theme: Some("teams".to_string()),
            theme_icon: true,
            ..Settings::default()
        };
        prep_stats::reset();
        let mut boot = prepare_boot_from(&theme_settings, Some(b"not-an-image".to_vec()), true);
        let (notif_key, notif_png) = boot.take_notification_icon();
        #[cfg(windows)]
        {
            assert!(notif_key.starts_with("teams."));
            assert!(notif_png.is_some());
        }
        #[cfg(not(windows))]
        assert_eq!((notif_key, notif_png), ("default".to_string(), None));
        assert!(matches!(boot, BootIcon::Override { .. }));

        let default_settings = Settings {
            custom_icon: true,
            theme: None,
            theme_icon: true,
            ..Settings::default()
        };
        prep_stats::reset();
        let mut missing = prepare_boot_from(&default_settings, None, true);
        assert_eq!(prep_stats::snapshot(), (0, 0, 0));
        assert!(matches!(missing, BootIcon::Default { apply_all: true }));
        assert_eq!(
            missing.take_notification_icon(),
            ("default".to_string(), None)
        );
    }
}
