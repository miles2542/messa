//! A picture chosen in Settings is fMess's icon. Otherwise, with the Zalo,
//! WhatsApp or Teams theme, it becomes that app's logo with fMess's own as a
//! badge (branding/icon.py --themes), unless turned off in Settings; otherwise
//! it is fMess's.
//! Only while Messa runs, on its windows, taskbar button and tray; Start and
//! app launchers keep the icon it was installed with.

use std::{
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

fn small<R: Runtime>(app: &AppHandle<R>) -> Option<Image<'static>> {
    custom(app)
        .and_then(|bytes| Image::from_bytes(&bytes).ok())
        .or_else(|| Image::from_bytes(icon(theme(app).as_deref())).ok())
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

/// Goes back to fMess's icon, or the theme's.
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
    if let Some(image) = small(app) {
        for window in tauri::Manager::webview_windows(app).values() {
            let _ = window.set_icon(image.clone());
        }
        if let Some(tray) = app.tray_by_id("main") {
            let _ = tray.set_icon(Some(image));
        }
    }
}

/// For a window opened after the theme was applied (Settings, calls).
pub fn apply_to<R: Runtime>(window: &WebviewWindow<R>) {
    if let Some(image) = small(tauri::Manager::app_handle(window)) {
        let _ = window.set_icon(image);
    }
}
