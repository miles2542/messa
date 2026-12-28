use std::{
    sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use tauri::{
    utils::config::BackgroundThrottlingPolicy,
    webview::{NewWindowFeatures, NewWindowResponse, PageLoadEvent},
    AppHandle, Manager, Runtime, Url, WebviewUrl, WebviewWindowBuilder,
};

use crate::{
    downloads,
    i18n::{self, pick, Lang},
    icon, links,
    settings::{self, Settings},
    AUTOSTART_ARG, MAIN_WINDOW,
};

pub const SETTINGS_WINDOW: &str = "settings";
/// Labels of the windows pages open (calls, the photo viewer): popup-1, popup-2...
pub const POPUP_PREFIX: &str = "popup-";

/// Meta shut messenger.com down in April 2026; chats on the web live here now.
const MESSAGES_URL: &str = "https://www.facebook.com/messages/";

/// Local bundled offline screen (`ui/index.html`) served by Tauri's app protocol.
#[cfg(windows)]
const OFFLINE_URL: &str = "http://tauri.localhost/index.html";
#[cfg(not(windows))]
const OFFLINE_URL: &str = "tauri://localhost/index.html";

/// The page script, joined from src/inject/ by build.rs.
const INJECTED_SCRIPT: &str = include_str!(concat!(env!("OUT_DIR"), "/inject.js"));
/// Tags the injected script in V8 CPU profiles and stack traces (debug only).
#[cfg(debug_assertions)]
const INJECT_SOURCE_URL_SUFFIX: &str = "\n//# sourceURL=messa-inject.js";
#[cfg(not(debug_assertions))]
const INJECT_SOURCE_URL_SUFFIX: &str = "";

/// Shared WebView2 browser args so main, popups, and Settings share one
/// CoreWebView2Environment browser process.
#[cfg(windows)]
const BASE_BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection";

const SPLASH_DARK: tauri::window::Color = tauri::window::Color(28, 28, 29, 255);
const SPLASH_LIGHT: tauri::window::Color = tauri::window::Color(255, 255, 255, 255);
const SETTINGS_SHELL_DARK: tauri::window::Color = tauri::window::Color(19, 21, 28, 255);
const SETTINGS_SHELL_LIGHT: tauri::window::Color = tauri::window::Color(234, 237, 244, 255);

/// Whether a page has started to arrive in the main window.
static PAGE_ARRIVED: AtomicBool = AtomicBool::new(false);

/// Monotonic generation token so show/popup cancels pending tray low-memory timers.
static MEMORY_TARGET_GEN: AtomicU64 = AtomicU64::new(0);
const TRAY_LOW_MEMORY_DELAY: Duration = Duration::from_secs(30);

/// Monotonic generation token so Settings reopen cancels stale suspend retries.
#[cfg(windows)]
static SETTINGS_GENERATION: AtomicU64 = AtomicU64::new(0);

#[cfg(windows)]
pub(crate) fn settings_generation() -> u64 {
    SETTINGS_GENERATION.load(Ordering::SeqCst)
}

#[cfg(windows)]
fn bump_settings_generation() -> u64 {
    SETTINGS_GENERATION
        .fetch_add(1, Ordering::SeqCst)
        .wrapping_add(1)
}

#[cfg(windows)]
pub fn hide_and_suspend_settings<R: Runtime>(window: &tauri::WebviewWindow<R>) {
    if window.hide().is_ok() {
        focus_main_after_settings_close(window.app_handle());
        let closed = bump_settings_generation();
        crate::webview2::suspend_closed_settings(window, closed);
    }
}

pub fn messages_url() -> Url {
    #[cfg(debug_assertions)]
    if let Some(env) = crate::test_env::active() {
        return env.url.clone();
    }
    Url::parse(MESSAGES_URL).expect("MESSAGES_URL is valid")
}

pub fn offline_url() -> Url {
    Url::parse(OFFLINE_URL).expect("OFFLINE_URL is valid")
}

pub fn is_offline_url(url: &Url) -> bool {
    let is_tauri_origin = (url.scheme() == "tauri" && url.host_str() == Some("localhost"))
        || (matches!(url.scheme(), "http" | "https")
            && url.host_str().is_some_and(|host| {
                host == "tauri.localhost" || host.ends_with(".tauri.localhost")
            }));
    is_tauri_origin && matches!(url.path(), "/" | "/index.html")
}

pub fn create_main_window<R: Runtime>(
    app: &AppHandle<R>,
    settings: &Settings,
) -> tauri::Result<()> {
    let launched_at_login = std::env::args().any(|arg| arg == AUTOSTART_ARG);
    let start_hidden = launched_at_login && settings.start_hidden;
    #[cfg(debug_assertions)]
    let background_probe = crate::probe::is_background_window();
    #[cfg(not(debug_assertions))]
    let background_probe = false;
    // Overlap startup DNS/TCP preflight with WebView2 creation so online startup
    // pays zero wait while offline launches route straight to `ui/index.html`.
    #[cfg(windows)]
    let initial_probe = crate::preflight::spawn_initial_probe();
    // On Windows start on about:blank so WebView2 settings take effect before
    // the single top-level Navigate to messages_url() or offline_url().
    #[cfg(windows)]
    let initial_url = Url::parse("about:blank").expect("about:blank is valid");
    #[cfg(not(windows))]
    let initial_url = if crate::preflight::is_reachable(crate::preflight::INITIAL_TIMEOUT) {
        messages_url()
    } else {
        offline_url()
    };
    let init_gen = settings::generation();
    let init_custom_theme_stamp = crate::themes::custom_theme_stamp(app, settings.theme.as_deref());
    #[cfg_attr(not(debug_assertions), allow(unused_mut))]
    let mut builder =
        WebviewWindowBuilder::new(app, MAIN_WINDOW, WebviewUrl::External(initial_url))
            .title(settings.app_name())
            .inner_size(1100.0, 760.0)
            .min_inner_size(420.0, 520.0)
            .visible(!start_hidden && !background_probe)
            .on_page_load(move |window, payload| match payload.event() {
                PageLoadEvent::Started => {
                    if payload.url().as_str() == "about:blank" {
                        return;
                    }
                    PAGE_ARRIVED.store(true, Ordering::Relaxed);
                    if should_leave_feed(payload.url()) {
                        let _ = window.navigate(messages_url());
                    }
                }
                PageLoadEvent::Finished => {
                    if payload.url().as_str() == "about:blank" || is_offline_url(payload.url()) {
                        return;
                    }
                    // Reloads replay the initialization_script baked at window creation,
                    // so re-apply only if settings changed or a custom theme file was edited on disk.
                    let settings = settings::current(window.app_handle());
                    let theme_file_changed = crate::themes::custom_theme_stamp(
                        window.app_handle(),
                        settings.theme.as_deref(),
                    ) != init_custom_theme_stamp;
                    if settings::generation() != init_gen || theme_file_changed {
                        let _ = window.eval(settings::page_settings_script(
                            window.app_handle(),
                            &settings,
                        ));
                    }
                    crate::update::sync_main_window(window.app_handle());
                }
            });
    #[cfg(debug_assertions)]
    if background_probe {
        let (ox, oy) = crate::probe::offscreen_window_origin();
        builder = builder.focused(false).skip_taskbar(true).position(ox, oy);
    }
    // Messenger's colours from the first frame, before the page paints.
    let builder = match settings::messenger_theme(settings.messenger_dark_mode.as_deref()) {
        Some(tauri::Theme::Dark) => builder.background_color(SPLASH_DARK),
        Some(_) => builder.background_color(SPLASH_LIGHT),
        None => builder,
    };
    let window = configure(builder, app, MAIN_WINDOW).build()?;
    #[cfg(debug_assertions)]
    if background_probe {
        crate::probe::apply_background_window(&window);
    }
    #[cfg(windows)]
    apply_default_main_chrome(&window, settings);
    #[cfg(windows)]
    configure_webview2(&window, initial_probe);
    #[cfg(target_os = "linux")]
    crate::linux::configure_messenger_webview(&window);
    if start_hidden {
        schedule_low_memory_if_hidden(app);
    }
    if settings.zoom != 1.0 {
        let _ = window.set_zoom(settings.zoom);
    }
    retry_until_loaded(window);
    Ok(())
}

/// Retries the initial navigation until a page load starts (WebView2's own
/// error page counts as arrived), in case startup happens before the webview
/// can reach the network.
fn retry_until_loaded<R: Runtime>(window: tauri::WebviewWindow<R>) {
    std::thread::spawn(move || {
        for seconds in [8, 15, 30].into_iter().chain(std::iter::repeat(60)) {
            std::thread::sleep(Duration::from_secs(seconds));
            if PAGE_ARRIVED.load(Ordering::Relaxed) {
                return;
            }
            let _ = window.navigate(messages_url());
        }
    });
}

/// Called by `ui/index.html` once connectivity returns, without stealing focus.
#[tauri::command]
pub fn open_messages<R: Runtime>(app: AppHandle<R>) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.navigate(messages_url());
    }
}

/// Called by the Messenger page (a theme's Settings button).
#[tauri::command]
pub fn open_settings<R: Runtime>(app: AppHandle<R>) {
    open_settings_window(&app);
}

/// Restores focus to the main Messenger window when Settings closes (if main is
/// visible and not running as an off-screen background probe).
pub fn focus_main_after_settings_close<R: Runtime>(app: &AppHandle<R>) {
    #[cfg(debug_assertions)]
    if crate::probe::is_background_window() {
        return;
    }
    if let Some(main) = app.get_webview_window(MAIN_WINDOW) {
        if main.is_visible().unwrap_or(false) {
            let _ = main.unminimize();
            let _ = main.set_focus();
        }
    }
}

/// Called by the Settings window (e.g., pressing Escape) to close Settings and
/// return focus cleanly to the main Messenger window underneath.
#[tauri::command]
pub fn close_settings<R: Runtime>(app: AppHandle<R>) {
    focus_main_after_settings_close(&app);
    #[cfg(windows)]
    let closed = bump_settings_generation();
    // Hide/close asynchronously off the IPC callback so WebView2 never stalls
    // its own message handler.
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Some(window) = app.get_webview_window(SETTINGS_WINDOW) {
            #[cfg(windows)]
            {
                if settings_generation() != closed {
                    return;
                }
                if window.hide().is_ok() {
                    crate::webview2::suspend_closed_settings(&window, closed);
                }
            }
            #[cfg(not(windows))]
            {
                let _ = window.close();
            }
        }
    });
}

#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct WindowChrome {
    pub caption: (u8, u8, u8),
    pub border: (u8, u8, u8),
    pub text: (u8, u8, u8),
    pub dark: bool,
}

#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn rgb_to_colorref((r, g, b): (u8, u8, u8)) -> u32 {
    ((b as u32) << 16) | ((g as u32) << 8) | (r as u32)
}

#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn is_dark_rgb((r, g, b): (u8, u8, u8)) -> bool {
    let channel = |c: u8| -> f64 {
        let s = f64::from(c) / 255.0;
        if s <= 0.03928 {
            s / 12.92
        } else {
            ((s + 0.055) / 1.055).powf(2.4)
        }
    };
    let luminance = 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    luminance < 0.179
}

#[cfg_attr(not(windows), allow(dead_code))]
fn blend_rgb(base: (u8, u8, u8), target: (u8, u8, u8), weight: f64) -> (u8, u8, u8) {
    let mix = |a: u8, b: u8| -> u8 {
        ((f64::from(a) * (1.0 - weight) + f64::from(b) * weight).round()).clamp(0.0, 255.0) as u8
    };
    (
        mix(base.0, target.0),
        mix(base.1, target.1),
        mix(base.2, target.2),
    )
}

#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn chrome_colors_for_caption(caption: (u8, u8, u8)) -> WindowChrome {
    let dark = is_dark_rgb(caption);
    let text = if dark { (241, 243, 249) } else { (20, 22, 31) };
    let border = if dark {
        blend_rgb(caption, (255, 255, 255), 0.12)
    } else {
        blend_rgb(caption, (0, 0, 0), 0.14)
    };
    WindowChrome {
        caption,
        border,
        text,
        dark,
    }
}

/// Applies Windows 11 DWM caption, border, and title text colors so the native
/// window frame blends cleanly with the content below it. Silently ignored on Windows 10.
#[cfg(windows)]
fn apply_window_chrome_hwnd(hwnd: *mut core::ffi::c_void, chrome: WindowChrome) {
    use windows_sys::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_CAPTION_COLOR, DWMWA_TEXT_COLOR,
        DWMWA_USE_IMMERSIVE_DARK_MODE,
    };

    let use_dark: i32 = if chrome.dark { 1 } else { 0 };
    let caption = rgb_to_colorref(chrome.caption);
    let border = rgb_to_colorref(chrome.border);
    let text = rgb_to_colorref(chrome.text);
    unsafe {
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_USE_IMMERSIVE_DARK_MODE as u32,
            (&use_dark as *const i32).cast(),
            std::mem::size_of::<i32>() as u32,
        );
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_CAPTION_COLOR as u32,
            (&caption as *const u32).cast(),
            std::mem::size_of::<u32>() as u32,
        );
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_BORDER_COLOR as u32,
            (&border as *const u32).cast(),
            std::mem::size_of::<u32>() as u32,
        );
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_TEXT_COLOR as u32,
            (&text as *const u32).cast(),
            std::mem::size_of::<u32>() as u32,
        );
    }
}

/// Applies Windows 11 DWM caption, border, and title text colors matching
/// `ui/settings.html`'s `--shell` surface so the Settings window frame blends
/// cleanly with Messa's light/dark theme. Silently ignored on Windows 10.
#[cfg(windows)]
pub fn apply_settings_chrome_hwnd(hwnd: *mut core::ffi::c_void, dark: bool) {
    // Dark:  shell #13151c, border #2c303d, text #f1f3f9
    // Light: shell #eaedf4, border #d0d5e0, text #14161f
    let chrome = if dark {
        WindowChrome {
            caption: (19, 21, 28),
            border: (44, 48, 61),
            text: (241, 243, 249),
            dark: true,
        }
    } else {
        WindowChrome {
            caption: (234, 237, 244),
            border: (208, 213, 224),
            text: (20, 22, 31),
            dark: false,
        }
    };
    apply_window_chrome_hwnd(hwnd, chrome);
}

#[cfg(windows)]
pub fn apply_settings_chrome<R: Runtime>(window: &tauri::Window<R>) {
    if let Ok(hwnd) = window.hwnd() {
        apply_settings_chrome_hwnd(hwnd.0, matches!(window.theme(), Ok(tauri::Theme::Dark)));
    }
}

#[cfg(windows)]
fn default_main_caption(dark: bool) -> (u8, u8, u8) {
    let color = if dark { SPLASH_DARK } else { SPLASH_LIGHT };
    (color.0, color.1, color.2)
}

#[cfg(windows)]
pub fn apply_default_main_chrome<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
    settings: &Settings,
) {
    let dark = match settings::messenger_theme(settings.messenger_dark_mode.as_deref()) {
        Some(tauri::Theme::Dark) => true,
        Some(_) => false,
        None => matches!(window.theme(), Ok(tauri::Theme::Dark)),
    };
    if let Ok(hwnd) = window.hwnd() {
        apply_window_chrome_hwnd(
            hwnd.0,
            chrome_colors_for_caption(default_main_caption(dark)),
        );
    }
}

#[cfg(windows)]
pub fn apply_default_window_chrome<R: Runtime>(window: &tauri::Window<R>) {
    let dark = matches!(window.theme(), Ok(tauri::Theme::Dark));
    if let Ok(hwnd) = window.hwnd() {
        apply_window_chrome_hwnd(
            hwnd.0,
            chrome_colors_for_caption(default_main_caption(dark)),
        );
    }
}

/// Syncs the native Windows 11 title bar color to the page's active top surface.
#[tauri::command]
pub fn set_window_chrome<R: Runtime>(window: tauri::WebviewWindow<R>, r: u8, g: u8, b: u8) {
    let label = window.label();
    if label != MAIN_WINDOW && !label.starts_with(POPUP_PREFIX) {
        return;
    }
    #[cfg(windows)]
    if let Ok(hwnd) = window.hwnd() {
        apply_window_chrome_hwnd(hwnd.0, chrome_colors_for_caption((r, g, b)));
    }
    #[cfg(not(windows))]
    let _ = (r, g, b);
}

pub fn open_settings_window<R: Runtime>(app: &AppHandle<R>) {
    open_settings_section(app, None);
}

pub fn open_settings_section<R: Runtime>(app: &AppHandle<R>, section: Option<&str>) {
    let section = section.map(str::to_string);
    #[cfg(debug_assertions)]
    let background_probe = crate::probe::is_background_window();
    #[cfg(not(debug_assertions))]
    let background_probe = false;
    if app.get_webview_window(SETTINGS_WINDOW).is_some() {
        #[cfg(windows)]
        let opened = bump_settings_generation();
        // Resume and show off the IPC/menu callback so WebView2 never re-enters
        // controller COM methods while handling a synchronous message callback.
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            #[cfg(windows)]
            if settings_generation() != opened {
                return;
            }
            let Some(window) = app.get_webview_window(SETTINGS_WINDOW) else {
                return;
            };
            let lang = i18n::current(&app);
            let _ = window.set_title(settings_title(lang));
            #[cfg(windows)]
            {
                if let Ok(hwnd) = window.hwnd() {
                    let dark = settings::messenger_theme(
                        settings::current(&app).messenger_dark_mode.as_deref(),
                    )
                    .map_or_else(
                        || matches!(window.theme(), Ok(tauri::Theme::Dark)),
                        |theme| matches!(theme, tauri::Theme::Dark),
                    );
                    apply_settings_chrome_hwnd(hwnd.0, dark);
                }
                crate::webview2::show_settings(
                    &window,
                    opened,
                    background_probe,
                    section.as_deref(),
                );
            }
            #[cfg(not(windows))]
            {
                if !background_probe {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
                let _ = window.eval(settings_reopen_script(section.as_deref()));
            }
        });
        return;
    }
    // Built away from the main thread: Settings opens from synchronous
    // commands (Ctrl+, from the page) and menu handlers, which run there, and
    // on Windows building a window there deadlocks (WebView2), leaving a
    // white window that can't be closed.
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let lang = i18n::current(&app);
        let motion = settings::current(&app).motion;
        let external_app = app.clone();
        #[cfg_attr(not(debug_assertions), allow(unused_mut))]
        let mut builder = WebviewWindowBuilder::new(
            &app,
            SETTINGS_WINDOW,
            WebviewUrl::App("settings.html".into()),
        )
        .title(settings_title(lang))
        // So the page is in its language and motion mode from the first frame,
        // before it has asked for the settings.
        .initialization_script(format!(
            "window.__fmessLang = {}; window.__fmessMotion = {}; window.__fmessInitialSection = {};",
            serde_json::json!(lang),
            serde_json::json!(motion),
            serde_json::json!(section),
        ))
        .on_new_window(move |url, _| {
            links::open_external(&external_app, &url);
            NewWindowResponse::Deny
        })
        .inner_size(820.0, 680.0)
        .min_inner_size(640.0, 540.0)
        .resizable(true)
        .minimizable(false)
        .maximizable(false);
        let effective_theme =
            settings::messenger_theme(settings::current(&app).messenger_dark_mode.as_deref())
                .or_else(|| {
                    app.get_webview_window(MAIN_WINDOW)
                        .and_then(|w| w.theme().ok())
                });
        if let Some(theme) = effective_theme {
            builder = builder.background_color(if matches!(theme, tauri::Theme::Dark) {
                SETTINGS_SHELL_DARK
            } else {
                SETTINGS_SHELL_LIGHT
            });
        }
        #[cfg(debug_assertions)]
        if background_probe {
            let (ox, oy) = crate::probe::offscreen_window_origin();
            builder = builder
                .visible(false)
                .focused(false)
                .skip_taskbar(true)
                .position(ox, oy);
        }
        #[cfg(windows)]
        let builder = builder.additional_browser_args(&browser_args());
        let result = builder.build();
        match result {
            Ok(window) => {
                #[cfg(debug_assertions)]
                if background_probe {
                    crate::probe::apply_background_window(&window);
                }
                #[cfg(windows)]
                if let Ok(hwnd) = window.hwnd() {
                    apply_settings_chrome_hwnd(
                        hwnd.0,
                        matches!(window.theme(), Ok(tauri::Theme::Dark)),
                    );
                }
                icon::apply_to(&window);
                #[cfg(target_os = "linux")]
                crate::linux::configure_settings_webview(&window);
            }
            Err(err) => eprintln!("could not open settings: {err}"),
        }
    });
}

/// The Settings window's title.
pub fn settings_title(lang: Lang) -> &'static str {
    pick(lang, "Messa Settings", "Cài đặt Messa")
}

/// JS run when reopening an already-created Settings window (either visible or
/// resumed from WebView2 `TrySuspend`).
pub(crate) fn settings_reopen_script(section: Option<&str>) -> String {
    match section {
        Some(target) => format!(
            "window.__messaRefreshSettings?.(); window.__messaFocusSection?.({});",
            serde_json::json!(target)
        ),
        None => "window.__messaRefreshSettings?.();".into(),
    }
}

#[cfg(windows)]
fn is_offline_web_error(
    status: webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_WEB_ERROR_STATUS,
) -> bool {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT,
        COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED,
        COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_RESET, COREWEBVIEW2_WEB_ERROR_STATUS_DISCONNECTED,
        COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED,
        COREWEBVIEW2_WEB_ERROR_STATUS_SERVER_UNREACHABLE, COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT,
    };

    matches!(
        status,
        COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED
            | COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT
            | COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED
            | COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_RESET
            | COREWEBVIEW2_WEB_ERROR_STATUS_DISCONNECTED
            | COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT
            | COREWEBVIEW2_WEB_ERROR_STATUS_SERVER_UNREACHABLE
    )
}

/// Configures WebView2 before the single initial top-level navigation:
/// disables the hover status bar and swipe navigation, enables touchpad pinch
/// (which reaches the photo viewer as Ctrl + wheel), installs a network-error
/// fallback to `ui/index.html`, then navigates once using the preflight result.
#[cfg(windows)]
fn configure_webview2<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
    initial_probe: crate::preflight::InitialProbe,
) {
    use std::sync::mpsc::TryRecvError;
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::{
            ICoreWebView2Settings5, ICoreWebView2Settings6, COREWEBVIEW2_WEB_ERROR_STATUS,
        },
        NavigationCompletedEventHandler,
    };
    use windows_core::{Interface, BOOL, HSTRING, PWSTR};

    let target_url = messages_url().to_string();
    let fallback_url = offline_url().to_string();
    let window_for_wait = window.clone();
    let _ = window.with_webview(move |webview| unsafe {
        let Ok(core) = webview.controller().CoreWebView2() else {
            return;
        };
        crate::webview2::install_media_permission_guard_core(&core);
        if let Ok(settings) = core.Settings() {
            let _ = settings.SetIsStatusBarEnabled(false);
            if let Ok(settings5) = settings.cast::<ICoreWebView2Settings5>() {
                let _ = settings5.SetIsPinchZoomEnabled(true);
            }
            if let Ok(settings6) = settings.cast::<ICoreWebView2Settings6>() {
                let _ = settings6.SetIsSwipeNavigationEnabled(false);
            }
        }
        let offline_on_err = fallback_url.clone();
        let last_offline_redirect = std::sync::Arc::new(AtomicU64::new(0));
        let mut token = 0i64;
        let handler = NavigationCompletedEventHandler::create(Box::new(move |sender, args| {
            let (Some(core), Some(args)) = (sender, args) else {
                return Ok(());
            };
            let mut is_success = BOOL(1);
            if args.IsSuccess(&mut is_success).is_err() || is_success.as_bool() {
                return Ok(());
            }
            let mut status = COREWEBVIEW2_WEB_ERROR_STATUS(0);
            if args.WebErrorStatus(&mut status).is_err() || !is_offline_web_error(status) {
                return Ok(());
            }
            let mut source = PWSTR::null();
            let already_offline = core.Source(&mut source).is_ok()
                && !source.is_null()
                && Url::parse(&webview2_com::take_pwstr(source))
                    .ok()
                    .is_some_and(|u| is_offline_url(&u));
            if !already_offline {
                let now_ms = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map_or(0, |d| d.as_millis() as u64);
                let prev_ms = last_offline_redirect.swap(now_ms, Ordering::Relaxed);
                if now_ms.saturating_sub(prev_ms) >= 1000 {
                    let _ = core.Navigate(&HSTRING::from(offline_on_err.as_str()));
                }
            }
            Ok(())
        }));
        let _ = core.add_NavigationCompleted(&handler, &mut token);

        match initial_probe.try_recv() {
            Ok(true) | Err(TryRecvError::Disconnected) => {
                let _ = core.Navigate(&HSTRING::from(target_url));
            }
            Ok(false) => {
                let _ = core.Navigate(&HSTRING::from(fallback_url));
            }
            Err(TryRecvError::Empty) => {
                std::thread::spawn(move || {
                    let reachable = initial_probe.wait_remaining();
                    let dest = if reachable {
                        messages_url()
                    } else {
                        offline_url()
                    };
                    let _ = window_for_wait.navigate(dest);
                });
            }
        }
    });
}

/// Hints WebView2 to trim or restore memory usage without throttling JS, timers, or WebSockets.
#[cfg(windows)]
pub fn set_memory_usage_low<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
    low: bool,
    expected_gen: Option<u64>,
) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    };
    use windows_core::Interface;

    let level = if low {
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
    } else {
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
    };
    let _ = window.with_webview(move |webview| unsafe {
        if let Some(gen) = expected_gen {
            if MEMORY_TARGET_GEN.load(Ordering::Relaxed) != gen {
                return;
            }
        }
        let Ok(core) = webview.controller().CoreWebView2() else {
            return;
        };
        if let Ok(core19) = core.cast::<ICoreWebView2_19>() {
            let _ = core19.SetMemoryUsageTargetLevel(level);
        }
    });
}

#[cfg(target_os = "linux")]
pub fn set_memory_usage_low<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
    low: bool,
    expected_gen: Option<u64>,
) {
    if low {
        crate::linux::trim_hidden_memory(window, expected_gen, &MEMORY_TARGET_GEN);
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn set_memory_usage_low<R: Runtime>(
    _window: &tauri::WebviewWindow<R>,
    _low: bool,
    _expected_gen: Option<u64>,
) {
}

/// Cancels any pending low-memory grace timer and restores the main webview to normal memory usage.
pub fn restore_normal_memory<R: Runtime>(app: &AppHandle<R>) {
    MEMORY_TARGET_GEN.fetch_add(1, Ordering::Relaxed);
    if let Some(main) = app.get_webview_window(MAIN_WINDOW) {
        set_memory_usage_low(&main, false, None);
    }
}

/// Schedules a 30 s grace timer to drop WebView2 memory target level if main remains hidden with no popups.
pub fn schedule_low_memory_if_hidden<R: Runtime>(app: &AppHandle<R>) {
    let gen = MEMORY_TARGET_GEN.fetch_add(1, Ordering::Relaxed) + 1;
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(TRAY_LOW_MEMORY_DELAY);
        if MEMORY_TARGET_GEN.load(Ordering::Relaxed) != gen {
            return;
        }
        let Some(main) = app.get_webview_window(MAIN_WINDOW) else {
            return;
        };
        if main.is_visible().unwrap_or(true) {
            return;
        }
        let has_popup = app
            .webview_windows()
            .keys()
            .any(|label| label.starts_with(POPUP_PREFIX));
        if has_popup {
            return;
        }
        set_memory_usage_low(&main, true, Some(gen));
    });
}

/// Facebook lands on the news feed after logging in, but Messa is for chats.
/// Redirect at most once every few seconds so a server-side bounce can't loop.
fn should_leave_feed(url: &Url) -> bool {
    static LAST_REDIRECT: AtomicU64 = AtomicU64::new(0);
    if !links::is_facebook_feed(url) {
        return false;
    }
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs());
    let last = LAST_REDIRECT.swap(now, Ordering::Relaxed);
    now.saturating_sub(last) >= 5
}

/// Settings shared by the main window and the popups it opens (calls, media).
fn configure<'a, R: Runtime, M: Manager<R>>(
    builder: WebviewWindowBuilder<'a, R, M>,
    app: &AppHandle<R>,
    label: &str,
) -> WebviewWindowBuilder<'a, R, M> {
    let navigation_app = app.clone();
    let popup_app = app.clone();
    let is_popup = label.starts_with(POPUP_PREFIX);
    #[cfg(debug_assertions)]
    let label = label.to_owned();
    #[cfg(not(debug_assertions))]
    let _ = label;
    #[cfg(debug_assertions)]
    let skip_inject = crate::probe::no_inject();
    #[cfg(not(debug_assertions))]
    let skip_inject = false;
    #[cfg(debug_assertions)]
    let builder = if label == MAIN_WINDOW && crate::probe::observe_paint() {
        builder.initialization_script(crate::probe::PAINT_OBSERVER_SCRIPT)
    } else {
        builder
    };
    let builder = if skip_inject {
        builder
    } else {
        // Call popups need the script too: Facebook checks call support again there.
        builder
            .initialization_script(initialization_script(app, is_popup))
            .initialization_script_for_all_frames(include_str!("audio-idle.js"))
    };
    let builder = builder
        .on_navigation(move |url| {
            let allowed = links::allow_navigation(&navigation_app, url);
            #[cfg(debug_assertions)]
            crate::probe::log_navigation(&label, url, allowed);
            allowed
        })
        .on_new_window(move |url, features| open_popup(&popup_app, url, features))
        .on_download(downloads::handle)
        // Tauri takes files dropped on the window for itself (as its own
        // events) and keeps them from the page, so a file or screenshot
        // dragged into a chat did nothing; Messenger takes them as in a browser.
        .disable_drag_drop_handler()
        // Keep hidden windows from being throttled so messages keep arriving.
        .background_throttling(BackgroundThrottlingPolicy::Disabled);
    // Pass identical browser args across main, popups, and Settings so they
    // share one CoreWebView2Environment.
    #[cfg(windows)]
    let builder = builder.additional_browser_args(&browser_args());
    #[cfg(all(debug_assertions, not(windows)))]
    let builder = match crate::probe::proxy_url() {
        Some(proxy) => builder.proxy_url(proxy),
        None => builder,
    };
    builder
}

#[cfg(windows)]
fn browser_args() -> String {
    #[cfg(debug_assertions)]
    if let Some(proxy) = crate::probe::proxy_url() {
        let host = proxy.host_str().unwrap_or("127.0.0.1");
        let port = proxy.port_or_known_default().unwrap_or(80);
        let scheme = proxy.scheme();
        if crate::test_env::is_active() {
            // Chromium bypasses loopback by default; keep ipc.localhost and tauri.localhost direct
            // so Tauri IPC and the bundled offline screen survive proxy cuts.
            return format!(
                "{BASE_BROWSER_ARGS} --proxy-server={scheme}://{host}:{port} --proxy-bypass-list=<-loopback>;ipc.localhost;tauri.localhost"
            );
        }
        return format!(
            "{BASE_BROWSER_ARGS} --proxy-server={scheme}://{host}:{port} --proxy-bypass-list=ipc.localhost;tauri.localhost"
        );
    }
    BASE_BROWSER_ARGS.to_string()
}

/// inject.js, preceded by what it needs from Messa: its settings, and (for the
/// main window) the cached loading-screen logo.
fn initialization_script<R: Runtime>(app: &AppHandle<R>, is_popup: bool) -> String {
    // Debug builds: MESSA_NO_INJECT=1 leaves the page as
    // the webview shows it, to measure what Messa's own script costs.
    #[cfg(debug_assertions)]
    if crate::probe::no_inject() {
        return String::new();
    }

    let settings = settings::current(app);
    let dark = match settings::messenger_theme(settings.messenger_dark_mode.as_deref()) {
        Some(tauri::Theme::Dark) => "true",
        Some(_) => "false",
        None => "null",
    };
    let debug = cfg!(debug_assertions);
    if is_popup {
        return format!(
            "window.__fmessDebug = {debug};\n\
             window.__fmessIsPopup = true;\n\
             window.__fmessSettings = {};\n\
             window.__fmessDark = {dark};\n\
             {INJECTED_SCRIPT}{INJECT_SOURCE_URL_SUFFIX}",
            settings::popup_page_settings(&settings)
        );
    }
    let logo_uri = icon::splash_logo_data_uri(app, settings.custom_icon);
    let custom_icon = settings.custom_icon;
    format!(
        "window.__fmessDebug = {debug};\n\
         window.__fmessSettings = {};\n\
         window.__fmessDark = {dark};\n\
         window.__fmessCustomIcon = {custom_icon};\n\
         window.__fmessSplashLogo = '{logo_uri}';\n\
         {INJECTED_SCRIPT}{INJECT_SOURCE_URL_SUFFIX}",
        settings::page_settings(app, &settings)
    )
}

fn open_popup<R: Runtime>(
    app: &AppHandle<R>,
    url: Url,
    features: NewWindowFeatures,
) -> NewWindowResponse<R> {
    #[cfg(debug_assertions)]
    if let Some(env) = crate::test_env::active() {
        if !env.origin_allowed(&url) {
            eprintln!("[nav] popup blocked {}", crate::probe::loggable(&url));
            return NewWindowResponse::Deny;
        }
    } else if !links::opens_in_app(&url) {
        eprintln!("[popup] opened externally {}", crate::probe::loggable(&url));
        links::open_external(app, &url);
        return NewWindowResponse::Deny;
    }
    #[cfg(not(debug_assertions))]
    if !links::opens_in_app(&url) {
        links::open_external(app, &url);
        return NewWindowResponse::Deny;
    }
    #[cfg(debug_assertions)]
    eprintln!("[popup] in app {}", crate::probe::loggable(&url));
    static NEXT_POPUP: AtomicUsize = AtomicUsize::new(1);
    let label = format!(
        "{POPUP_PREFIX}{}",
        NEXT_POPUP.fetch_add(1, Ordering::Relaxed)
    );
    #[cfg(debug_assertions)]
    let background_probe = crate::probe::is_background_window();
    #[cfg(not(debug_assertions))]
    let background_probe = false;
    let size = features.size().map(|size| (size.width, size.height));
    let mut builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(url))
        .title(settings::current(app).app_name())
        .window_features(features);
    #[cfg(debug_assertions)]
    if background_probe {
        let (ox, oy) = crate::probe::offscreen_window_origin();
        builder = builder
            .visible(false)
            .focused(false)
            .skip_taskbar(true)
            .position(ox, oy);
    }
    if !background_probe {
        if let Some((x, y)) = centred_on_main_window(app, size) {
            builder = builder.position(x, y);
        }
    }
    match configure(builder, app, &label).build() {
        Ok(window) => {
            #[cfg(debug_assertions)]
            if background_probe {
                crate::probe::apply_background_window(&window);
            }
            #[cfg(windows)]
            {
                apply_default_main_chrome(&window, &settings::current(app));
                crate::webview2::install_media_permission_guard(&window);
            }
            restore_normal_memory(app);
            icon::apply_to(&window);
            #[cfg(target_os = "linux")]
            crate::linux::configure_messenger_webview(&window);
            NewWindowResponse::Create { window }
        }
        Err(err) => {
            eprintln!("could not open popup window: {err}");
            NewWindowResponse::Deny
        }
    }
}

/// Where a popup of `size` sits centred on Messa's window.
fn centred_on_main_window<R: Runtime>(
    app: &AppHandle<R>,
    size: Option<(f64, f64)>,
) -> Option<(f64, f64)> {
    let main = app.get_webview_window(MAIN_WINDOW)?;
    let scale = main.scale_factor().ok()?;
    let position = main.outer_position().ok()?.to_logical::<f64>(scale);
    let main_size = main.outer_size().ok()?.to_logical::<f64>(scale);
    // Tauri's default window size, for popups that don't ask for one.
    let (width, height) = size.unwrap_or((800.0, 600.0));
    Some((
        position.x + (main_size.width - width) / 2.0,
        position.y + (main_size.height - height) / 2.0,
    ))
}

/// Camera and microphone capture are only allowed on verified `https://`
/// Facebook and Messenger origins. Third-party sign-in popups, `about:blank`,
/// plain `http://`, IP literals, and lookalike hosts are denied.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn is_allowed_media_origin(raw: &str) -> bool {
    let Ok(url) = Url::parse(raw) else {
        return false;
    };
    if url.scheme() != "https" || url.port().is_some() {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    if host.is_empty() || host.starts_with('.') || host.ends_with('.') || host.contains("..") {
        return false;
    }
    host == "facebook.com"
        || host.ends_with(".facebook.com")
        || host == "messenger.com"
        || host.ends_with(".messenger.com")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn media_origin_allows_only_https_facebook_and_messenger() {
        for allowed in [
            "https://www.facebook.com/messages/",
            "https://www.facebook.com/groupcall/ROOM:1/?has_video=true",
            "https://facebook.com/",
            "https://web.facebook.com/messages/t/123",
            "https://www.messenger.com/t/123",
            "https://messenger.com/",
            "https://WWW.FACEBOOK.COM/messages/",
            "https://www.facebook.com:443/messages/",
        ] {
            assert!(
                is_allowed_media_origin(allowed),
                "expected allowed: {allowed}"
            );
        }

        for denied in [
            "",
            "not a url",
            "about:blank",
            "http://www.facebook.com/messages/",
            "http://www.messenger.com/",
            "file:///C:/Users/example/page.html",
            "data:text/html,hi",
            "blob:https://www.facebook.com/1234",
            "https://accounts.google.com/signin",
            "https://facebook.com.evil.com/messages/",
            "https://evilfacebook.com/messages/",
            "https://notmessenger.com/",
            "https://.facebook.com/messages/",
            "https://a..facebook.com/messages/",
            "https://www.facebook.com./messages/",
            "https://www.facebook.com:8443/messages/",
            "https://127.0.0.1:1234/",
            "https://[::1]/",
            "https://fbcdn.net/video",
            "https://l.facebook.com.example/l.php",
        ] {
            assert!(
                !is_allowed_media_origin(denied),
                "expected denied: {denied}"
            );
        }
    }

    #[test]
    fn settings_reopen_script_targets_section_when_requested() {
        assert_eq!(
            settings_reopen_script(None),
            "window.__messaRefreshSettings?.();"
        );
        assert_eq!(
            settings_reopen_script(Some("sec-about")),
            "window.__messaRefreshSettings?.(); window.__messaFocusSection?.(\"sec-about\");"
        );
    }

    #[test]
    fn colorref_packs_bgr_order() {
        assert_eq!(rgb_to_colorref((0x13, 0x15, 0x1c)), 0x001c_1513);
        assert_eq!(rgb_to_colorref((0xea, 0xed, 0xf4)), 0x00f4_edea);
        assert_eq!(rgb_to_colorref((255, 255, 255)), 0x00ff_ffff);
    }

    #[test]
    fn dark_detection_and_chrome_derivation() {
        let light = chrome_colors_for_caption((255, 255, 255));
        assert!(!light.dark);
        assert_eq!(light.text, (20, 22, 31));
        assert!(light.border.0 < 255 && light.border.0 > 200);

        let dark = chrome_colors_for_caption((28, 28, 29));
        assert!(dark.dark);
        assert_eq!(dark.text, (241, 243, 249));
        assert!(dark.border.0 > 28 && dark.border.0 < 80);

        let teams_light = chrome_colors_for_caption((235, 235, 235));
        assert!(!teams_light.dark);

        let zalo_dark = chrome_colors_for_caption((34, 38, 43));
        assert!(zalo_dark.dark);
    }
}
