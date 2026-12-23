//! A picture chosen in Settings is Messa's icon. Otherwise, with the Zalo,
//! WhatsApp or Teams theme, it becomes that app's logo with Messa's own as a
//! badge (branding/icon.py --themes), unless turned off in Settings; otherwise
//! it is Messa's.
//! Only while Messa runs, on its windows, taskbar button and tray; Start and
//! app launchers keep the icon it was installed with.

use std::{
    borrow::Cow,
    fs,
    path::PathBuf,
    sync::{Mutex, OnceLock},
};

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

/// The icon at 256 (windows, tray). Themes the user adds, and Messenger's own
/// look, get Messa's.
fn icon(theme: Option<&str>) -> &'static [u8] {
    match theme {
        Some("zalo") => include_bytes!("../icons/themes/zalo-256.png"),
        Some("whatsapp") => include_bytes!("../icons/themes/whatsapp-256.png"),
        Some("teams") => include_bytes!("../icons/themes/teams-256.png"),
        _ => include_bytes!("../icons/128x128@2x.png"),
    }
}

/// The theme whose icon to show, if the icon follows the theme.
fn theme<R: Runtime>(app: &AppHandle<R>) -> Option<String> {
    let settings = settings::current(app);
    settings.theme.filter(|_| settings.theme_icon)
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

/// The chosen picture, while one is chosen and can still be read.
pub fn custom<R: Runtime>(app: &AppHandle<R>) -> Option<Vec<u8>> {
    settings::current(app)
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
                    .get_or_init(|| data_uri(icon(None)))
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
        .get_or_init(|| data_uri(icon(None)))
        .clone()
}

fn active_bytes<R: Runtime>(app: &AppHandle<R>) -> Cow<'static, [u8]> {
    custom(app)
        .map(Cow::Owned)
        .unwrap_or_else(|| Cow::Borrowed(icon(theme(app).as_deref())))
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

/// Shows the chosen theme's icon everywhere Messa has one.
pub fn apply<R: Runtime>(app: &AppHandle<R>) {
    let bytes = active_bytes(app);
    for window in tauri::Manager::webview_windows(app).values() {
        apply_bytes_to_window(window, &bytes);
    }
    if let Some(tray) = app.tray_by_id("main") {
        if let Ok(image) = Image::from_bytes(&bytes) {
            let _ = tray.set_icon(Some(image));
        }
    }
}

/// For a window opened after the theme was applied (Settings, calls), and for
/// the main window on Windows so its taskbar icon gets a DPI-scaled `ICON_BIG`.
pub fn apply_to<R: Runtime>(window: &WebviewWindow<R>) {
    let bytes = active_bytes(tauri::Manager::app_handle(window));
    apply_bytes_to_window(window, &bytes);
}

#[cfg(windows)]
pub fn refresh_window_icons<R: Runtime>(window: &tauri::Window<R>) {
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let bytes = active_bytes(window.app_handle());
    let _ = apply_win32_hwnd_icons(hwnd.0, &bytes);
}

#[cfg(windows)]
pub fn release_window_icons<R: Runtime>(window: &tauri::Window<R>) {
    if let Ok(hwnd) = window.hwnd() {
        win32::release_hwnd(hwnd.0);
    }
}

fn apply_bytes_to_window<R: Runtime>(window: &WebviewWindow<R>, bytes: &[u8]) {
    #[cfg(windows)]
    if let Ok(hwnd) = window.hwnd() {
        if apply_win32_hwnd_icons(hwnd.0, bytes) {
            return;
        }
    }
    if let Ok(image) = Image::from_bytes(bytes) {
        let _ = window.set_icon(image);
    }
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

    use super::select_ico_entry;

    const PNG_SIG: &[u8; 8] = b"\x89PNG\r\n\x1a\n";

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
        let payload = if bytes.starts_with(PNG_SIG) {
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
                let hicon = win32::create_hicon(icon(theme), w, h)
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
    }
}
