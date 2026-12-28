//! Linux-specific WebKitGTK stability, crash recovery, and memory tuning.
//!
//! Pure state machines and filesystem helpers compile on all targets under
//! `#[cfg(test)]` so unit tests run on both Windows and Linux.

use std::path::PathBuf;
use std::time::{Duration, Instant};

use crate::i18n::{pick, Lang};

const CRASH_WINDOW: Duration = Duration::from_secs(30);
const MAX_AUTO_RELOADS: usize = 2;

const DEFAULT_GST_PLUGIN_DIRS: &[&str] = &[
    "/usr/lib/x86_64-linux-gnu/gstreamer-1.0",
    "/usr/lib/aarch64-linux-gnu/gstreamer-1.0",
    "/usr/lib/gstreamer-1.0",
    "/usr/lib64/gstreamer-1.0",
    "/usr/local/lib/gstreamer-1.0",
];

/// Decision returned by [`CrashGuard`] when a WebKit web process terminates abnormally.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CrashAction {
    AutoReload,
    ShowFallback,
}

/// Theme applied to the self-contained crash recovery page.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RecoveryTheme {
    Light,
    Dark,
    System,
}

/// Navigation action chosen when reloading a Linux Messenger webview.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReloadAction {
    Reload,
    LoadUri(String),
}

/// Bounded sliding-window crash tracker that allows brief automatic recovery
/// without entering an infinite reload loop.
#[derive(Debug, Default)]
pub struct CrashGuard {
    crashes: Vec<Instant>,
}

impl CrashGuard {
    pub fn record_crash(&mut self, now: Instant) -> CrashAction {
        self.crashes
            .retain(|&ts| now.saturating_duration_since(ts) <= CRASH_WINDOW);
        self.crashes.push(now);
        if self.crashes.len() <= MAX_AUTO_RELOADS {
            CrashAction::AutoReload
        } else {
            CrashAction::ShowFallback
        }
    }

    pub fn reset(&mut self) {
        self.crashes.clear();
    }
}

pub fn is_http_uri(uri: &str) -> bool {
    uri.starts_with("http://") || uri.starts_with("https://")
}

/// Per-window crash recovery state and monotonic timer generation counter.
#[derive(Debug, Default)]
pub struct WindowCrashState {
    pub guard: CrashGuard,
    pub process_dead: bool,
    pub showing_crash_page: bool,
    pub last_valid_uri: Option<String>,
    pub recovery_gen: u64,
}

impl WindowCrashState {
    pub fn on_http_load(&mut self, uri: &str, is_started: bool) {
        if self.showing_crash_page {
            self.guard.reset();
        }
        self.process_dead = false;
        self.showing_crash_page = false;
        self.last_valid_uri = Some(uri.to_owned());
        if is_started {
            self.recovery_gen = self.recovery_gen.wrapping_add(1);
        }
    }

    pub fn on_process_terminated(&mut self, now: Instant) -> (CrashAction, u64) {
        self.process_dead = true;
        self.recovery_gen = self.recovery_gen.wrapping_add(1);
        let action = self.guard.record_crash(now);
        if action == CrashAction::ShowFallback {
            self.showing_crash_page = true;
        }
        (action, self.recovery_gen)
    }

    pub fn begin_reload(
        &mut self,
        current_uri: &str,
        fallback_url: &str,
        reset_guard: bool,
    ) -> ReloadAction {
        self.recovery_gen = self.recovery_gen.wrapping_add(1);
        if reset_guard {
            self.guard.reset();
        }
        let was_crash_page = self.showing_crash_page;
        self.showing_crash_page = false;
        self.process_dead = false;

        if was_crash_page {
            ReloadAction::LoadUri(fallback_url.to_owned())
        } else if is_http_uri(current_uri) {
            ReloadAction::Reload
        } else {
            let target = self
                .last_valid_uri
                .as_deref()
                .filter(|u| is_http_uri(u))
                .unwrap_or(fallback_url);
            ReloadAction::LoadUri(target.to_owned())
        }
    }

    pub fn is_generation_current(&self, expected_gen: u64) -> bool {
        self.recovery_gen == expected_gen
    }
}

fn push_colon_paths(raw: &str, out: &mut Vec<PathBuf>) {
    for part in raw.split(':') {
        let trimmed = part.trim();
        if !trimmed.is_empty() {
            out.push(PathBuf::from(trimmed));
        }
    }
}

/// Resolves the directories GStreamer searches for plugins without loading libgstreamer.
pub fn gstreamer_plugin_search_dirs<F>(get_env: F) -> Vec<PathBuf>
where
    F: Fn(&str) -> Option<String>,
{
    let mut dirs = Vec::new();
    if let Some(v) = get_env("GST_PLUGIN_PATH_1_0") {
        push_colon_paths(&v, &mut dirs);
    }
    if let Some(v) = get_env("GST_PLUGIN_PATH") {
        push_colon_paths(&v, &mut dirs);
    }
    if let Some(sys) = get_env("GST_PLUGIN_SYSTEM_PATH_1_0") {
        push_colon_paths(&sys, &mut dirs);
    } else {
        dirs.extend(DEFAULT_GST_PLUGIN_DIRS.iter().map(PathBuf::from));
    }
    dirs
}

pub fn has_gstreamer_autodetect(dirs: &[PathBuf]) -> bool {
    dirs.iter()
        .any(|dir| dir.join("libgstautodetect.so").is_file())
}

/// Renders the self-contained recovery page shown after repeated renderer crashes.
pub fn crash_recovery_html(lang: Lang, theme: RecoveryTheme, reload_url: &str) -> String {
    let title = pick(
        lang,
        "Messenger stopped responding",
        "Messenger đã ngừng phản hồi",
    );
    let body = pick(
        lang,
        "The page closed unexpectedly. Reload to get back to your chats.",
        "Trang vừa đóng đột ngột. Tải lại để quay về các đoạn chat của bạn.",
    );
    let button = pick(lang, "Reload", "Tải lại");
    let hint = pick(
        lang,
        "You can also press Ctrl+R or F5.",
        "Bạn cũng có thể nhấn Ctrl+R hoặc F5.",
    );
    let theme_css = match theme {
        RecoveryTheme::Dark => {
            ":root {\n    color-scheme: dark;\n    --bg: #1c1e21;\n    --fg: #e4e6eb;\n    --muted: #b0b3b8;\n    --card: #242526;\n    --border: #3e4042;\n  }"
        }
        RecoveryTheme::Light => {
            ":root {\n    color-scheme: light;\n    --bg: #f0f2f5;\n    --fg: #1c1e21;\n    --muted: #65676b;\n    --card: #ffffff;\n    --border: #dadde1;\n  }"
        }
        RecoveryTheme::System => {
            ":root {\n    color-scheme: light dark;\n    --bg: #f0f2f5;\n    --fg: #1c1e21;\n    --muted: #65676b;\n    --card: #ffffff;\n    --border: #dadde1;\n  }\n  @media (prefers-color-scheme: dark) {\n    :root {\n      --bg: #1c1e21;\n      --fg: #e4e6eb;\n      --muted: #b0b3b8;\n      --card: #242526;\n      --border: #3e4042;\n    }\n  }"
        }
    };
    let safe_url = reload_url
        .replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");

    format!(
        r#"<!doctype html>
<html lang="{lang_code}">
<head>
<meta charset="utf-8">
<title>{title}</title>
<style>
  {theme_css}
  * {{ box-sizing: border-box; }}
  body {{
    margin: 0;
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--bg);
    color: var(--fg);
    font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    padding: 24px;
  }}
  .card {{
    max-width: 420px;
    width: 100%;
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 28px 24px;
    text-align: center;
  }}
  h1 {{ margin: 0 0 10px; font-size: 19px; font-weight: 600; }}
  p {{ margin: 0 0 20px; font-size: 14px; line-height: 1.5; color: var(--muted); }}
  .btn {{
    display: inline-block;
    padding: 10px 22px;
    border-radius: 8px;
    background: #0866ff;
    color: #ffffff;
    text-decoration: none;
    font-size: 14px;
    font-weight: 600;
  }}
  .btn:hover {{ background: #075ce6; }}
  .hint {{ margin: 16px 0 0; font-size: 12px; color: var(--muted); }}
</style>
</head>
<body>
  <main class="card">
    <h1>{title}</h1>
    <p>{body}</p>
    <a class="btn" href="{safe_url}">{button}</a>
    <p class="hint">{hint}</p>
  </main>
</body>
</html>"#,
        lang_code = if matches!(lang, Lang::Vi) { "vi" } else { "en" },
    )
}

#[cfg(target_os = "linux")]
mod platform {
    use std::collections::HashMap;
    use std::sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex, OnceLock,
    };
    use std::time::{Duration, Instant};

    use gtk::gdk::{keys, EventKey, ModifierType};
    use gtk::glib::{self, object::ObjectExt, Propagation};
    use gtk::prelude::WidgetExt;
    use tauri::{AppHandle, Manager, Runtime, Theme};
    use webkit2gtk::{
        CacheModel, LoadEvent, MemoryPressureSettings, SettingsExt, WebContextExt,
        WebProcessTerminationReason, WebView, WebViewExt, WebsiteDataManager,
        WebsiteDataManagerExtManual, WebsiteDataTypes,
    };

    use super::{
        crash_recovery_html, gstreamer_plugin_search_dirs, has_gstreamer_autodetect, is_http_uri,
        CrashAction, RecoveryTheme, ReloadAction, WindowCrashState,
    };
    use crate::{i18n, webview::messages_url};

    static WINDOW_STATES: OnceLock<Mutex<HashMap<String, Arc<Mutex<WindowCrashState>>>>> =
        OnceLock::new();

    fn window_state(label: &str) -> Arc<Mutex<WindowCrashState>> {
        let map = WINDOW_STATES.get_or_init(|| Mutex::new(HashMap::new()));
        let mut guard = map.lock().unwrap_or_else(|e| e.into_inner());
        Arc::clone(
            guard
                .entry(label.to_owned())
                .or_insert_with(|| Arc::new(Mutex::new(WindowCrashState::default()))),
        )
    }

    fn remove_window_state(label: &str) {
        if let Some(map) = WINDOW_STATES.get() {
            if let Ok(mut guard) = map.lock() {
                guard.remove(label);
            }
        }
    }

    fn reload_webview_inner(
        webview: &WebView,
        state: &Arc<Mutex<WindowCrashState>>,
        fallback_url: &str,
        reset_guard: bool,
    ) {
        let current_uri = webview.uri().map(|u| u.to_string()).unwrap_or_default();
        let action = {
            let mut s = state.lock().unwrap_or_else(|e| e.into_inner());
            s.begin_reload(&current_uri, fallback_url, reset_guard)
        };
        match action {
            ReloadAction::LoadUri(target) => webview.load_uri(&target),
            ReloadAction::Reload => webview.reload(),
        }
    }

    fn handle_reload_key(
        view: &WebView,
        state: &Arc<Mutex<WindowCrashState>>,
        fallback_url: &str,
        ev: &EventKey,
    ) -> Propagation {
        let mods = ev.state() & gtk::accelerator_get_default_mod_mask();
        let kv = ev.keyval();
        let is_ctrl_r = mods == ModifierType::CONTROL_MASK
            && matches!(kv, keys::constants::r | keys::constants::R);
        let is_f5 = mods.is_empty() && kv == keys::constants::F5;
        if !is_ctrl_r && !is_f5 {
            return Propagation::Proceed;
        }
        let needs_native = {
            let s = state.lock().unwrap_or_else(|e| e.into_inner());
            s.process_dead || s.showing_crash_page || !view.is_web_process_responsive()
        };
        if !needs_native {
            return Propagation::Proceed;
        }
        reload_webview_inner(view, state, fallback_url, true);
        Propagation::Stop
    }

    /// Checks for `libgstautodetect.so` without initializing GStreamer so missing
    /// `gst-plugins-good` is surfaced cleanly on stderr instead of aborting silently.
    pub fn check_gstreamer_runtime() {
        let dirs = gstreamer_plugin_search_dirs(|key| std::env::var(key).ok());
        if !has_gstreamer_autodetect(&dirs) {
            eprintln!(
                "[messa] warning: GStreamer autoaudiosink plugin (libgstautodetect.so) not found; \
                 install gst-plugins-good (or gstreamer1.0-plugins-good on Debian/Ubuntu) to \
                 prevent media playback crashes."
            );
        }
    }

    /// Applies bounded memory-pressure thresholds to WebKitGTK's network process
    /// before any webview is created.
    pub fn configure_network_process() {
        if !gtk::is_initialized_main_thread() {
            return;
        }
        let mut settings = MemoryPressureSettings::new();
        settings.set_memory_limit(192);
        // Strict threshold must be set before conservative threshold in WebKitGTK.
        settings.set_strict_threshold(0.75);
        settings.set_conservative_threshold(0.5);
        settings.set_kill_threshold(0.0);
        settings.set_poll_interval(30.0);
        WebsiteDataManager::set_memory_pressure_settings(&mut settings);
    }

    /// Configures a Messenger webview (main or popup) for lower memory retention,
    /// automatic bounded crash recovery, and native GTK Ctrl+R / F5 reload.
    pub fn configure_messenger_webview<R: Runtime>(window: &tauri::WebviewWindow<R>) {
        let label = window.label().to_owned();
        let state = window_state(&label);
        let app: AppHandle<R> = window.app_handle().clone();
        let fallback_url = messages_url().to_string();

        let win_handle = window.clone();
        let state_for_wv = Arc::clone(&state);
        let label_for_wv = label.clone();

        let _ = window.with_webview(move |platform_wv| {
            let wv = platform_wv.inner();

            if let Some(ctx) = wv.context() {
                ctx.set_cache_model(CacheModel::DocumentBrowser);
            }
            if let Some(settings) = WebViewExt::settings(&wv) {
                settings.set_enable_page_cache(false);
                settings.set_enable_webrtc(true);
                settings.set_enable_media_stream(true);
            }

            // Track healthy loads, last valid Messenger URL, and fallback exits.
            let load_state = Arc::clone(&state_for_wv);
            wv.connect_load_changed(move |view, event| {
                let is_started = matches!(event, LoadEvent::Started);
                if is_started || matches!(event, LoadEvent::Committed) {
                    if let Some(uri) = view.uri() {
                        let uri_str = uri.as_str();
                        if is_http_uri(uri_str) {
                            let mut s = load_state.lock().unwrap_or_else(|e| e.into_inner());
                            s.on_http_load(uri_str, is_started);
                        }
                    }
                }
            });

            // Bounded automatic recovery when WebKitWebProcess crashes or OOMs.
            let crash_state = Arc::clone(&state_for_wv);
            let crash_label = label_for_wv.clone();
            let crash_fallback = fallback_url.clone();
            let crash_app = app.clone();
            let crash_win = win_handle.clone();
            wv.connect_web_process_terminated(move |view, reason| {
                if matches!(reason, WebProcessTerminationReason::TerminatedByApi) {
                    return;
                }
                eprintln!("[messa] webview {crash_label} web process terminated ({reason:?})");
                let (action, expected_gen) = {
                    let mut s = crash_state.lock().unwrap_or_else(|e| e.into_inner());
                    s.on_process_terminated(Instant::now())
                };
                let weak_wv = view.downgrade();
                let st = Arc::clone(&crash_state);
                let url = crash_fallback.clone();
                match action {
                    CrashAction::AutoReload => {
                        glib::timeout_add_local_once(Duration::from_millis(150), move || {
                            let current = st
                                .lock()
                                .unwrap_or_else(|e| e.into_inner())
                                .is_generation_current(expected_gen);
                            if !current {
                                return;
                            }
                            if let Some(wv) = weak_wv.upgrade() {
                                reload_webview_inner(&wv, &st, &url, false);
                            }
                        });
                    }
                    CrashAction::ShowFallback => {
                        let lang = i18n::current(&crash_app);
                        let resolved = crate::settings::messenger_theme(
                            crate::settings::current(&crash_app)
                                .messenger_dark_mode
                                .as_deref(),
                        )
                        .or_else(|| crash_win.theme().ok());
                        let theme = match resolved {
                            Some(Theme::Dark) => RecoveryTheme::Dark,
                            Some(Theme::Light) => RecoveryTheme::Light,
                            _ => RecoveryTheme::System,
                        };
                        let html = crash_recovery_html(lang, theme, &url);
                        glib::timeout_add_local_once(Duration::from_millis(50), move || {
                            let current = st
                                .lock()
                                .unwrap_or_else(|e| e.into_inner())
                                .is_generation_current(expected_gen);
                            if !current {
                                return;
                            }
                            if let Some(wv) = weak_wv.upgrade() {
                                wv.load_html(&html, None);
                            }
                        });
                    }
                }
            });

            // Native GTK Ctrl+R / F5 handler attached to both the WebView (runs before
            // WebKitGTK's default handler) and the outer GtkApplicationWindow (catches
            // key presses if focus lands on the window frame after a crash).
            let wv_key_state = Arc::clone(&state_for_wv);
            let wv_key_fallback = fallback_url.clone();
            wv.connect_key_press_event(move |view, ev| {
                handle_reload_key(view, &wv_key_state, &wv_key_fallback, ev)
            });

            if let Ok(gtk_win) = win_handle.gtk_window() {
                let weak_wv = wv.downgrade();
                let win_key_state = Arc::clone(&state_for_wv);
                let win_key_fallback = fallback_url.clone();
                gtk_win.connect_key_press_event(move |_, ev| {
                    let Some(view) = weak_wv.upgrade() else {
                        return Propagation::Proceed;
                    };
                    handle_reload_key(&view, &win_key_state, &win_key_fallback, ev)
                });

                let cleanup_label = label_for_wv.clone();
                gtk_win.connect_destroy(move |_| {
                    remove_window_state(&cleanup_label);
                });
            }
        });
    }

    /// Trims unnecessary features on the local Settings webview and ensures its
    /// dedicated WebKitWebProcess exits cleanly when the window closes.
    pub fn configure_settings_webview<R: Runtime>(window: &tauri::WebviewWindow<R>) {
        let _ = window.with_webview(move |platform_wv| {
            let wv = platform_wv.inner();
            if let Some(settings) = WebViewExt::settings(&wv) {
                settings.set_enable_webgl(false);
                settings.set_enable_webaudio(false);
                settings.set_enable_media(false);
                settings.set_enable_mediasource(false);
                settings.set_enable_page_cache(false);
            }
        });
        let win = window.clone();
        window.on_window_event(move |event| {
            if matches!(event, tauri::WindowEvent::CloseRequested { .. }) {
                let _ = win.with_webview(|platform_wv| {
                    platform_wv.inner().terminate_web_process();
                });
            }
        });
    }

    /// Reloads a Linux window from the tray menu, resetting crash-loop backoff
    /// and recovering cleanly from the crash fallback page.
    pub fn reload_window<R: Runtime>(window: &tauri::WebviewWindow<R>) {
        let state = window_state(window.label());
        let fallback_url = messages_url().to_string();
        let _ = window.with_webview(move |platform_wv| {
            reload_webview_inner(&platform_wv.inner(), &state, &fallback_url, true);
        });
    }

    /// Clears WebKitGTK's in-memory decoded cache (leaving disk cache, cookies,
    /// and IndexedDB intact) and trims the host glibc heap when hidden to tray.
    pub fn trim_hidden_memory<R: Runtime>(
        window: &tauri::WebviewWindow<R>,
        expected_gen: Option<u64>,
        gen_counter: &'static AtomicU64,
    ) {
        let _ = window.with_webview(move |platform_wv| {
            if let Some(expected) = expected_gen {
                if gen_counter.load(Ordering::Relaxed) != expected {
                    return;
                }
            }
            let wv = platform_wv.inner();
            if let Some(ctx) = wv.context() {
                if let Some(dm) = ctx.website_data_manager() {
                    dm.clear(
                        WebsiteDataTypes::MEMORY_CACHE,
                        glib::TimeSpan::from_seconds(0),
                        None::<&gtk::gio::Cancellable>,
                        |_| {},
                    );
                }
            }
            trim_heap();
        });
    }

    /// Returns free glibc heap pages to the OS after large temporary allocations.
    pub fn trim_heap() {
        #[cfg(target_env = "gnu")]
        unsafe {
            libc::malloc_trim(0);
        }
    }
}

#[cfg(target_os = "linux")]
pub use platform::{
    check_gstreamer_runtime, configure_messenger_webview, configure_network_process,
    configure_settings_webview, reload_window, trim_heap, trim_hidden_memory,
};

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn crash_guard_allows_two_auto_reloads_then_shows_fallback() {
        let mut guard = CrashGuard::default();
        let t0 = Instant::now();
        assert_eq!(guard.record_crash(t0), CrashAction::AutoReload);
        assert_eq!(
            guard.record_crash(t0 + Duration::from_secs(5)),
            CrashAction::AutoReload
        );
        assert_eq!(
            guard.record_crash(t0 + Duration::from_secs(10)),
            CrashAction::ShowFallback
        );
    }

    #[test]
    fn crash_guard_expires_old_crashes_outside_window() {
        let mut guard = CrashGuard::default();
        let t0 = Instant::now();
        assert_eq!(guard.record_crash(t0), CrashAction::AutoReload);
        assert_eq!(
            guard.record_crash(t0 + Duration::from_secs(2)),
            CrashAction::AutoReload
        );
        // After 31 s, both earlier crashes have aged out of the 30 s window.
        assert_eq!(
            guard.record_crash(t0 + Duration::from_secs(31)),
            CrashAction::AutoReload
        );
    }

    #[test]
    fn crash_guard_reset_restores_auto_reload_budget() {
        let mut guard = CrashGuard::default();
        let t0 = Instant::now();
        guard.record_crash(t0);
        guard.record_crash(t0 + Duration::from_secs(1));
        assert_eq!(
            guard.record_crash(t0 + Duration::from_secs(2)),
            CrashAction::ShowFallback
        );
        guard.reset();
        assert_eq!(
            guard.record_crash(t0 + Duration::from_secs(3)),
            CrashAction::AutoReload
        );
    }

    #[test]
    fn window_crash_state_resets_guard_when_leaving_fallback_via_http_load() {
        let mut state = WindowCrashState::default();
        let t0 = Instant::now();
        state.on_process_terminated(t0);
        state.on_process_terminated(t0 + Duration::from_secs(1));
        let (action, _) = state.on_process_terminated(t0 + Duration::from_secs(2));
        assert_eq!(action, CrashAction::ShowFallback);
        assert!(state.showing_crash_page);

        // Clicking the HTML Reload link starts an http(s) navigation and resets the budget.
        state.on_http_load("https://www.facebook.com/messages/", true);
        assert!(!state.showing_crash_page);
        assert!(!state.process_dead);

        let (next_action, _) = state.on_process_terminated(t0 + Duration::from_secs(3));
        assert_eq!(next_action, CrashAction::AutoReload);
    }

    #[test]
    fn window_crash_state_invalidates_stale_timers_and_escapes_fallback_to_fallback_url() {
        let mut state = WindowCrashState::default();
        let t0 = Instant::now();
        state.on_http_load("https://www.facebook.com/messages/t/12345", true);

        // Crash #1 schedules an auto-reload at gen_1; a manual reload bumps generation
        // so the pending 150 ms timer sees a stale generation and bails out.
        let (action1, gen1) = state.on_process_terminated(t0);
        assert_eq!(action1, CrashAction::AutoReload);
        assert!(state.is_generation_current(gen1));
        let reload_normal = state.begin_reload(
            "https://www.facebook.com/messages/t/12345",
            "https://www.facebook.com/messages/",
            false,
        );
        assert_eq!(reload_normal, ReloadAction::Reload);
        assert!(!state.is_generation_current(gen1));

        // After reaching fallback, reloading always escapes to fallback_url instead of
        // re-entering a potentially crash-looping thread URL.
        state.on_process_terminated(t0 + Duration::from_secs(1));
        let (action3, gen3) = state.on_process_terminated(t0 + Duration::from_secs(2));
        assert_eq!(action3, CrashAction::ShowFallback);
        assert!(state.is_generation_current(gen3));

        let escape = state.begin_reload("about:blank", "https://www.facebook.com/messages/", true);
        assert_eq!(
            escape,
            ReloadAction::LoadUri("https://www.facebook.com/messages/".to_owned())
        );
        assert!(!state.is_generation_current(gen3));
        assert!(!state.showing_crash_page);
    }

    #[test]
    fn gstreamer_search_dirs_honors_env_overrides_and_colon_paths() {
        let dirs = gstreamer_plugin_search_dirs(|key| match key {
            "GST_PLUGIN_PATH_1_0" => Some("/opt/gst1:/opt/gst2:".to_owned()),
            "GST_PLUGIN_PATH" => Some(" /custom/gst ".to_owned()),
            "GST_PLUGIN_SYSTEM_PATH_1_0" => Some("/sys/a:/sys/b".to_owned()),
            _ => None,
        });
        assert_eq!(
            dirs,
            vec![
                PathBuf::from("/opt/gst1"),
                PathBuf::from("/opt/gst2"),
                PathBuf::from("/custom/gst"),
                PathBuf::from("/sys/a"),
                PathBuf::from("/sys/b"),
            ]
        );
    }

    #[test]
    fn gstreamer_search_dirs_falls_back_to_default_system_dirs() {
        let dirs = gstreamer_plugin_search_dirs(|_| None);
        assert!(dirs.contains(&PathBuf::from("/usr/lib/x86_64-linux-gnu/gstreamer-1.0")));
        assert!(dirs.contains(&PathBuf::from("/usr/lib/gstreamer-1.0")));
    }

    #[test]
    fn gstreamer_autodetect_detects_present_and_missing_plugin() {
        let base = std::env::temp_dir().join(format!("messa-gst-test-{}", std::process::id()));
        let empty = base.join("empty");
        let with_plugin = base.join("with_plugin");
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&empty).unwrap();
        fs::create_dir_all(&with_plugin).unwrap();

        assert!(!has_gstreamer_autodetect(std::slice::from_ref(&empty)));

        fs::write(with_plugin.join("libgstautodetect.so"), b"").unwrap();
        assert!(has_gstreamer_autodetect(&[empty, with_plugin]));

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn crash_recovery_html_renders_themes_languages_and_escapes_url() {
        let dark = crash_recovery_html(
            Lang::En,
            RecoveryTheme::Dark,
            "https://www.facebook.com/messages/?a=1&b=\"2\"",
        );
        assert!(dark.contains("Messenger stopped responding"));
        assert!(dark.contains("Ctrl+R"));
        assert!(dark.contains("https://www.facebook.com/messages/?a=1&amp;b=&quot;2&quot;"));
        assert!(dark.contains("color-scheme: dark;"));
        assert!(!dark.contains("prefers-color-scheme: dark"));

        let light = crash_recovery_html(
            Lang::Vi,
            RecoveryTheme::Light,
            "https://www.facebook.com/messages/",
        );
        assert!(light.contains("Messenger đã ngừng phản hồi"));
        assert!(light.contains("Tải lại"));
        assert!(light.contains("color-scheme: light;"));
        assert!(!light.contains("prefers-color-scheme: dark"));

        let system = crash_recovery_html(
            Lang::En,
            RecoveryTheme::System,
            "https://www.facebook.com/messages/",
        );
        assert!(system.contains("color-scheme: light dark;"));
        assert!(system.contains("@media (prefers-color-scheme: dark)"));
    }
}
