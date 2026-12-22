use tauri::{
    menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, LogicalPosition, Manager, Runtime, WebviewWindow,
};

use crate::{
    about,
    i18n::{self, pick, Lang},
    settings, show_main_window, update,
    webview::{self, messages_url},
    MAIN_WINDOW,
};

const TRAY: &str = "main";

const SHOW: &str = "show";
const MESSAGES: &str = "messages";
const RELOAD: &str = "reload";
const BACK: &str = "back";
const FORWARD: &str = "forward";
const SETTINGS: &str = "settings";
const LOG_OUT: &str = "log-out";
const ZOOM_IN: &str = "zoom-in";
const ZOOM_OUT: &str = "zoom-out";
const ZOOM_RESET: &str = "zoom-reset";
const ABOUT: &str = "about";
const CHECK_FOR_UPDATES: &str = "check-for-updates";
const QUIT: &str = "quit";
const TOGGLE_FULLSCREEN: &str = "toggle-fullscreen";

pub fn install<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let lang = i18n::current(app);
    let mut tray = TrayIconBuilder::with_id(TRAY)
        .tooltip(settings::current(app).app_name())
        .menu(&tray_menu(app, lang)?)
        // Left click shows the window; the menu stays on right click.
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

pub fn set_tooltip<R: Runtime>(app: &AppHandle<R>, name: &str) {
    if let Some(tray) = app.tray_by_id(TRAY) {
        let _ = tray.set_tooltip(Some(name));
    }
}

/// Builds the menus again in another language (chosen in Settings).
pub fn apply_language<R: Runtime>(app: &AppHandle<R>, lang: Lang) -> tauri::Result<()> {
    if let Some(tray) = app.tray_by_id(TRAY) {
        tray.set_menu(Some(tray_menu(app, lang)?))?;
    }
    Ok(())
}

fn tray_menu<R: Runtime>(app: &AppHandle<R>, lang: Lang) -> tauri::Result<Menu<R>> {
    let t = |en, vi| pick(lang, en, vi);
    Menu::with_items(
        app,
        &[
            &MenuItem::with_id(app, SHOW, t("Show Messa", "Mở Messa"), true, None::<&str>)?,
            &MenuItem::with_id(
                app,
                MESSAGES,
                t("Open Chats", "Mở đoạn chat"),
                true,
                None::<&str>,
            )?,
            &MenuItem::with_id(app, RELOAD, t("Reload", "Tải lại"), true, None::<&str>)?,
            &MenuItem::with_id(
                app,
                SETTINGS,
                t("Settings…", "Cài đặt…"),
                true,
                None::<&str>,
            )?,
            &MenuItem::with_id(
                app,
                CHECK_FOR_UPDATES,
                t("Check for Updates…", "Kiểm tra cập nhật…"),
                true,
                None::<&str>,
            )?,
            &MenuItem::with_id(
                app,
                ABOUT,
                t("About Messa", "Giới thiệu về Messa"),
                true,
                None::<&str>,
            )?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(
                app,
                QUIT,
                t("Quit Messa", "Thoát Messa"),
                true,
                None::<&str>,
            )?,
        ],
    )
}

/// The old desktop app's account menu: inject.js puts the account's picture
/// above the chats, and clicking it opens this under the picture.
#[tauri::command]
pub fn show_account_menu<R: Runtime>(
    window: WebviewWindow<R>,
    name: String,
    x: f64,
    y: f64,
) -> tauri::Result<()> {
    let app = window.app_handle();
    let lang = i18n::current(app);
    let t = |en, vi| pick(lang, en, vi);
    let menu = Menu::with_items(
        app,
        &[
            &MenuItem::new(app, name, false, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(
                app,
                SETTINGS,
                t("Settings…", "Cài đặt…"),
                true,
                None::<&str>,
            )?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, LOG_OUT, t("Log Out", "Đăng xuất"), true, None::<&str>)?,
        ],
    )?;
    // The page measures in CSS pixels, which Messa's zoom setting scales.
    let zoom = settings::current(app).zoom;
    window.popup_menu_at(&menu, LogicalPosition::new(x * zoom, y * zoom))
}

/// Handles clicks from the tray menu and the account menu.
pub fn handle<R: Runtime>(app: &AppHandle<R>, event: MenuEvent) {
    run(app, event.id().as_ref());
}

/// Handles keyboard shortcuts forwarded from the page (Ctrl+, for Settings, etc.).
#[tauri::command]
pub fn menu_shortcut<R: Runtime>(app: AppHandle<R>, id: String) {
    if [
        MESSAGES,
        SETTINGS,
        RELOAD,
        BACK,
        FORWARD,
        ZOOM_IN,
        ZOOM_OUT,
        ZOOM_RESET,
        TOGGLE_FULLSCREEN,
    ]
    .contains(&id.as_str())
    {
        run(&app, &id);
    }
}

fn run<R: Runtime>(app: &AppHandle<R>, id: &str) {
    let window = app.get_webview_window(MAIN_WINDOW);
    match id {
        SHOW => show_main_window(app),
        MESSAGES => {
            show_main_window(app);
            if let Some(window) = window {
                let _ = window.navigate(messages_url());
            }
        }
        RELOAD => {
            if let Some(window) = window {
                let _ = window.reload();
            }
        }
        BACK => {
            if let Some(window) = window {
                let _ = window.eval("history.back()");
            }
        }
        FORWARD => {
            if let Some(window) = window {
                let _ = window.eval("history.forward()");
            }
        }
        SETTINGS => webview::open_settings_window(app),
        CHECK_FOR_UPDATES => update::check_now(app),
        ABOUT => about::show(app),
        ZOOM_IN => settings::zoom_by(app, 1),
        ZOOM_OUT => settings::zoom_by(app, -1),
        ZOOM_RESET => settings::zoom_by(app, 0),
        TOGGLE_FULLSCREEN => {
            if let Some(window) = window {
                let is_fs = window.is_fullscreen().unwrap_or(false);
                let _ = window.set_fullscreen(!is_fs);
            }
        }
        LOG_OUT => {
            if let Some(window) = window {
                let _ = window.eval("window.__fmessLogOut?.()");
            }
        }
        QUIT => app.exit(0),
        _ => {}
    }
}
