// Messa: an unofficial desktop shell for Messenger on the web.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod badge;
mod downloads;
mod fonts;
mod i18n;
mod icon;
mod links;
#[cfg(any(target_os = "linux", test))]
mod linux;
mod menu;
mod notify;
mod og_preview;
mod preflight;
#[cfg(debug_assertions)]
mod probe;
mod recover;
mod settings;
#[cfg(debug_assertions)]
mod test_env;
mod themes;
mod update;
mod webview;
#[cfg(windows)]
mod webview2;

use tauri::{AppHandle, Manager, Runtime, WindowEvent};
use tauri_plugin_window_state::StateFlags;

pub const MAIN_WINDOW: &str = "main";

/// Passed by the login item, so Messa can start hidden when the user asked.
pub const AUTOSTART_ARG: &str = "--autostart";

/// Keep Tauri's Tokio runtime bounded: native async work is light I/O and
/// timers, so scaling worker threads with CPU count only adds idle stacks.
fn init_async_runtime() {
    static ASYNC_RUNTIME: std::sync::OnceLock<tokio::runtime::Runtime> = std::sync::OnceLock::new();
    let mut initialized = false;
    let runtime = ASYNC_RUNTIME.get_or_init(|| {
        initialized = true;
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(4)
            .max_blocking_threads(12)
            .enable_all()
            .build()
            .expect("failed to build Tokio runtime")
    });
    if initialized {
        tauri::async_runtime::set(runtime.handle().clone());
    }
}

fn main() {
    // Without WebView2 no window can open (Windows).
    #[cfg(windows)]
    if !webview2::check() {
        return;
    }
    init_async_runtime();
    // Validate synthetic test environment BEFORE any Tauri plugin initializes
    // so invalid/partial overrides can never fall through to the live profile.
    #[cfg(debug_assertions)]
    let test_env = test_env::init_from_env();
    #[cfg(debug_assertions)]
    let synthetic = test_env.is_some();
    #[cfg(not(debug_assertions))]
    let synthetic = false;

    #[cfg(debug_assertions)]
    let probe_profile = if !synthetic {
        probe::init_probe_profile()
    } else {
        None
    };
    #[cfg(not(debug_assertions))]
    let probe_profile: Option<&std::path::PathBuf> = None;

    // Before creating Tauri or acquiring the single-instance mutex, fail fast
    // if another Messa instance already holds it during legacy shared-profile
    // probe runs. Dedicated `MESSA_PROBE_PROFILE` runs are isolated from the
    // user's interactive release instance.
    #[cfg(debug_assertions)]
    let probe_mode = probe::is_probe_mode();
    #[cfg(not(debug_assertions))]
    let probe_mode = false;
    #[cfg(debug_assertions)]
    if probe_mode && !synthetic && probe_profile.is_none() {
        probe::preflight_single_instance();
    }
    let mut builder = tauri::Builder::default();
    if !synthetic {
        if probe_profile.is_none() {
            builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
                show_main_window(app)
            }));
        }
        builder = builder.plugin(
            tauri_plugin_window_state::Builder::default()
                // Closing only hides the window, so never restore it hidden.
                .with_state_flags(StateFlags::all() & !StateFlags::VISIBLE)
                // Not popups: they open centred on Messa's window anyway. On
                // Windows restoring one froze Messa. A popup is built on the
                // main thread, inside WebView2's new-window callback, and this
                // plugin moved it while Tauri held its plugin lock; the move's
                // own window events then waited for that lock forever. Labels
                // start again at popup-1 each run, so every call after the
                // first one closed hung.
                .with_filter(move |label| !probe_mode && !label.starts_with(webview::POPUP_PREFIX))
                .build(),
        );
    }
    #[cfg_attr(not(debug_assertions), allow(unused_mut))]
    let mut context = tauri::generate_context!();
    #[cfg(debug_assertions)]
    if let Some(profile) = test_env.map(|env| &env.profile).or(probe_profile) {
        context.config_mut().app.app_directories_override = Some(
            tauri::utils::config::AppDirectoriesOverride::Root(profile.clone()),
        );
    }
    builder
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .app_name("Messa")
                .arg(AUTOSTART_ARG)
                .build(),
        )
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            notify::notify,
            notify::test_notification,
            badge::set_unread_count,
            downloads::show_download,
            settings::get_settings,
            settings::update_settings,
            settings::sync_messenger_prefs,
            settings::set_pane_widths,
            settings::set_sidebar_collapsed,
            settings::set_privacy_toggle,
            settings::set_quick_toggles,
            settings::set_dnd_resume,
            settings::set_shortcut_bindings,
            settings::get_pinned_chats,
            settings::set_pinned_chats,
            settings::set_messenger_pref,
            settings::open_messenger_preferences,
            webview::open_settings,
            webview::close_settings,
            webview::set_window_chrome,
            webview::open_messages,
            preflight::check_connection,
            og_preview::fetch_og_preview,
            themes::list_themes,
            themes::add_theme,
            themes::remove_theme,
            fonts::list_fonts,
            fonts::add_font,
            fonts::remove_font,
            icon::choose_app_icon,
            icon::reset_app_icon,
            menu::menu_shortcut,
            recover::restart_for_stuck_chats,
            update::get_update_status,
            update::check_for_updates,
            update::install_update,
        ])
        .on_menu_event(menu::handle)
        .setup(move |app| {
            let handle = app.handle();
            let settings = settings::init(handle);
            #[cfg(windows)]
            let mut boot_icon = icon::prepare_boot(handle, &settings, notify::has_app_id(handle));
            #[cfg(windows)]
            notify::register_app_id(handle, settings.app_name(), &mut boot_icon);
            #[cfg(target_os = "linux")]
            {
                linux::check_gstreamer_runtime();
                linux::configure_network_process();
            }
            #[cfg(debug_assertions)]
            if let Some(env) = test_env::active() {
                handle.add_capability(env.capability_json())?;
            }
            handle.set_theme(settings::messenger_theme(
                settings.messenger_dark_mode.as_deref(),
            ));
            webview::create_main_window(handle, &settings)?;
            settings::schedule_dnd_resume_on_boot(handle, settings.dnd_resume.clone());
            menu::install(handle)?;
            #[cfg(windows)]
            icon::apply_boot(handle, boot_icon);
            #[cfg(not(windows))]
            if icon::has_override(&settings) {
                icon::apply(handle);
            }
            notify::route_clicks(handle)?;
            if !synthetic && !probe_mode && probe_profile.is_none() {
                update::check_in_background(handle);
            }
            #[cfg(debug_assertions)]
            probe::run(handle.clone());
            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                if window.label() == webview::SETTINGS_WINDOW {
                    #[cfg(windows)]
                    {
                        api.prevent_close();
                        if let Some(settings_win) = window
                            .app_handle()
                            .get_webview_window(webview::SETTINGS_WINDOW)
                        {
                            webview::hide_and_suspend_settings(&settings_win);
                        } else {
                            webview::focus_main_after_settings_close(window.app_handle());
                        }
                    }
                    #[cfg(not(windows))]
                    {
                        let _ = api;
                        webview::focus_main_after_settings_close(window.app_handle());
                    }
                    return;
                }
                if window.label() != MAIN_WINDOW {
                    return;
                }
                if settings::current(window.app_handle()).close_to_tray {
                    // Keep running in the tray so messages keep arriving.
                    api.prevent_close();
                    let _ = window.hide();
                    webview::schedule_low_memory_if_hidden(window.app_handle());
                } else {
                    window.app_handle().exit(0);
                }
            }
            WindowEvent::ScaleFactorChanged { .. } => {
                #[cfg(windows)]
                {
                    icon::refresh_window_icons(window);
                    if window.label() == MAIN_WINDOW {
                        if let Some(main) = window.app_handle().get_webview_window(MAIN_WINDOW) {
                            badge::reapply(&main);
                        }
                    }
                }
            }
            WindowEvent::Destroyed => {
                #[cfg(windows)]
                icon::release_window_icons(window);
                if window.label() == webview::SETTINGS_WINDOW {
                    webview::focus_main_after_settings_close(window.app_handle());
                } else if window.label().starts_with(webview::POPUP_PREFIX) {
                    let app = window.app_handle();
                    let main_hidden = app
                        .get_webview_window(MAIN_WINDOW)
                        .is_some_and(|main| !main.is_visible().unwrap_or(true));
                    if main_hidden {
                        webview::schedule_low_memory_if_hidden(app);
                    }
                }
            }
            WindowEvent::ThemeChanged(_) if window.label() == webview::SETTINGS_WINDOW => {
                #[cfg(windows)]
                webview::apply_settings_chrome(window);
            }
            WindowEvent::ThemeChanged(_)
                if window.label() == MAIN_WINDOW
                    || window.label().starts_with(webview::POPUP_PREFIX) =>
            {
                #[cfg(windows)]
                webview::apply_default_window_chrome(window);
            }
            _ => {}
        })
        .build(context)
        .expect("failed to build Messa")
        .run(|_, _| {});
}

pub fn show_main_window<R: Runtime>(app: &AppHandle<R>) {
    webview::restore_normal_memory(app);
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.unminimize();
        let _ = window.show();
        #[cfg(windows)]
        badge::reapply(&window);
        let _ = window.set_focus();
    }
}
