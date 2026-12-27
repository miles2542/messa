use std::{
    collections::{BTreeMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Condvar, Mutex, OnceLock,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime, Theme, WebviewWindow};
use tauri_plugin_autostart::ManagerExt;

use crate::{
    badge,
    i18n::{self, pick, Lang},
    icon, menu, themes,
    webview::{self, SETTINGS_WINDOW},
    MAIN_WINDOW,
};

/// Messa's own preferences. Account settings (active status, sounds, dark
/// mode) stay in Facebook's Preferences, which sync with the phone app.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    /// When launched at login, stay in the tray instead of opening the window.
    pub start_hidden: bool,
    pub notifications: bool,
    /// Show the sender and text; otherwise just "New message".
    pub notification_preview: bool,
    pub badge: bool,
    /// Style of the Windows taskbar unread badge: "number" or "dot".
    #[serde(default = "default_badge_style")]
    pub badge_style: String,
    /// Closing the window keeps Messa running; otherwise it quits.
    pub close_to_tray: bool,
    pub zoom: f64,
    /// Don't let people see that you're typing.
    pub block_typing: bool,
    /// Show initials in place of people's pictures.
    pub hide_avatars: bool,
    /// Mask message text, names and media, for screenshots and screen sharing.
    pub redact_mode: bool,
    /// Fields check spelling. It knows only the system's languages: on a
    /// Windows set up in English nearly every Vietnamese word is underlined.
    pub spell_check: bool,
    /// Messenger's dark mode as last reported (ENABLED, DISABLED, USE_SYSTEM),
    /// so Messa starts in the right colours before the page has loaded.
    pub messenger_dark_mode: Option<String>,
    /// The chosen theme (see themes.rs); none shows Messenger as it is.
    pub theme: Option<String>,
    /// The app's icon shows the theme's (see icon.rs).
    pub theme_icon: bool,
    /// The name on Messa's windows, tray and notifications; none is "Messa".
    pub app_name: Option<String>,
    /// The font Messenger's text is set in, over the theme's; none keeps
    /// Facebook's (or the theme's). Several can be given, comma-separated.
    pub font: Option<String>,
    /// A picture chosen in Settings is the app's icon (see icon.rs).
    pub custom_icon: bool,
    /// Widths the panes were dragged to; none keeps Facebook's.
    pub pane_widths: PaneWidths,
    /// Show pinned chats at the top of the inbox list (opt-in, off by default).
    pub show_pinned_chats: bool,
    /// Per-account local pinned-chat overrides (numeric thread IDs only),
    /// merged in the page with Messenger's server-synced mobile pins.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub pinned_chats: BTreeMap<String, AccountPinnedChats>,
    /// Messa's own language, "en" or "vi"; none follows the system (i18n.rs).
    pub language: Option<String>,
    /// Messa's own motion preference, "on" (always animate) or "off" (always
    /// reduce); none follows the system's reduced-motion setting.
    pub motion: Option<String>,
    /// How the left chat list collapses: none hides it completely, "rail" keeps
    /// a slim avatar strip, "peek" reveals the avatar strip on left-edge hover.
    pub sidebar_collapse_mode: Option<String>,
    /// Whether the left chat list is currently collapsed (persisted by the page
    /// via `set_sidebar_collapsed`, not edited in the Settings window).
    pub sidebar_collapsed: bool,
    /// Hide the sidebar collapse button in the chat header; shortcuts still work.
    pub hide_sidebar_toggle: bool,
    /// Hold-Ctrl delay in milliseconds before 1–9 chat shortcut badges appear.
    /// `None` uses the default (140 ms); `Some(0)` disables badges.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shortcut_hint_delay_ms: Option<u32>,
    /// User-customized keyboard shortcut overrides (`action-id` -> canonical chord,
    /// or `""` when explicitly unbound). Empty means all defaults.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub shortcut_bindings: BTreeMap<String, String>,
    /// User-selected quick toggles shown in the account menu. `None` uses the
    /// default set (`redactMode`, `soundsOn`, `dnd`, `darkMode`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quick_toggles: Option<Vec<String>>,
    /// Scheduled return-to-DND timer set when the user temporarily pauses Do Not
    /// Disturb from the account menu.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dnd_resume: Option<DndResume>,
    /// Enable keyboard formatting shortcuts in the message composer.
    pub composer_formatting: bool,
    /// Formatting symbols that auto-wrap highlighted text in the composer.
    pub composer_auto_wrap_symbols: Vec<String>,
    /// Custom accent color settings for the default Messenger theme.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stock_accent: Option<StockAccentSettings>,
}

/// Custom accent color configuration for the stock Messenger theme.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct StockAccentSettings {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_hex: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tint_intensity: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bubble_scope: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub apply_to_messa_menus: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub apply_to_settings: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub buttons_icons_hex: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub links_highlights_hex: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bubbles_hex: Option<String>,
}

/// In CSS pixels. Set by the page (set_pane_widths), not the Settings window.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PaneWidths {
    /// The chat list.
    pub list: Option<u32>,
    /// The chat's details, beside the messages.
    pub details: Option<u32>,
}

/// Local pinned-chat overrides for one Facebook account (set_pinned_chats).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AccountPinnedChats {
    /// Locally pinned thread IDs (this device only).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub pinned: Vec<String>,
    /// Server-pinned thread IDs hidden locally on this device.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub hidden: Vec<String>,
    /// Custom display order when pinned chats were reordered on this device.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub order: Vec<String>,
}

/// Account-tagged response for `get_pinned_chats` so the page can distinguish
/// an unavailable session cookie from genuinely empty saved pins.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum PinnedChatsResponse {
    Ok {
        account: String,
        chats: AccountPinnedChats,
    },
    Unavailable,
}

const MAX_PINNED_CHATS: usize = 50;
const MAX_PINNED_ORDER: usize = 100;
const MAX_PINNED_ACCOUNTS: usize = 10;
const MAX_SHORTCUT_BINDINGS: usize = 64;
const MAX_SHORTCUT_HINT_DELAY_MS: u32 = 1000;

pub fn sanitize_shortcut_hint_delay_ms(value: Option<u32>) -> Option<u32> {
    value.map(|ms| ms.min(MAX_SHORTCUT_HINT_DELAY_MS))
}

/// Narrowly scoped boolean settings modifiable by the main Messenger webview
/// via `set_privacy_toggle` (without exposing `get_settings`/`update_settings`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PrivacyToggleKey {
    RedactMode,
    BlockTyping,
    HideAvatars,
    Notifications,
}

/// Persisted timer for temporarily pausing Do Not Disturb and automatically
/// turning it back on once `resume_at_ms` arrives.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DndResume {
    pub resume_at_ms: u64,
    /// `-1` restores indefinite DND; `> 0` restores a Unix seconds deadline.
    pub restore_mute_until: i64,
}

const ALLOWED_QUICK_TOGGLES: &[&str] = &[
    "redactMode",
    "soundsOn",
    "dnd",
    "darkMode",
    "blockTyping",
    "hideAvatars",
    "notifications",
];

const ALLOWED_AUTO_WRAP_SYMBOLS: &[&str] = &["`", "*", "_", "~"];

fn default_composer_auto_wrap_symbols() -> Vec<String> {
    ALLOWED_AUTO_WRAP_SYMBOLS
        .iter()
        .map(|s| (*s).to_string())
        .collect()
}

fn sanitize_composer_auto_wrap_symbols(symbols: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for sym in symbols {
        if ALLOWED_AUTO_WRAP_SYMBOLS.contains(&sym.as_str()) && seen.insert(sym.clone()) {
            out.push(sym);
        }
    }
    out
}

fn sanitize_hex_color(raw: Option<String>) -> Option<String> {
    let trimmed = raw?.trim().to_string();
    let hex = trimmed.strip_prefix('#').unwrap_or(&trimmed);
    if !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    match hex.len() {
        3 => {
            let mut out = String::with_capacity(7);
            out.push('#');
            for ch in hex.chars() {
                let lower = ch.to_ascii_lowercase();
                out.push(lower);
                out.push(lower);
            }
            Some(out)
        }
        6 => Some(format!("#{}", hex.to_ascii_lowercase())),
        _ => None,
    }
}

pub fn sanitize_stock_accent(accent: Option<StockAccentSettings>) -> Option<StockAccentSettings> {
    let raw = accent?;
    let cleaned = StockAccentSettings {
        base_hex: sanitize_hex_color(raw.base_hex),
        tint_intensity: match raw.tint_intensity.as_deref().map(str::trim) {
            Some("subtle") => Some("subtle".into()),
            Some("vivid") => Some("vivid".into()),
            _ => None,
        },
        bubble_scope: match raw.bubble_scope.as_deref().map(str::trim) {
            Some("all-chats") => Some("all-chats".into()),
            Some("off") => Some("off".into()),
            _ => None,
        },
        apply_to_messa_menus: match raw.apply_to_messa_menus {
            Some(false) => Some(false),
            _ => None,
        },
        apply_to_settings: match raw.apply_to_settings {
            Some(true) => Some(true),
            _ => None,
        },
        buttons_icons_hex: sanitize_hex_color(raw.buttons_icons_hex),
        links_highlights_hex: sanitize_hex_color(raw.links_highlights_hex),
        bubbles_hex: sanitize_hex_color(raw.bubbles_hex),
    };
    (cleaned != StockAccentSettings::default()).then_some(cleaned)
}

fn sanitize_quick_toggles(toggles: Option<Vec<String>>) -> Option<Vec<String>> {
    let raw = toggles?;
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for id in raw {
        let trimmed = id.trim();
        if ALLOWED_QUICK_TOGGLES.contains(&trimmed) && seen.insert(trimmed.to_string()) {
            out.push(trimmed.to_string());
        }
    }
    (!out.is_empty()).then_some(out)
}

fn sanitize_dnd_resume(resume: Option<DndResume>) -> Option<DndResume> {
    let entry = resume?;
    if entry.resume_at_ms == 0 {
        return None;
    }
    if entry.restore_mute_until != -1 && entry.restore_mute_until <= 0 {
        return None;
    }
    Some(entry)
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis().min(u64::MAX as u128) as u64)
}

/// Computes the `muteFor` milliseconds argument when a DND pause expires:
/// `-1` for indefinite, remaining ms if the original timed mute is still in
/// the future, or `None` if the original timed mute already elapsed.
fn dnd_resume_mute_ms(resume: &DndResume, now_ms: u64) -> Option<i64> {
    if resume.restore_mute_until < 0 {
        return Some(-1);
    }
    let target_ms = (resume.restore_mute_until as i128).saturating_mul(1000);
    let remaining = target_ms - (now_ms as i128);
    if remaining >= 15_000 {
        Some(remaining.min(i64::MAX as i128) as i64)
    } else {
        None
    }
}

fn dnd_resume_signal() -> &'static (Mutex<u64>, Condvar) {
    static SIGNAL: OnceLock<(Mutex<u64>, Condvar)> = OnceLock::new();
    SIGNAL.get_or_init(|| (Mutex::new(0), Condvar::new()))
}

/// Arms (or cancels when `None`) the background thread that automatically turns
/// Do Not Disturb back on when a temporary pause ends. Waits in <=60s wall-clock
/// chunks on a Condvar so cancellation is immediate and Windows sleep/wake does
/// not strand the timer.
pub fn schedule_dnd_resume<R: Runtime>(app: &AppHandle<R>, resume: Option<DndResume>) {
    let (lock, cvar) = dnd_resume_signal();
    let seq = {
        let mut guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        *guard = guard.wrapping_add(1);
        cvar.notify_all();
        *guard
    };
    let Some(target) = resume else {
        return;
    };
    let app = app.clone();
    std::thread::spawn(move || {
        let (lock, cvar) = dnd_resume_signal();
        loop {
            let now = now_epoch_ms();
            if now >= target.resume_at_ms {
                break;
            }
            let wait_ms = (target.resume_at_ms - now).min(60_000);
            let guard = lock.lock().unwrap_or_else(|e| e.into_inner());
            if *guard != seq {
                return;
            }
            let (guard, _) = cvar
                .wait_timeout(guard, Duration::from_millis(wait_ms))
                .unwrap_or_else(|e| e.into_inner());
            if *guard != seq {
                return;
            }
        }
        {
            let guard = lock.lock().unwrap_or_else(|e| e.into_inner());
            if *guard != seq {
                return;
            }
        }
        if current(&app).dnd_resume.as_ref() != Some(&target) {
            return;
        }
        let now = now_epoch_ms();
        let mute_ms = dnd_resume_mute_ms(&target, now);
        let _ = change(&app, |settings| settings.dnd_resume = None);
        bump_generation();
        if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
            let _ = window.eval("window.__fmessApplySettings?.({\"dndResume\":null});");
            if let Some(ms) = mute_ms {
                let _ = window.eval(format!(
                    "window.__fmessSetMessengerPref?.('muteFor', {ms});"
                ));
            }
        }
        notify_settings_window(&app);
    });
}

/// Arms the DND resume timer at app startup only when the deadline is still in
/// the future; overdue timers stay in `settings.dnd_resume` so the Messenger
/// page script applies and clears them once Messenger finishes hydrating.
pub fn schedule_dnd_resume_on_boot<R: Runtime>(app: &AppHandle<R>, resume: Option<DndResume>) {
    let now = now_epoch_ms();
    if let Some(target) = resume.filter(|r| r.resume_at_ms > now.saturating_add(1_000)) {
        schedule_dnd_resume(app, Some(target));
    }
}

const REBINDABLE_SHORTCUT_IDS: &[&str] = &[
    "search",
    "new-message",
    "focus-composer",
    "search-in-chat",
    "prev-chat",
    "next-chat",
    "prev-unread",
    "next-unread",
    "voice-clip",
    "attach-file",
    "sticker-picker",
    "gif-picker",
    "emoji-picker",
    "toggle-info",
    "mute-chat",
    "format-bold",
    "format-italic",
    "format-strikethrough",
    "format-code",
    "format-code-block",
    "format-excerpt",
    "account-menu",
    "toggle-redact",
    "toggle-sounds",
    "open-settings",
    "shortcut-modal",
    "open-chats",
    "toggle-sidebar",
    "nav-back",
    "nav-forward",
];

const RESERVED_SHORTCUT_CHORDS: &[&str] = &[
    "Ctrl+KeyC",
    "Ctrl+KeyV",
    "Ctrl+KeyX",
    "Ctrl+KeyA",
    "Ctrl+KeyZ",
    "Ctrl+KeyY",
    "Ctrl+Shift+KeyZ",
    "Ctrl+KeyW",
    "Alt+F4",
];

fn valid_shortcut_id(id: &str) -> bool {
    REBINDABLE_SHORTCUT_IDS.contains(&id)
}

fn is_function_key(key: &str) -> bool {
    let Some(rest) = key.strip_prefix('F') else {
        return false;
    };
    if rest.is_empty() || rest.starts_with('0') {
        return false;
    }
    matches!(rest.parse::<u8>(), Ok(1..=12))
}

fn is_valid_key_code(key: &str) -> bool {
    if key.len() < 2 || key.len() > 24 {
        return false;
    }
    let bytes = key.as_bytes();
    if !bytes[0].is_ascii_uppercase() || !bytes.iter().all(u8::is_ascii_alphanumeric) {
        return false;
    }
    !matches!(
        key,
        "ControlLeft"
            | "ControlRight"
            | "ShiftLeft"
            | "ShiftRight"
            | "AltLeft"
            | "AltRight"
            | "MetaLeft"
            | "MetaRight"
            | "Ctrl"
            | "Alt"
            | "Shift"
            | "Meta"
            | "Escape"
            | "Tab"
    )
}

fn valid_shortcut_chord(chord: &str) -> bool {
    if chord.is_empty() {
        return true;
    }
    if chord.len() > 64 || RESERVED_SHORTCUT_CHORDS.contains(&chord) {
        return false;
    }
    let parts: Vec<&str> = chord.split('+').collect();
    if parts.len() == 1 {
        return is_function_key(parts[0]);
    }
    let Some((&key, mods)) = parts.split_last() else {
        return false;
    };
    if !is_valid_key_code(key) {
        return false;
    }
    let mut has_ctrl = false;
    let mut has_alt = false;
    let mut last_rank = 0u8;
    for &m in mods {
        let rank = match m {
            "Ctrl" => {
                has_ctrl = true;
                1
            }
            "Alt" => {
                has_alt = true;
                2
            }
            "Shift" => 3,
            _ => return false,
        };
        if rank <= last_rank {
            return false;
        }
        last_rank = rank;
    }
    if !has_ctrl && !has_alt {
        return false;
    }
    if mods == ["Ctrl"]
        && key.len() == 6
        && key.starts_with("Digit")
        && matches!(key.as_bytes()[5], b'1'..=b'9')
    {
        return false;
    }
    true
}

fn sanitize_shortcut_bindings(bindings: BTreeMap<String, String>) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    for (id, chord) in bindings {
        if out.len() >= MAX_SHORTCUT_BINDINGS {
            break;
        }
        let chord = chord.trim().to_string();
        if valid_shortcut_id(&id) && valid_shortcut_chord(&chord) {
            out.insert(id, chord);
        }
    }
    out
}

fn valid_numeric_id(value: &str) -> bool {
    !value.is_empty() && value.len() <= 32 && value.bytes().all(|b| b.is_ascii_digit())
}

fn sanitize_ids(ids: Vec<String>, limit: usize) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for id in ids {
        if out.len() >= limit {
            break;
        }
        if valid_numeric_id(&id) && seen.insert(id.clone()) {
            out.push(id);
        }
    }
    out
}

fn sanitize_pinned_chats(chats: AccountPinnedChats) -> AccountPinnedChats {
    let hidden = sanitize_ids(chats.hidden, MAX_PINNED_CHATS);
    let hidden_set: HashSet<&str> = hidden.iter().map(String::as_str).collect();
    let pinned: Vec<String> = sanitize_ids(chats.pinned, MAX_PINNED_CHATS)
        .into_iter()
        .filter(|id| !hidden_set.contains(id.as_str()))
        .collect();
    let order: Vec<String> = sanitize_ids(chats.order, MAX_PINNED_ORDER)
        .into_iter()
        .filter(|id| !hidden_set.contains(id.as_str()))
        .collect();
    AccountPinnedChats {
        pinned,
        hidden,
        order,
    }
}

fn check_expected_account(account: &str, expected_account: Option<&str>) -> Result<(), String> {
    if expected_account != Some(account) {
        return Err("account mismatch".into());
    }
    Ok(())
}

fn update_account_pins_if_expected(
    map: &mut BTreeMap<String, AccountPinnedChats>,
    account: String,
    expected_account: Option<&str>,
    chats: AccountPinnedChats,
) -> Result<bool, String> {
    check_expected_account(&account, expected_account)?;
    update_account_pins(map, account, chats)
}

fn update_account_pins(
    map: &mut BTreeMap<String, AccountPinnedChats>,
    account: String,
    chats: AccountPinnedChats,
) -> Result<bool, String> {
    if !valid_numeric_id(&account) || account == "0" {
        return Err("invalid account id".into());
    }
    let chats = sanitize_pinned_chats(chats);
    let empty = chats.pinned.is_empty() && chats.hidden.is_empty() && chats.order.is_empty();
    let existing = map.get(&account);
    if (empty && existing.is_none()) || (!empty && existing == Some(&chats)) {
        return Ok(false);
    }
    if empty {
        map.remove(&account);
    } else {
        if !map.contains_key(&account) && map.len() >= MAX_PINNED_ACCOUNTS {
            return Err("pinned accounts limit reached".into());
        }
        map.insert(account, chats);
    }
    Ok(true)
}

fn is_facebook_cookie_domain(domain: Option<&str>) -> bool {
    let Some(domain) = domain else { return false };
    let host = domain.trim_start_matches('.').to_ascii_lowercase();
    host == "facebook.com" || host.ends_with(".facebook.com")
}

fn logged_in_account<R: Runtime>(window: &WebviewWindow<R>) -> Result<Option<String>, String> {
    #[cfg(debug_assertions)]
    if let Some(env) = crate::test_env::active() {
        return Ok(Some(env.account.clone()));
    }
    let cookies = window.cookies().map_err(|err| err.to_string())?;
    Ok(cookies.into_iter().find_map(|c| {
        (c.name() == "c_user"
            && is_facebook_cookie_domain(c.domain())
            && valid_numeric_id(c.value())
            && c.value() != "0")
            .then(|| c.value().to_string())
    }))
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            start_hidden: false,
            notifications: true,
            notification_preview: true,
            badge: true,
            badge_style: default_badge_style(),
            close_to_tray: true,
            zoom: 1.0,
            block_typing: false,
            hide_avatars: false,
            redact_mode: false,
            spell_check: true,
            messenger_dark_mode: None,
            theme: None,
            theme_icon: true,
            app_name: None,
            font: None,
            custom_icon: false,
            pane_widths: PaneWidths::default(),
            show_pinned_chats: false,
            pinned_chats: BTreeMap::new(),
            language: None,
            motion: None,
            sidebar_collapse_mode: None,
            sidebar_collapsed: false,
            hide_sidebar_toggle: false,
            shortcut_hint_delay_ms: None,
            shortcut_bindings: BTreeMap::new(),
            quick_toggles: None,
            dnd_resume: None,
            composer_formatting: true,
            composer_auto_wrap_symbols: default_composer_auto_wrap_symbols(),
            stock_accent: None,
        }
    }
}

impl Settings {
    pub fn app_name(&self) -> &str {
        self.app_name
            .as_deref()
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .unwrap_or("Messa")
    }

    pub fn font(&self) -> Option<&str> {
        self.font
            .as_deref()
            .map(str::trim)
            .filter(|font| !font.is_empty())
    }
}

fn default_badge_style() -> String {
    "number".to_string()
}

pub fn normalize_badge_style(value: &str) -> String {
    match value.trim() {
        "dot" => "dot".to_string(),
        _ => "number".to_string(),
    }
}

pub fn normalize_sidebar_collapse_mode(value: Option<String>) -> Option<String> {
    match value.as_deref().map(str::trim) {
        Some("rail") => Some("rail".into()),
        Some("peek") => Some("peek".into()),
        _ => None,
    }
}

pub struct SettingsState(Mutex<Settings>);

/// Monotonic generation bumped whenever page-visible settings change, so
/// `on_page_load(Finished)` skips redundant re-evals when nothing changed.
static SETTINGS_GEN: AtomicU64 = AtomicU64::new(1);

pub fn generation() -> u64 {
    SETTINGS_GEN.load(Ordering::Relaxed)
}

pub fn bump_generation() -> u64 {
    SETTINGS_GEN.fetch_add(1, Ordering::Relaxed) + 1
}

/// Asks the open Settings window to re-read settings immediately instead of
/// polling on an interval.
pub fn notify_settings_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window(SETTINGS_WINDOW) {
        let _ = window.eval("window.__messaRefreshSettings?.();");
    }
}

/// Messenger's own Preferences, which belong to the account. The page reports
/// them (sync_messenger_prefs) so the Settings window can show them.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessengerPrefs {
    sounds_on: bool,
    active_status_on: Option<bool>,
    /// Seconds since 1970 when Do Not Disturb ends: 0 when off, -1 until turned off.
    mute_until: i64,
    /// ENABLED, DISABLED or USE_SYSTEM.
    dark_mode: String,
}

#[derive(Default)]
pub struct MessengerPrefsState(Mutex<Option<MessengerPrefs>>);

/// What the Settings window shows: the saved settings plus live system state.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsView {
    #[serde(flatten)]
    settings: Settings,
    launch_at_login: bool,
    /// The language the window speaks: the chosen one, or the system's.
    lang: Lang,
    /// None until the page has read them, or when logged out.
    messenger: Option<MessengerPrefs>,
}

pub fn init<R: Runtime>(app: &AppHandle<R>) -> Settings {
    let mut settings: Settings = settings_path(app)
        .and_then(|path| fs::read(path).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    settings.badge_style = normalize_badge_style(&settings.badge_style);
    settings.sidebar_collapse_mode =
        normalize_sidebar_collapse_mode(settings.sidebar_collapse_mode);
    settings.shortcut_hint_delay_ms =
        sanitize_shortcut_hint_delay_ms(settings.shortcut_hint_delay_ms);
    settings.shortcut_bindings = sanitize_shortcut_bindings(settings.shortcut_bindings);
    settings.quick_toggles = sanitize_quick_toggles(settings.quick_toggles);
    settings.dnd_resume = sanitize_dnd_resume(settings.dnd_resume);
    settings.composer_auto_wrap_symbols =
        sanitize_composer_auto_wrap_symbols(settings.composer_auto_wrap_symbols);
    settings.stock_accent = sanitize_stock_accent(settings.stock_accent);
    app.manage(SettingsState(Mutex::new(Settings::clone(&settings))));
    app.manage(MessengerPrefsState::default());
    settings
}

pub fn current<R: Runtime>(app: &AppHandle<R>) -> Settings {
    app.state::<SettingsState>().0.lock().unwrap().clone()
}

#[tauri::command]
pub fn get_settings<R: Runtime>(app: AppHandle<R>) -> SettingsView {
    view(&app, current(&app))
}

#[cfg(debug_assertions)]
static SYNTHETIC_AUTOSTART: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

fn autostart_enabled<R: Runtime>(app: &AppHandle<R>) -> bool {
    #[cfg(debug_assertions)]
    if crate::test_env::is_active() {
        return SYNTHETIC_AUTOSTART.load(std::sync::atomic::Ordering::Relaxed);
    }
    app.autolaunch().is_enabled().unwrap_or(false)
}

fn apply_autostart<R: Runtime>(app: &AppHandle<R>, enable: bool, lang: Lang) -> Result<(), String> {
    #[cfg(debug_assertions)]
    if crate::test_env::is_active() {
        SYNTHETIC_AUTOSTART.store(enable, std::sync::atomic::Ordering::Relaxed);
        return Ok(());
    }
    let autostart = app.autolaunch();
    if autostart.is_enabled().unwrap_or(false) != enable {
        let result = if enable {
            autostart.enable()
        } else {
            autostart.disable()
        };
        result.map_err(|err| match lang {
            Lang::En => format!("could not change Open at Login: {err}"),
            Lang::Vi => format!("Không đổi được mục Mở khi đăng nhập: {err}"),
        })?;
    }
    Ok(())
}

#[tauri::command]
pub fn update_settings<R: Runtime>(
    app: AppHandle<R>,
    settings: Settings,
    launch_at_login: bool,
) -> Result<SettingsView, String> {
    let previous = current(&app);
    apply_autostart(
        &app,
        launch_at_login,
        Lang::from_setting(settings.language.as_deref()),
    )?;

    let settings = change(&app, |current| {
        // Kept by the page and the icon commands, not edited in the Settings window.
        let kept = (
            current.messenger_dark_mode.take(),
            std::mem::take(&mut current.pane_widths),
            std::mem::take(&mut current.pinned_chats),
            current.custom_icon,
            current.sidebar_collapsed,
            std::mem::take(&mut current.shortcut_bindings),
            current.quick_toggles.take(),
            current.dnd_resume.take(),
        );
        *current = settings;
        current.badge_style = normalize_badge_style(&current.badge_style);
        current.sidebar_collapse_mode =
            normalize_sidebar_collapse_mode(current.sidebar_collapse_mode.take());
        current.shortcut_hint_delay_ms =
            sanitize_shortcut_hint_delay_ms(current.shortcut_hint_delay_ms.take());
        current.composer_auto_wrap_symbols = sanitize_composer_auto_wrap_symbols(std::mem::take(
            &mut current.composer_auto_wrap_symbols,
        ));
        current.stock_accent = sanitize_stock_accent(current.stock_accent.take());
        (
            current.messenger_dark_mode,
            current.pane_widths,
            current.pinned_chats,
            current.custom_icon,
            current.sidebar_collapsed,
            current.shortcut_bindings,
            current.quick_toggles,
            current.dnd_resume,
        ) = kept;
    })?;

    if settings.theme != previous.theme || settings.theme_icon != previous.theme_icon {
        icon::apply(&app);
    }
    if settings.app_name() != previous.app_name() {
        apply_app_name(&app, settings.app_name());
    }
    let lang = Lang::from_setting(settings.language.as_deref());
    let language_changed = lang != Lang::from_setting(previous.language.as_deref());
    if language_changed {
        if let Err(err) = menu::apply_language(&app, lang) {
            eprintln!("could not change the menus' language: {err}");
        }
        if let Some(window) = app.get_webview_window(SETTINGS_WINDOW) {
            let _ = window.set_title(webview::settings_title(lang));
        }
    }
    let patch_script = page_settings_patch_script(&app, &previous, &settings, language_changed);
    if patch_script.is_some() || settings.show_pinned_chats != previous.show_pinned_chats {
        bump_generation();
    }
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        if settings.zoom != previous.zoom {
            let _ = window.set_zoom(settings.zoom);
        }
        if settings.badge != previous.badge || settings.badge_style != previous.badge_style {
            badge::refresh(&window);
        }
        if let Some(script) = patch_script {
            let _ = window.eval(script);
        }
        if settings.show_pinned_chats != previous.show_pinned_chats {
            let _ = window.eval(format!(
                "try {{ sessionStorage.setItem('fmess.showPinnedChats', '{}'); }} catch {{}} location.reload();",
                if settings.show_pinned_chats { "1" } else { "0" }
            ));
        }
    }
    notify_settings_window(&app);
    Ok(view(&app, settings))
}

/// Whether Messenger's sounds are on, as the page last said (on until it has).
pub fn messenger_sounds_on<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.state::<MessengerPrefsState>()
        .0
        .lock()
        .unwrap()
        .as_ref()
        .map_or(true, |prefs| prefs.sounds_on)
}

/// Called by inject.js with Messenger's Preferences, which the phone app or
/// Messenger's own dialog may have changed.
#[tauri::command]
pub fn sync_messenger_prefs<R: Runtime>(
    app: AppHandle<R>,
    prefs: MessengerPrefs,
) -> Result<(), String> {
    let previous_prefs = app
        .state::<MessengerPrefsState>()
        .0
        .lock()
        .unwrap()
        .replace(prefs.clone());
    if !matches!(previous_prefs.as_ref(), Some(prev) if prev.dark_mode == prefs.dark_mode) {
        // Messa's windows (Settings, title bars, menus) look like Messenger.
        app.set_theme(messenger_theme(Some(&prefs.dark_mode)));
    }
    let dark_mode_changed =
        current(&app).messenger_dark_mode.as_deref() != Some(prefs.dark_mode.as_str());
    if dark_mode_changed {
        change(&app, |settings| {
            settings.messenger_dark_mode = Some(prefs.dark_mode.clone())
        })?;
    }
    let prefs_changed = match previous_prefs {
        None => true,
        Some(prev) => {
            prev.sounds_on != prefs.sounds_on
                || prev.active_status_on != prefs.active_status_on
                || prev.mute_until != prefs.mute_until
                || prev.dark_mode != prefs.dark_mode
        }
    };
    let now_ms = now_epoch_ms();
    let muted_now = prefs.mute_until < 0
        || (prefs.mute_until > 0 && (prefs.mute_until as u64).saturating_mul(1000) > now_ms);
    if muted_now && current(&app).dnd_resume.is_some() {
        let _ = change(&app, |settings| settings.dnd_resume = None);
        schedule_dnd_resume(&app, None);
        bump_generation();
        if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
            let _ = window.eval("window.__fmessApplySettings?.({\"dndResume\":null});");
        }
    }
    if prefs_changed || dark_mode_changed {
        notify_settings_window(&app);
    }
    Ok(())
}

/// Called by inject.js when a pane has been dragged to a new width.
#[tauri::command]
pub fn set_pane_widths<R: Runtime>(app: AppHandle<R>, widths: PaneWidths) -> Result<(), String> {
    if current(&app).pane_widths == widths {
        return Ok(());
    }
    change(&app, |settings| settings.pane_widths = widths)?;
    bump_generation();
    Ok(())
}

/// Called by inject.js when the user toggles the left sidebar collapsed state.
#[tauri::command]
pub fn set_sidebar_collapsed<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    collapsed: bool,
) -> Result<(), String> {
    if window.label() != MAIN_WINDOW {
        return Err("unauthorized window".into());
    }
    if current(&app).sidebar_collapsed == collapsed {
        return Ok(());
    }
    change(&app, |settings| settings.sidebar_collapsed = collapsed)?;
    bump_generation();
    Ok(())
}

/// Called by inject.js when the user toggles a privacy setting via keyboard
/// shortcut or the in-app account menu without exposing full settings IPC.
#[tauri::command]
pub fn set_privacy_toggle<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    key: PrivacyToggleKey,
    value: bool,
) -> Result<(), String> {
    if window.label() != MAIN_WINDOW {
        return Err("unauthorized window".into());
    }
    let prev = current(&app);
    let unchanged = match key {
        PrivacyToggleKey::RedactMode => prev.redact_mode == value,
        PrivacyToggleKey::BlockTyping => prev.block_typing == value,
        PrivacyToggleKey::HideAvatars => prev.hide_avatars == value,
        PrivacyToggleKey::Notifications => prev.notifications == value,
    };
    if unchanged {
        return Ok(());
    }
    change(&app, |settings| match key {
        PrivacyToggleKey::RedactMode => settings.redact_mode = value,
        PrivacyToggleKey::BlockTyping => settings.block_typing = value,
        PrivacyToggleKey::HideAvatars => settings.hide_avatars = value,
        PrivacyToggleKey::Notifications => settings.notifications = value,
    })?;
    bump_generation();
    let field = match key {
        PrivacyToggleKey::RedactMode => "redactMode",
        PrivacyToggleKey::BlockTyping => "blockTyping",
        PrivacyToggleKey::HideAvatars => "hideAvatars",
        PrivacyToggleKey::Notifications => "notifications",
    };
    let json = serde_json::json!({ field: value }).to_string();
    let _ = window.eval(format!("window.__fmessApplySettings?.({json});"));
    notify_settings_window(&app);
    Ok(())
}

/// Called by inject.js when the user customizes visible Quick Toggles in the
/// account menu (stored in `settings.json` so Facebook's `localStorage` purge
/// cannot wipe it).
#[tauri::command]
pub fn set_quick_toggles<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    toggles: Vec<String>,
) -> Result<Vec<String>, String> {
    if window.label() != MAIN_WINDOW {
        return Err("unauthorized window".into());
    }
    let Some(sanitized) = sanitize_quick_toggles(Some(toggles)) else {
        return Err("at least one valid quick toggle is required".into());
    };
    if current(&app).quick_toggles.as_ref() == Some(&sanitized) {
        return Ok(sanitized);
    }
    change(&app, |settings| {
        settings.quick_toggles = Some(sanitized.clone())
    })?;
    bump_generation();
    let json = serde_json::json!({ "quickToggles": sanitized }).to_string();
    let _ = window.eval(format!("window.__fmessApplySettings?.({json});"));
    notify_settings_window(&app);
    Ok(sanitized)
}

/// Called by inject.js to arm or clear the Do Not Disturb resume timer when
/// temporarily pausing Do Not Disturb.
#[tauri::command]
pub fn set_dnd_resume<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    resume: Option<DndResume>,
) -> Result<Option<DndResume>, String> {
    if window.label() != MAIN_WINDOW {
        return Err("unauthorized window".into());
    }
    let sanitized = sanitize_dnd_resume(resume);
    if current(&app).dnd_resume != sanitized {
        change(&app, |settings| settings.dnd_resume = sanitized.clone())?;
        bump_generation();
    }
    schedule_dnd_resume(&app, sanitized.clone());
    let json = serde_json::json!({ "dndResume": sanitized }).to_string();
    let _ = window.eval(format!("window.__fmessApplySettings?.({json});"));
    notify_settings_window(&app);
    Ok(sanitized)
}

/// Called by inject.js when the user rebinds or resets keyboard shortcuts.
#[tauri::command]
pub fn set_shortcut_bindings<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    bindings: BTreeMap<String, String>,
) -> Result<BTreeMap<String, String>, String> {
    if window.label() != MAIN_WINDOW {
        return Err("unauthorized window".into());
    }
    let sanitized = sanitize_shortcut_bindings(bindings);
    if current(&app).shortcut_bindings == sanitized {
        return Ok(sanitized);
    }
    change(&app, |settings| {
        settings.shortcut_bindings = sanitized.clone()
    })?;
    bump_generation();
    let json = serde_json::json!({ "shortcutBindings": sanitized }).to_string();
    let _ = window.eval(format!("window.__fmessApplySettings?.({json});"));
    notify_settings_window(&app);
    Ok(sanitized)
}

/// Returns local pinned-chat overrides for the currently logged-in account only,
/// tagged with that account so callers can distinguish unavailable cookies from
/// genuinely empty saved pins.
#[tauri::command]
pub async fn get_pinned_chats<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
) -> Result<PinnedChatsResponse, String> {
    if window.label() != MAIN_WINDOW {
        return Err("unauthorized window".into());
    }
    let settings = current(&app);
    if !settings.show_pinned_chats {
        return Ok(PinnedChatsResponse::Unavailable);
    }
    let Some(account) = logged_in_account(&window)? else {
        return Ok(PinnedChatsResponse::Unavailable);
    };
    let chats = settings
        .pinned_chats
        .get(&account)
        .cloned()
        .unwrap_or_default();
    Ok(PinnedChatsResponse::Ok { account, chats })
}

/// Called by inject.js when local pinned-chat overrides change for the logged-in account.
/// `expected_account` is strictly a precondition; the storage key always comes from the cookie.
#[tauri::command]
pub async fn set_pinned_chats<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    chats: AccountPinnedChats,
    expected_account: Option<String>,
) -> Result<(), String> {
    if window.label() != MAIN_WINDOW {
        return Err("unauthorized window".into());
    }
    if !current(&app).show_pinned_chats {
        return Err("pinned chats disabled".into());
    }
    let Some(account) = logged_in_account(&window)? else {
        return Err("not logged in".into());
    };
    let state = app.state::<SettingsState>();
    let mut settings = state.0.lock().unwrap();
    if !settings.show_pinned_chats {
        return Err("pinned chats disabled".into());
    }
    let mut next = settings.clone();
    if !update_account_pins_if_expected(
        &mut next.pinned_chats,
        account,
        expected_account.as_deref(),
        chats,
    )? {
        return Ok(());
    }
    save(&app, &next)?;
    *settings = next;
    Ok(())
}

/// The window theme for Messenger's dark mode setting; None follows the system.
pub fn messenger_theme(dark_mode: Option<&str>) -> Option<Theme> {
    match dark_mode? {
        "ENABLED" => Some(Theme::Dark),
        "USE_SYSTEM" => None,
        _ => Some(Theme::Light),
    }
}

/// Changes one of Messenger's Preferences from the Settings window: soundsOn,
/// darkMode or muteFor (milliseconds, -1 until turned off, 0 to turn it off).
#[tauri::command]
pub fn set_messenger_pref<R: Runtime>(
    app: AppHandle<R>,
    name: String,
    value: serde_json::Value,
) -> Result<(), String> {
    let window = app.get_webview_window(MAIN_WINDOW).ok_or_else(|| {
        pick(
            i18n::current(&app),
            "Messa's window is closed",
            "Cửa sổ Messa đang đóng",
        )
    })?;
    if let ("darkMode", Some(mode)) = (name.as_str(), value.as_str()) {
        // Recolour Messa's windows together with the page, not after it reports.
        app.set_theme(messenger_theme(Some(mode)));
    }
    if name == "muteFor" && current(&app).dnd_resume.is_some() {
        let _ = change(&app, |settings| settings.dnd_resume = None);
        schedule_dnd_resume(&app, None);
        bump_generation();
        let _ = window.eval("window.__fmessApplySettings?.({\"dndResume\":null});");
    }
    let call = serde_json::to_string(&(name, value)).expect("JSON serializes");
    window
        .eval(format!("window.__fmessSetMessengerPref?.(...{call});"))
        .map_err(|err| err.to_string())
}

/// Opens Messenger's own Preferences in Messa's window, or its Active Status
/// page, for what the Settings window leaves to it.
#[tauri::command]
pub fn open_messenger_preferences<R: Runtime>(app: AppHandle<R>, section: Option<String>) {
    crate::show_main_window(&app);
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let section = serde_json::to_string(&section).expect("JSON serializes");
        let _ = window.eval(format!(
            "window.__fmessOpenMessengerPreferences?.({section});"
        ));
    }
}

/// Text sizes, as the Settings window lists them and View → Zoom steps through.
const ZOOM_STEPS: [f64; 11] = [0.5, 0.67, 0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0];

/// The View menu's Zoom In (1), Zoom Out (-1) and Actual Size (0).
pub fn zoom_by<R: Runtime>(app: &AppHandle<R>, step: i32) {
    let now = current(app).zoom;
    let nearest = (0..ZOOM_STEPS.len())
        .min_by(|&a, &b| {
            (ZOOM_STEPS[a] - now)
                .abs()
                .total_cmp(&(ZOOM_STEPS[b] - now).abs())
        })
        .unwrap_or(0);
    let zoom = match step {
        0 => 1.0,
        _ => {
            ZOOM_STEPS[nearest
                .saturating_add_signed(step as isize)
                .min(ZOOM_STEPS.len() - 1)]
        }
    };
    if zoom == now {
        return;
    }
    if let Err(err) = change(app, |settings| settings.zoom = zoom) {
        eprintln!("could not save the text size: {err}");
    }
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.set_zoom(zoom);
    }
    notify_settings_window(app);
}

/// The settings inject.js works with. Facebook clears localStorage keys it
/// doesn't know within seconds, so they reach the page from here: in the
/// window's initialization script, and again after every page load.
pub fn page_settings<R: Runtime>(app: &AppHandle<R>, settings: &Settings) -> String {
    serde_json::json!({
        "notifications": settings.notifications,
        "blockTyping": settings.block_typing,
        "hideAvatars": settings.hide_avatars,
        "redactMode": settings.redact_mode,
        "spellCheck": settings.spell_check,
        "theme": themes::for_page(app, settings.theme.as_deref()),
        "font": settings.font(),
        // The added files of that font (Settings › Font › Add…).
        "fontFaces": crate::fonts::faces_for(app, settings.font()),
        "paneWidths": settings.pane_widths,
        "showPinnedChats": settings.show_pinned_chats,
        // For the notifications the page writes itself.
        "lang": Lang::from_setting(settings.language.as_deref()),
        "motion": settings.motion,
        "sidebarCollapseMode": settings.sidebar_collapse_mode,
        "sidebarCollapsed": settings.sidebar_collapsed,
        "hideSidebarToggle": settings.hide_sidebar_toggle,
        "shortcutHintDelayMs": settings.shortcut_hint_delay_ms,
        "shortcutBindings": settings.shortcut_bindings,
        "quickToggles": settings.quick_toggles,
        "dndResume": settings.dnd_resume,
        "composerFormatting": settings.composer_formatting,
        "composerAutoWrapSymbols": settings.composer_auto_wrap_symbols,
        "stockAccent": settings.stock_accent,
    })
    .to_string()
}

/// Minimal settings for popup windows (calls, media viewer), which ignore
/// themes and custom font files.
pub fn popup_page_settings(settings: &Settings) -> String {
    serde_json::json!({
        "notifications": settings.notifications,
        "blockTyping": settings.block_typing,
        "hideAvatars": settings.hide_avatars,
        "redactMode": settings.redact_mode,
        "spellCheck": settings.spell_check,
        "font": settings.font(),
        "paneWidths": settings.pane_widths,
        "showPinnedChats": settings.show_pinned_chats,
        "lang": Lang::from_setting(settings.language.as_deref()),
        "motion": settings.motion,
        "sidebarCollapseMode": settings.sidebar_collapse_mode,
        "sidebarCollapsed": settings.sidebar_collapsed,
        "hideSidebarToggle": settings.hide_sidebar_toggle,
        "shortcutHintDelayMs": settings.shortcut_hint_delay_ms,
        "shortcutBindings": settings.shortcut_bindings,
        "quickToggles": settings.quick_toggles,
        "dndResume": settings.dnd_resume,
        "composerFormatting": settings.composer_formatting,
        "composerAutoWrapSymbols": settings.composer_auto_wrap_symbols,
    })
    .to_string()
}

fn build_settings_patch_json(
    previous: &Settings,
    next: &Settings,
    language_changed: bool,
    theme_value: impl FnOnce() -> serde_json::Value,
    font_faces: impl FnOnce() -> Vec<crate::fonts::FontFace>,
) -> Option<String> {
    let mut patch = serde_json::Map::new();
    if next.notifications != previous.notifications {
        patch.insert(
            "notifications".into(),
            serde_json::json!(next.notifications),
        );
    }
    if next.block_typing != previous.block_typing {
        patch.insert("blockTyping".into(), serde_json::json!(next.block_typing));
    }
    if next.hide_avatars != previous.hide_avatars {
        patch.insert("hideAvatars".into(), serde_json::json!(next.hide_avatars));
    }
    if next.redact_mode != previous.redact_mode {
        patch.insert("redactMode".into(), serde_json::json!(next.redact_mode));
    }
    if next.spell_check != previous.spell_check {
        patch.insert("spellCheck".into(), serde_json::json!(next.spell_check));
    }
    if next.motion != previous.motion {
        patch.insert("motion".into(), serde_json::json!(next.motion));
    }
    if next.sidebar_collapse_mode != previous.sidebar_collapse_mode {
        patch.insert(
            "sidebarCollapseMode".into(),
            serde_json::json!(next.sidebar_collapse_mode),
        );
    }
    if next.sidebar_collapsed != previous.sidebar_collapsed {
        patch.insert(
            "sidebarCollapsed".into(),
            serde_json::json!(next.sidebar_collapsed),
        );
    }
    if next.hide_sidebar_toggle != previous.hide_sidebar_toggle {
        patch.insert(
            "hideSidebarToggle".into(),
            serde_json::json!(next.hide_sidebar_toggle),
        );
    }
    if next.shortcut_hint_delay_ms != previous.shortcut_hint_delay_ms {
        patch.insert(
            "shortcutHintDelayMs".into(),
            serde_json::json!(next.shortcut_hint_delay_ms),
        );
    }
    if next.shortcut_bindings != previous.shortcut_bindings {
        patch.insert(
            "shortcutBindings".into(),
            serde_json::json!(next.shortcut_bindings),
        );
    }
    if next.quick_toggles != previous.quick_toggles {
        patch.insert("quickToggles".into(), serde_json::json!(next.quick_toggles));
    }
    if next.dnd_resume != previous.dnd_resume {
        patch.insert("dndResume".into(), serde_json::json!(next.dnd_resume));
    }
    if next.composer_formatting != previous.composer_formatting {
        patch.insert(
            "composerFormatting".into(),
            serde_json::json!(next.composer_formatting),
        );
    }
    if next.composer_auto_wrap_symbols != previous.composer_auto_wrap_symbols {
        patch.insert(
            "composerAutoWrapSymbols".into(),
            serde_json::json!(next.composer_auto_wrap_symbols),
        );
    }
    if language_changed {
        patch.insert(
            "lang".into(),
            serde_json::json!(Lang::from_setting(next.language.as_deref())),
        );
    }
    if next.theme != previous.theme {
        patch.insert("theme".into(), theme_value());
    }
    if next.stock_accent != previous.stock_accent {
        patch.insert("stockAccent".into(), serde_json::json!(next.stock_accent));
    }
    if next.font() != previous.font() {
        patch.insert("font".into(), serde_json::json!(next.font()));
        patch.insert("fontFaces".into(), serde_json::json!(font_faces()));
    }
    (!patch.is_empty()).then(|| serde_json::Value::Object(patch).to_string())
}

/// Builds a minimal `__fmessApplySettings(patch)` script containing only
/// fields that changed since `previous`, or `None` when no page-visible field changed.
pub fn page_settings_patch_script<R: Runtime>(
    app: &AppHandle<R>,
    previous: &Settings,
    next: &Settings,
    language_changed: bool,
) -> Option<String> {
    build_settings_patch_json(
        previous,
        next,
        language_changed,
        || themes::for_page(app, next.theme.as_deref()),
        || crate::fonts::faces_for(app, next.font()),
    )
    .map(|json| format!("window.__fmessApplySettings?.({json});"))
}

/// Hands the current settings to the loaded page.
pub fn page_settings_script<R: Runtime>(app: &AppHandle<R>, settings: &Settings) -> String {
    format!(
        "window.__fmessApplySettings?.({});",
        page_settings(app, settings)
    )
}

/// Goes back to Messenger's own look (the theme was removed).
pub fn clear_theme<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    change(app, |settings| settings.theme = None)?;
    bump_generation();
    icon::apply(app);
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.eval(page_settings_script(app, &current(app)));
    }
    notify_settings_window(app);
    Ok(())
}

/// Called by the icon commands (icon.rs), which keep the picture itself.
pub fn set_custom_icon<R: Runtime>(app: &AppHandle<R>, on: bool) -> Result<(), String> {
    change(app, |settings| settings.custom_icon = on)?;
    notify_settings_window(app);
    Ok(())
}

/// Renames Messa's open windows and tray icon, and on Windows the name at the
/// top of its notifications; the Start menu keeps the name it was installed with.
fn apply_app_name<R: Runtime>(app: &AppHandle<R>, name: &str) {
    for (label, window) in app.webview_windows() {
        if label != SETTINGS_WINDOW {
            let _ = window.set_title(name);
        }
    }
    menu::set_tooltip(app, name);
    #[cfg(windows)]
    {
        crate::notify::name_app_id(app, name);
        icon::refresh_taskbar_app_name(app);
    }
}

/// Changes the settings and saves them. The lock is held from reading to
/// saving, so changes made at the same time (by the page and the Settings
/// window) don't undo each other, and the settings stay as they were when
/// they can't be saved.
fn change<R: Runtime>(
    app: &AppHandle<R>,
    edit: impl FnOnce(&mut Settings),
) -> Result<Settings, String> {
    let state = app.state::<SettingsState>();
    let mut settings = state.0.lock().unwrap();
    let mut next = settings.clone();
    edit(&mut next);
    save(app, &next)?;
    *settings = next.clone();
    Ok(next)
}

fn view<R: Runtime>(app: &AppHandle<R>, settings: Settings) -> SettingsView {
    SettingsView {
        lang: Lang::from_setting(settings.language.as_deref()),
        settings,
        launch_at_login: autostart_enabled(app),
        messenger: app.state::<MessengerPrefsState>().0.lock().unwrap().clone(),
    }
}

/// Errors are in the language of the settings being saved: `change` holds
/// the settings' lock, so `i18n::current` can't be asked here.
fn save<R: Runtime>(app: &AppHandle<R>, settings: &Settings) -> Result<(), String> {
    let lang = Lang::from_setting(settings.language.as_deref());
    let path = settings_path(app).ok_or(pick(
        lang,
        "no config directory",
        "Không tìm thấy thư mục cài đặt",
    ))?;
    let json = serde_json::to_vec_pretty(settings).expect("settings serialize to JSON");
    write_whole(&path, &json).map_err(|err| match lang {
        Lang::En => format!("could not save settings to {}: {err}", path.display()),
        Lang::Vi => format!("Không lưu được cài đặt vào {}: {err}", path.display()),
    })
}

/// Writes the file beside itself, then moves it over the old one: if Messa
/// stops halfway, the old file is still whole (moving replaces the file on
/// Windows too).
fn write_whole(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let temporary = path.with_extension("json.tmp");
    path.parent().map_or(Ok(()), fs::create_dir_all)?;
    fs::write(&temporary, bytes)?;
    fs::rename(&temporary, path)
}

fn settings_path<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    let dir = app.path().app_config_dir().ok()?;
    Some(dir.join("settings.json"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_settings_whole() {
        let dir = std::env::temp_dir().join(format!("messa-settings-test-{}", std::process::id()));
        let path = dir.join("settings.json");
        write_whole(&path, b"{\"zoom\": 1.0}").unwrap();
        write_whole(&path, b"{\"zoom\": 1.25}").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "{\"zoom\": 1.25}");
        assert!(
            !path.with_extension("json.tmp").exists(),
            "the temporary file is left behind"
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn sanitizes_and_caps_pinned_chats() {
        let cleaned = sanitize_pinned_chats(AccountPinnedChats {
            pinned: vec![
                "123".into(),
                "123".into(),
                "abc".into(),
                "".into(),
                "456".into(),
                "789".into(),
            ],
            hidden: vec!["456".into(), "456".into(), "bad!".into()],
            order: vec!["789".into(), "456".into(), "123".into(), "789".into()],
        });
        assert_eq!(cleaned.pinned, vec!["123", "789"]);
        assert_eq!(cleaned.hidden, vec!["456"]);
        assert_eq!(cleaned.order, vec!["789", "123"]);

        let many: Vec<String> = (1..=80).map(|n| n.to_string()).collect();
        let capped = sanitize_pinned_chats(AccountPinnedChats {
            pinned: many,
            hidden: vec![],
            order: vec![],
        });
        assert_eq!(capped.pinned.len(), MAX_PINNED_CHATS);

        let mut accounts = BTreeMap::new();
        for n in 1..=MAX_PINNED_ACCOUNTS {
            assert_eq!(
                update_account_pins(
                    &mut accounts,
                    n.to_string(),
                    AccountPinnedChats {
                        pinned: vec!["1".into()],
                        ..Default::default()
                    }
                ),
                Ok(true)
            );
        }
        assert!(update_account_pins(
            &mut accounts,
            "999".into(),
            AccountPinnedChats {
                pinned: vec!["1".into()],
                ..Default::default()
            }
        )
        .is_err());
        // Updating an existing account or clearing it still works at the cap.
        assert_eq!(
            update_account_pins(
                &mut accounts,
                "1".into(),
                AccountPinnedChats {
                    pinned: vec!["2".into()],
                    ..Default::default()
                }
            ),
            Ok(true)
        );
        assert_eq!(
            update_account_pins(&mut accounts, "1".into(), AccountPinnedChats::default()),
            Ok(true)
        );
        assert_eq!(accounts.len(), MAX_PINNED_ACCOUNTS - 1);

        assert!(is_facebook_cookie_domain(Some(".facebook.com")));
        assert!(is_facebook_cookie_domain(Some("www.facebook.com")));
        assert!(is_facebook_cookie_domain(Some("facebook.com")));
        assert!(!is_facebook_cookie_domain(Some("evilfacebook.com")));
        assert!(!is_facebook_cookie_domain(None));

        let parsed: Settings = serde_json::from_str("{\"zoom\": 1.0}").unwrap();
        assert!(!parsed.show_pinned_chats);
        assert!(parsed.pinned_chats.is_empty());
    }

    #[test]
    fn deserializes_legacy_mac_calls_field() {
        let parsed: Settings = serde_json::from_str(r#"{"zoom": 1.25, "macCalls": true}"#).unwrap();
        assert_eq!(parsed.zoom, 1.25);
        assert!(parsed.notifications);
        let parsed_off: Settings = serde_json::from_str(r#"{"macCalls": false}"#).unwrap();
        assert_eq!(parsed_off.zoom, 1.0);
    }

    #[test]
    fn pinned_chats_response_serializes_with_status_tag() {
        let ok_non_empty = serde_json::to_value(PinnedChatsResponse::Ok {
            account: "10001".into(),
            chats: AccountPinnedChats {
                pinned: vec!["123".into()],
                hidden: vec![],
                order: vec![],
            },
        })
        .unwrap();
        assert_eq!(
            ok_non_empty,
            serde_json::json!({
                "status": "ok",
                "account": "10001",
                "chats": { "pinned": ["123"] }
            })
        );

        let ok_empty = serde_json::to_value(PinnedChatsResponse::Ok {
            account: "10001".into(),
            chats: AccountPinnedChats::default(),
        })
        .unwrap();
        assert_eq!(
            ok_empty,
            serde_json::json!({
                "status": "ok",
                "account": "10001",
                "chats": {}
            })
        );

        let unavailable = serde_json::to_value(PinnedChatsResponse::Unavailable).unwrap();
        assert_eq!(unavailable, serde_json::json!({ "status": "unavailable" }));
    }

    #[test]
    fn expected_account_precondition_rejects_mismatch_and_missing() {
        let mut accounts = BTreeMap::new();
        accounts.insert(
            "20002".into(),
            AccountPinnedChats {
                pinned: vec!["999".into()],
                ..Default::default()
            },
        );
        let original = accounts.clone();

        for bad_expected in [None, Some(""), Some("10001")] {
            let err = update_account_pins_if_expected(
                &mut accounts,
                "20002".into(),
                bad_expected,
                AccountPinnedChats {
                    pinned: vec!["111".into()],
                    ..Default::default()
                },
            );
            assert_eq!(err, Err("account mismatch".into()));
            assert_eq!(
                accounts, original,
                "bad expected_account must not mutate storage"
            );
        }

        let invalid = update_account_pins_if_expected(
            &mut accounts,
            "0".into(),
            Some("0"),
            AccountPinnedChats {
                pinned: vec!["111".into()],
                ..Default::default()
            },
        );
        assert_eq!(invalid, Err("invalid account id".into()));
        assert_eq!(accounts, original);

        let ok = update_account_pins_if_expected(
            &mut accounts,
            "20002".into(),
            Some("20002"),
            AccountPinnedChats {
                pinned: vec!["222".into()],
                ..Default::default()
            },
        );
        assert_eq!(ok, Ok(true));
        assert_eq!(accounts.get("20002").unwrap().pinned, vec!["222"]);
        assert!(!accounts.contains_key("10001"));
    }

    #[test]
    fn settings_patch_builds_minimal_delta() {
        let base = Settings {
            theme: Some("whatsapp".into()),
            font: Some("Inter".into()),
            ..Settings::default()
        };

        // No page-visible change produces None and skips theme/font builders.
        let mut same = base.clone();
        same.zoom = 1.25;
        let none = build_settings_patch_json(
            &base,
            &same,
            false,
            || panic!("theme builder must not run"),
            || panic!("font builder must not run"),
        );
        assert_eq!(none, None);

        // Toggling block_typing sends only blockTyping (< 150 bytes with wrapper).
        let mut toggled = base.clone();
        toggled.block_typing = true;
        let delta = build_settings_patch_json(
            &base,
            &toggled,
            false,
            || panic!("theme builder must not run"),
            || panic!("font builder must not run"),
        )
        .expect("delta patch expected");
        let script = format!("window.__fmessApplySettings?.({delta});");
        assert!(
            script.len() < 150,
            "expected delta script < 150 bytes, got {}: {script}",
            script.len()
        );
        let parsed: serde_json::Value = serde_json::from_str(&delta).unwrap();
        assert_eq!(parsed, serde_json::json!({ "blockTyping": true }));
        assert!(parsed.get("theme").is_none());
        assert!(parsed.get("fontFaces").is_none());

        // Changing theme includes theme only.
        let mut new_theme = base.clone();
        new_theme.theme = Some("zalo".into());
        let theme_delta = build_settings_patch_json(
            &base,
            &new_theme,
            false,
            || serde_json::json!({ "css": "body{}", "light": true }),
            || panic!("font builder must not run"),
        )
        .expect("theme delta expected");
        let theme_parsed: serde_json::Value = serde_json::from_str(&theme_delta).unwrap();
        assert_eq!(
            theme_parsed,
            serde_json::json!({ "theme": { "css": "body{}", "light": true } })
        );
        assert!(theme_parsed.get("fontFaces").is_none());

        // Changing font includes font and fontFaces only.
        let mut new_font = base.clone();
        new_font.font = Some("Roboto".into());
        let font_delta = build_settings_patch_json(
            &base,
            &new_font,
            false,
            || panic!("theme builder must not run"),
            Vec::new,
        )
        .expect("font delta expected");
        let font_parsed: serde_json::Value = serde_json::from_str(&font_delta).unwrap();
        assert_eq!(
            font_parsed,
            serde_json::json!({ "font": "Roboto", "fontFaces": [] })
        );
        assert!(font_parsed.get("theme").is_none());

        // Language change includes lang only.
        let mut new_lang = base.clone();
        new_lang.language = Some("vi".into());
        let lang_delta = build_settings_patch_json(
            &base,
            &new_lang,
            true,
            || panic!("theme builder must not run"),
            || panic!("font builder must not run"),
        )
        .expect("lang delta expected");
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&lang_delta).unwrap(),
            serde_json::json!({ "lang": "vi" })
        );

        // Sidebar collapse mode change includes sidebarCollapseMode only.
        let mut new_sidebar = base.clone();
        new_sidebar.sidebar_collapse_mode = Some("rail".into());
        let sidebar_delta = build_settings_patch_json(
            &base,
            &new_sidebar,
            false,
            || panic!("theme builder must not run"),
            || panic!("font builder must not run"),
        )
        .expect("sidebar delta expected");
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&sidebar_delta).unwrap(),
            serde_json::json!({ "sidebarCollapseMode": "rail" })
        );

        let before = generation();
        let after = bump_generation();
        assert!(after > before);
        assert_eq!(generation(), after);
    }

    #[test]
    fn sidebar_collapse_mode_normalization_and_collapsed_serialization() {
        assert_eq!(normalize_sidebar_collapse_mode(None), None);
        assert_eq!(normalize_sidebar_collapse_mode(Some("".into())), None);
        assert_eq!(normalize_sidebar_collapse_mode(Some("hidden".into())), None);
        assert_eq!(normalize_sidebar_collapse_mode(Some("bogus".into())), None);
        assert_eq!(
            normalize_sidebar_collapse_mode(Some("rail".into())),
            Some("rail".into())
        );
        assert_eq!(
            normalize_sidebar_collapse_mode(Some("  peek  ".into())),
            Some("peek".into())
        );

        // Missing sidebarCollapsed in JSON defaults to false.
        let decoded_default: Settings = serde_json::from_str("{}").unwrap();
        assert!(!decoded_default.sidebar_collapsed);
        assert_eq!(decoded_default.sidebar_collapse_mode, None);

        // sidebarCollapsed: true round-trips cleanly.
        let s = Settings {
            sidebar_collapsed: true,
            sidebar_collapse_mode: Some("peek".into()),
            ..Default::default()
        };
        let json = serde_json::to_string(&s).unwrap();
        assert!(json.contains("\"sidebarCollapsed\":true"));
        let decoded: Settings = serde_json::from_str(&json).unwrap();
        assert!(decoded.sidebar_collapsed);
        assert_eq!(decoded.sidebar_collapse_mode.as_deref(), Some("peek"));

        // Patch JSON includes sidebarCollapsed when toggled.
        let base = Settings::default();
        let mut collapsed = base.clone();
        collapsed.sidebar_collapsed = true;
        let delta = build_settings_patch_json(
            &base,
            &collapsed,
            false,
            || panic!("theme builder must not run"),
            || panic!("font builder must not run"),
        )
        .expect("sidebarCollapsed delta expected");
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&delta).unwrap(),
            serde_json::json!({ "sidebarCollapsed": true })
        );
    }

    #[test]
    fn sanitizes_shortcut_bindings() {
        let mut raw = BTreeMap::new();
        raw.insert("focus-composer".into(), "Ctrl+KeyL".into());
        raw.insert("mute-chat".into(), "".into());
        raw.insert("toggle-sidebar".into(), "Alt+KeyS".into());
        raw.insert("search".into(), "F6".into());
        raw.insert("prev-unread".into(), "Alt+Shift+ArrowUp".into());
        raw.insert("voice-clip".into(), "Ctrl+Alt+KeyV".into());
        // Rejected: unknown or non-rebindable IDs
        raw.insert("INVALID_ID".into(), "Ctrl+KeyK".into());
        raw.insert("unknown-action".into(), "Ctrl+KeyK".into());
        raw.insert("reload".into(), "Ctrl+KeyR".into());
        raw.insert("fullscreen".into(), "F12".into());
        raw.insert("zoom-in".into(), "Ctrl+Equal".into());
        // Rejected: invalid chord grammar, bare keys, wrong modifier order, Escape/Tab, Ctrl+1..9
        raw.insert("new-message".into(), "Ctrl+KeyK; alert(1)".into());
        raw.insert("open-chats".into(), "a".into());
        raw.insert("account-menu".into(), "++++".into());
        raw.insert("toggle-redact".into(), "Shift+KeyX".into());
        raw.insert("toggle-sounds".into(), "Alt+Ctrl+KeyM".into());
        raw.insert("open-settings".into(), "Ctrl+Escape".into());
        raw.insert("shortcut-modal".into(), "Ctrl+Tab".into());
        raw.insert("attach-file".into(), "Ctrl+Digit1".into());
        raw.insert("sticker-picker".into(), "Ctrl+Digit9".into());
        // Rejected: reserved editing/OS chords
        raw.insert("gif-picker".into(), "Ctrl+KeyC".into());
        raw.insert("emoji-picker".into(), "Ctrl+KeyV".into());
        raw.insert("toggle-info".into(), "Ctrl+KeyW".into());
        raw.insert("nav-back".into(), "Alt+F4".into());
        raw.insert("nav-forward".into(), "Ctrl+Shift+KeyZ".into());

        let cleaned = sanitize_shortcut_bindings(raw);
        assert_eq!(cleaned.len(), 6);
        assert_eq!(
            cleaned.get("focus-composer").map(String::as_str),
            Some("Ctrl+KeyL")
        );
        assert_eq!(cleaned.get("mute-chat").map(String::as_str), Some(""));
        assert_eq!(
            cleaned.get("toggle-sidebar").map(String::as_str),
            Some("Alt+KeyS")
        );
        assert_eq!(cleaned.get("search").map(String::as_str), Some("F6"));
        assert_eq!(
            cleaned.get("prev-unread").map(String::as_str),
            Some("Alt+Shift+ArrowUp")
        );
        assert_eq!(
            cleaned.get("voice-clip").map(String::as_str),
            Some("Ctrl+Alt+KeyV")
        );
        for chord in RESERVED_SHORTCUT_CHORDS {
            assert!(!valid_shortcut_chord(chord), "expected reserved: {chord}");
        }
        assert!(valid_shortcut_chord("F1"));
        assert!(valid_shortcut_chord("F12"));
        assert!(!valid_shortcut_chord("F0"));
        assert!(!valid_shortcut_chord("F13"));
    }

    #[test]
    fn privacy_toggle_key_deserializes_camel_case_only() {
        assert_eq!(
            serde_json::from_str::<PrivacyToggleKey>("\"redactMode\"").unwrap(),
            PrivacyToggleKey::RedactMode
        );
        assert_eq!(
            serde_json::from_str::<PrivacyToggleKey>("\"blockTyping\"").unwrap(),
            PrivacyToggleKey::BlockTyping
        );
        assert_eq!(
            serde_json::from_str::<PrivacyToggleKey>("\"hideAvatars\"").unwrap(),
            PrivacyToggleKey::HideAvatars
        );
        assert_eq!(
            serde_json::from_str::<PrivacyToggleKey>("\"notifications\"").unwrap(),
            PrivacyToggleKey::Notifications
        );
        assert!(serde_json::from_str::<PrivacyToggleKey>("\"theme\"").is_err());
        assert!(serde_json::from_str::<PrivacyToggleKey>("\"redact_mode\"").is_err());
    }

    #[test]
    fn quick_toggles_and_dnd_resume_sanitization() {
        assert_eq!(sanitize_quick_toggles(None), None);
        assert_eq!(sanitize_quick_toggles(Some(vec![])), None);
        assert_eq!(
            sanitize_quick_toggles(Some(vec!["bogus".into(), "launchAtLogin".into()])),
            None
        );
        assert_eq!(
            sanitize_quick_toggles(Some(vec![
                "dnd".into(),
                "darkMode".into(),
                "dnd".into(),
                "invalid".into(),
                "notifications".into(),
            ])),
            Some(vec![
                "dnd".into(),
                "darkMode".into(),
                "notifications".into(),
            ])
        );

        assert_eq!(
            sanitize_dnd_resume(Some(DndResume {
                resume_at_ms: 0,
                restore_mute_until: -1,
            })),
            None
        );
        assert_eq!(
            sanitize_dnd_resume(Some(DndResume {
                resume_at_ms: 2_000_000_000_000,
                restore_mute_until: 0,
            })),
            None
        );
        let indefinite = DndResume {
            resume_at_ms: 2_000_000_000_000,
            restore_mute_until: -1,
        };
        assert_eq!(
            sanitize_dnd_resume(Some(indefinite.clone())),
            Some(indefinite.clone())
        );
        assert_eq!(dnd_resume_mute_ms(&indefinite, 2_000_000_000_500), Some(-1));

        let timed = DndResume {
            resume_at_ms: 1_700_000_000_000,
            restore_mute_until: 1_700_003_600,
        };
        assert_eq!(
            dnd_resume_mute_ms(&timed, 1_700_000_000_000),
            Some(3_600_000)
        );
        assert_eq!(dnd_resume_mute_ms(&timed, 1_700_003_590_000), None);
    }

    #[test]
    fn shortcut_hint_delay_and_hide_sidebar_toggle_roundtrip_and_patch() {
        let def = Settings::default();
        assert_eq!(def.shortcut_hint_delay_ms, None);
        assert!(!def.hide_sidebar_toggle);

        // Sanitizer clamps >1000 to 1000 and preserves 0 (Off) and None (default).
        assert_eq!(sanitize_shortcut_hint_delay_ms(None), None);
        assert_eq!(sanitize_shortcut_hint_delay_ms(Some(0)), Some(0));
        assert_eq!(sanitize_shortcut_hint_delay_ms(Some(60)), Some(60));
        assert_eq!(sanitize_shortcut_hint_delay_ms(Some(1000)), Some(1000));
        assert_eq!(sanitize_shortcut_hint_delay_ms(Some(1500)), Some(1000));

        // Serde omits shortcutHintDelayMs when None, preserves Some(0) and hideSidebarToggle.
        let def_json = serde_json::to_string(&def).unwrap();
        assert!(!def_json.contains("shortcutHintDelayMs"));
        let decoded_empty: Settings = serde_json::from_str("{}").unwrap();
        assert_eq!(decoded_empty.shortcut_hint_delay_ms, None);
        assert!(!decoded_empty.hide_sidebar_toggle);

        let off = Settings {
            shortcut_hint_delay_ms: Some(0),
            hide_sidebar_toggle: true,
            ..Default::default()
        };
        let off_json = serde_json::to_string(&off).unwrap();
        assert!(off_json.contains("\"shortcutHintDelayMs\":0"));
        assert!(off_json.contains("\"hideSidebarToggle\":true"));
        let decoded_off: Settings = serde_json::from_str(&off_json).unwrap();
        assert_eq!(decoded_off.shortcut_hint_delay_ms, Some(0));
        assert!(decoded_off.hide_sidebar_toggle);

        // Minimal delta patches only emit changed fields.
        let mut with_delay = def.clone();
        with_delay.shortcut_hint_delay_ms = Some(60);
        let delay_delta = build_settings_patch_json(
            &def,
            &with_delay,
            false,
            || panic!("theme builder must not run"),
            || panic!("font builder must not run"),
        )
        .expect("shortcutHintDelayMs delta expected");
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&delay_delta).unwrap(),
            serde_json::json!({ "shortcutHintDelayMs": 60 })
        );

        let mut with_hidden = def.clone();
        with_hidden.hide_sidebar_toggle = true;
        let hidden_delta = build_settings_patch_json(
            &def,
            &with_hidden,
            false,
            || panic!("theme builder must not run"),
            || panic!("font builder must not run"),
        )
        .expect("hideSidebarToggle delta expected");
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&hidden_delta).unwrap(),
            serde_json::json!({ "hideSidebarToggle": true })
        );
    }

    #[test]
    fn composer_formatting_defaults_sanitization_and_shortcuts() {
        let def = Settings::default();
        assert!(def.composer_formatting);
        assert_eq!(def.composer_auto_wrap_symbols, vec!["`", "*", "_", "~"]);

        // Empty JSON uses defaults.
        let decoded: Settings = serde_json::from_str("{}").unwrap();
        assert!(decoded.composer_formatting);
        assert_eq!(decoded.composer_auto_wrap_symbols, vec!["`", "*", "_", "~"]);

        // Explicit empty vec is preserved when the user disables all four symbols.
        assert_eq!(
            sanitize_composer_auto_wrap_symbols(vec![]),
            Vec::<String>::new()
        );

        // Duplicates and invalid symbols are stripped while keeping valid order.
        assert_eq!(
            sanitize_composer_auto_wrap_symbols(vec![
                "*".into(),
                "invalid".into(),
                "`".into(),
                "*".into(),
                ">".into(),
                "~".into(),
            ]),
            vec!["*", "`", "~"]
        );

        // Formatting shortcut IDs are rebindable and survive sanitization.
        let mut raw = BTreeMap::new();
        raw.insert("format-bold".into(), "Ctrl+KeyB".into());
        raw.insert("format-italic".into(), "Ctrl+KeyI".into());
        raw.insert("format-strikethrough".into(), "Ctrl+Shift+KeyS".into());
        raw.insert("format-code".into(), "Ctrl+Backquote".into());
        raw.insert("format-code-block".into(), "Ctrl+Shift+Backquote".into());
        raw.insert("format-excerpt".into(), "Ctrl+Shift+Period".into());
        let cleaned = sanitize_shortcut_bindings(raw);
        assert_eq!(cleaned.len(), 6);
        assert_eq!(
            cleaned.get("format-code").map(String::as_str),
            Some("Ctrl+Backquote")
        );
        assert_eq!(
            cleaned.get("format-excerpt").map(String::as_str),
            Some("Ctrl+Shift+Period")
        );

        // Patch JSON emits deltas for composerFormatting and composerAutoWrapSymbols.
        let mut next = def.clone();
        next.composer_formatting = false;
        next.composer_auto_wrap_symbols = vec!["`".into()];
        let delta = build_settings_patch_json(
            &def,
            &next,
            false,
            || panic!("theme builder must not run"),
            || panic!("font builder must not run"),
        )
        .expect("composer formatting delta expected");
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&delta).unwrap(),
            serde_json::json!({
                "composerFormatting": false,
                "composerAutoWrapSymbols": ["`"]
            })
        );
    }

    #[test]
    fn badge_style_defaults_normalization_and_roundtrip() {
        // Legacy configs without badgeStyle preserve badge=false and default badgeStyle to "number".
        let legacy_off: Settings = serde_json::from_str(r#"{"badge": false}"#).unwrap();
        assert!(!legacy_off.badge);
        assert_eq!(legacy_off.badge_style, "number");

        let legacy_on: Settings = serde_json::from_str(r#"{"badge": true}"#).unwrap();
        assert!(legacy_on.badge);
        assert_eq!(legacy_on.badge_style, "number");

        // Invalid or empty values normalize back to "number".
        assert_eq!(normalize_badge_style("dot"), "dot");
        assert_eq!(normalize_badge_style("  dot  "), "dot");
        assert_eq!(normalize_badge_style("number"), "number");
        assert_eq!(normalize_badge_style(""), "number");
        assert_eq!(normalize_badge_style("invalid"), "number");
        assert_eq!(normalize_badge_style("DOT"), "number");

        // Roundtrip both "dot" and "number" using camelCase JSON keys.
        for style in ["dot", "number"] {
            let s = Settings {
                badge: true,
                badge_style: style.to_string(),
                ..Default::default()
            };
            let json = serde_json::to_string(&s).unwrap();
            let val: serde_json::Value = serde_json::from_str(&json).unwrap();
            assert_eq!(val["badgeStyle"], style);
            let decoded: Settings = serde_json::from_str(&json).unwrap();
            assert_eq!(decoded.badge_style, style);
            assert!(decoded.badge);
        }
    }

    #[test]
    fn stock_accent_sanitization_roundtrip_and_patch() {
        // Default settings omit stockAccent on serialization.
        let def = Settings::default();
        assert_eq!(def.stock_accent, None);
        let serialized = serde_json::to_value(&def).unwrap();
        assert!(serialized.get("stockAccent").is_none());

        // Entirely default or invalid StockAccentSettings collapses back to None.
        let defaults_only = StockAccentSettings {
            base_hex: Some("not-a-color".into()),
            tint_intensity: Some("balanced".into()),
            bubble_scope: Some("default-chats".into()),
            apply_to_messa_menus: Some(true),
            apply_to_settings: Some(false),
            buttons_icons_hex: Some("#123456; body { color: red }".into()),
            links_highlights_hex: Some("url(javascript:alert(1))".into()),
            bubbles_hex: Some("".into()),
        };
        assert_eq!(sanitize_stock_accent(Some(defaults_only)), None);

        // Valid 3-digit and 6-digit hexes normalize to lowercase #rrggbb; CSS injection rejected.
        let mixed = StockAccentSettings {
            base_hex: Some("  #F6A68C ".into()),
            tint_intensity: Some("vivid".into()),
            bubble_scope: Some("all-chats".into()),
            apply_to_messa_menus: Some(false),
            apply_to_settings: Some(true),
            buttons_icons_hex: Some("#AbC".into()),
            links_highlights_hex: Some("0d9488".into()),
            bubbles_hex: Some("#ff0000 !important".into()),
        };
        let cleaned = sanitize_stock_accent(Some(mixed)).expect("valid accent expected");
        assert_eq!(
            cleaned,
            StockAccentSettings {
                base_hex: Some("#f6a68c".into()),
                tint_intensity: Some("vivid".into()),
                bubble_scope: Some("all-chats".into()),
                apply_to_messa_menus: Some(false),
                apply_to_settings: Some(true),
                buttons_icons_hex: Some("#aabbcc".into()),
                links_highlights_hex: Some("#0d9488".into()),
                bubbles_hex: None,
            }
        );

        // Round-trip serialization preserves camelCase keys and omits None fields.
        let json = serde_json::to_value(&cleaned).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "baseHex": "#f6a68c",
                "tintIntensity": "vivid",
                "bubbleScope": "all-chats",
                "applyToMessaMenus": false,
                "applyToSettings": true,
                "buttonsIconsHex": "#aabbcc",
                "linksHighlightsHex": "#0d9488"
            })
        );
        let reparsed: StockAccentSettings = serde_json::from_value(json).unwrap();
        assert_eq!(reparsed, cleaned);

        // Patch JSON emits minimal delta for stockAccent without running theme/font builders.
        let mut next = def.clone();
        next.stock_accent = Some(cleaned.clone());
        let delta = build_settings_patch_json(
            &def,
            &next,
            false,
            || panic!("theme builder must not run"),
            || panic!("font builder must not run"),
        )
        .expect("stockAccent delta expected");
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&delta).unwrap(),
            serde_json::json!({ "stockAccent": cleaned })
        );

        // Resetting back to None emits explicit null patch so the page tears down <style id="fmess-accent">.
        let reset_delta = build_settings_patch_json(
            &next,
            &def,
            false,
            || panic!("theme builder must not run"),
            || panic!("font builder must not run"),
        )
        .expect("stockAccent reset delta expected");
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&reset_delta).unwrap(),
            serde_json::json!({ "stockAccent": null })
        );
    }
}
