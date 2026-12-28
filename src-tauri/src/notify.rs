use std::{collections::VecDeque, sync::Mutex};

use serde::Deserialize;
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_notification::NotificationExt;

use crate::{
    i18n::{self, pick, Lang},
    settings, show_main_window, MAIN_WINDOW,
};

/// Who wrote a message and in which chat, as inject.js reads them from
/// Messenger. Extra fields sent by the page are ignored here.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    // Only logged in debug builds, but kept for IPC deserialization.
    #[cfg_attr(not(debug_assertions), allow(dead_code))]
    thread: String,
    #[cfg_attr(not(debug_assertions), allow(dead_code))]
    group: Option<Group>,
}

#[derive(Deserialize)]
pub struct Group {}

/// Bounded set of notification tags already shown since Messa started.
/// Prevents duplicate toasts across mid-flight reloads or secondary windows.
struct Shown(VecDeque<String>);

static SHOWN: Mutex<Shown> = Mutex::new(Shown(VecDeque::new()));

impl Shown {
    const KEPT: usize = 500;

    fn add(&mut self, tag: &str) -> bool {
        if self.0.iter().any(|shown| shown == tag) {
            return false;
        }
        if self.0.len() == Self::KEPT {
            self.0.pop_front();
        }
        self.0.push_back(tag.to_owned());
        true
    }
}

#[cfg(debug_assertions)]
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CapturedNotification {
    pub id: i32,
    pub title: String,
    pub body: String,
    pub sound: bool,
    pub is_test: bool,
    pub tag: Option<String>,
}

#[cfg(debug_assertions)]
static CAPTURED_NOTIFICATIONS: std::sync::Mutex<Vec<CapturedNotification>> =
    std::sync::Mutex::new(Vec::new());

#[cfg(debug_assertions)]
fn capture_notification(
    id: i32,
    title: &str,
    body: &str,
    sound: bool,
    is_test: bool,
    tag: Option<&str>,
) {
    if let Ok(mut list) = CAPTURED_NOTIFICATIONS.lock() {
        list.push(CapturedNotification {
            id,
            title: title.to_owned(),
            body: body.to_owned(),
            sound,
            is_test,
            tag: tag.map(str::to_owned),
        });
    }
    eprintln!("[notify-captured] #{id} (test={is_test}, sound={sound}, tag={tag:?}): {title}");
}

#[cfg(debug_assertions)]
fn should_capture_synthetic() -> bool {
    crate::test_env::active().is_some_and(|env| env.aumid.is_none())
}

/// Called by inject.js whenever the page creates a web `Notification`.
/// `sound` rings with the system's sound (Windows only; see inject.js shouldRing).
/// `icon`, `image`, and `message` are kept optional and ignored for backward compatibility.
// A command's arguments are the fields the page sends.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn notify<R: Runtime>(
    app: AppHandle<R>,
    id: i32,
    title: String,
    body: String,
    icon: Option<String>,
    image: Option<String>,
    message: Option<Message>,
    sound: Option<bool>,
    tag: Option<String>,
) -> Result<(), String> {
    let settings = settings::current(&app);
    if !settings.notifications {
        return Ok(());
    }
    if tag
        .as_deref()
        .is_some_and(|t| !t.is_empty() && !SHOWN.lock().unwrap_or_else(|e| e.into_inner()).add(t))
    {
        return Ok(());
    }
    #[cfg(debug_assertions)]
    eprintln!(
        "[messa] notify #{id}: {title} (thread {:?}, group {}, sound {}, tag {:?})",
        message.as_ref().map(|message| &message.thread),
        message
            .as_ref()
            .is_some_and(|message| message.group.is_some()),
        sound.unwrap_or(false),
        tag.as_deref()
    );
    // What a notification says when it may not show the sender and message.
    let new_message = pick(
        Lang::from_setting(settings.language.as_deref()),
        "New message",
        "Tin nhắn mới",
    );
    let _ = (icon, image, message);
    let (title, body) = if settings.notification_preview {
        (title, body)
    } else {
        (settings.app_name().to_owned(), new_message.to_owned())
    };
    #[cfg(debug_assertions)]
    if should_capture_synthetic() {
        capture_notification(
            id,
            &title,
            &body,
            sound.unwrap_or(false),
            false,
            tag.as_deref(),
        );
        return Ok(());
    }
    let builder = app.notification().builder().id(id).title(title).body(body);
    with_sound(builder, sound.unwrap_or(false))
        .show()
        .map_err(|err| err.to_string())
}

/// A Windows notification with no sound named plays none (tauri-plugin-
/// notification's toast says `<audio silent="true"/>`); "Default" is Windows'
/// own notification sound, as a browser's notifications use. Elsewhere
/// notifications stay silent: Messenger plays its own sound in the page.
fn with_sound<R: Runtime>(
    builder: tauri_plugin_notification::NotificationBuilder<R>,
    sound: bool,
) -> tauri_plugin_notification::NotificationBuilder<R> {
    if cfg!(windows) && sound {
        builder.sound("Default")
    } else {
        builder
    }
}

/// The Settings window's Send Test Notification: shows one through the same
/// path messages use, and says what went wrong when it can.
#[tauri::command]
pub fn test_notification<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    let settings = settings::current(&app);
    let (title, body) = (
        settings.app_name(),
        pick(
            i18n::current(&app),
            "Notifications are working.",
            "Thông báo đã hoạt động.",
        ),
    );
    #[cfg(debug_assertions)]
    if should_capture_synthetic() {
        capture_notification(
            0,
            title,
            body,
            settings::messenger_sounds_on(&app),
            true,
            None,
        );
        return Ok(());
    }
    // It rings as a message's would.
    let builder = app.notification().builder().title(title).body(body);
    with_sound(builder, settings::messenger_sounds_on(&app))
        .show()
        .map_err(|err| err.to_string())
}

#[cfg(windows)]
fn resolve_app_id<R: Runtime>(app: &AppHandle<R>) -> Option<String> {
    #[cfg(debug_assertions)]
    if let Some(env) = crate::test_env::active() {
        return env.aumid.clone();
    }
    #[cfg(debug_assertions)]
    if crate::probe::probe_profile().is_some() {
        return None;
    }
    Some(app.config().identifier.clone())
}

#[cfg(windows)]
pub fn has_app_id<R: Runtime>(app: &AppHandle<R>) -> bool {
    resolve_app_id(app).is_some()
}

#[cfg(windows)]
fn resolve_icon_target<R: Runtime>(
    app: &AppHandle<R>,
    key: &str,
) -> (String, Option<std::path::PathBuf>) {
    let file_name = format!("notification-icon-{key}.png");
    let icon = app
        .path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join(&file_name));
    (file_name, icon)
}

#[cfg(any(windows, test))]
const DEFAULT_ICON_BYTES: &[u8] = include_bytes!("../icons/128x128@2x.png");

#[cfg(any(windows, test))]
fn resolve_icon_bytes(png: Option<&[u8]>) -> &[u8] {
    png.unwrap_or(DEFAULT_ICON_BYTES)
}

#[cfg(any(windows, test))]
fn mirror_notification_icons(dir: &std::path::Path, file_name: &str, icon_bytes: &[u8]) {
    let _ = std::fs::create_dir_all(dir);
    let mut names = std::collections::BTreeSet::from([
        file_name.to_owned(),
        "notification-icon.png".to_owned(),
    ]);
    let themes = crate::themes::BUILT_IN.iter().map(|(id, _)| *id);
    names.extend(
        themes
            .chain(["default"])
            .map(|key| format!("notification-icon-{key}.png")),
    );
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let candidate = entry.file_name().to_string_lossy().into_owned();
        if candidate.starts_with("notification-icon") && candidate.ends_with(".png") {
            names.insert(candidate);
        }
    }
    for target_name in names {
        let target = dir.join(target_name);
        let up_to_date = std::fs::metadata(&target)
            .is_ok_and(|meta| meta.len() == icon_bytes.len() as u64)
            && std::fs::read(&target).is_ok_and(|existing| existing == icon_bytes);
        if !up_to_date {
            let _ = std::fs::write(&target, icon_bytes);
        }
    }
}

/// Windows shows notifications only from apps it knows by their app ID
/// (AppUserModelID): the installer's Start menu shortcut carries it, but the
/// MSI's doesn't, and a copy run from elsewhere has none. So Messa registers
/// the ID itself, with its name and icon, and runs under it. The name is the
/// one at the top of each notification: the App name from Settings.
#[cfg(windows)]
pub fn register_app_id<R: Runtime>(
    app: &AppHandle<R>,
    name: &str,
    prepared: &mut crate::icon::BootIcon,
) {
    use windows_sys::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;

    let Some(raw_id) = resolve_app_id(app) else {
        #[cfg(debug_assertions)]
        eprintln!("[test-env] skipped AUMID registration");
        return;
    };

    let id = raw_id.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
    unsafe { SetCurrentProcessExplicitAppUserModelID(id.as_ptr()) };

    let (key, png) = prepared.take_notification_icon();
    let (file_name, icon) = resolve_icon_target(app, &key);
    let name = name.to_owned();
    // Keep synthetic/toast-smoke registration synchronous so tests observe
    // the HKCU key deterministically before probing settings.
    let gen = APP_ID_NAME_GEN.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    #[cfg(debug_assertions)]
    let sync = crate::test_env::is_active();
    #[cfg(not(debug_assertions))]
    let sync = false;
    if sync {
        sync_app_id(
            &raw_id,
            icon.as_deref(),
            &file_name,
            png.as_deref(),
            &name,
            gen,
        );
    } else {
        std::thread::spawn(move || {
            sync_app_id(
                &raw_id,
                icon.as_deref(),
                &file_name,
                png.as_deref(),
                &name,
                gen,
            );
        });
    }
}

/// Refreshes the AppUserModelId notification icon and name on Windows.
#[cfg(windows)]
pub fn refresh_icon<R: Runtime>(app: &AppHandle<R>) {
    let settings = settings::current(app);
    name_app_id(app, settings.app_name());
}

/// Writes the app ID's name and icon where Windows reads them for each
/// notification; called again when the App name or icon changes in Settings.
/// Windows 11 keeps reading the icon at the first path it cached for the app ID,
/// so the active icon is mirrored to every `notification-icon*.png` filename.
#[cfg(windows)]
pub fn name_app_id<R: Runtime>(app: &AppHandle<R>, name: &str) {
    let Some(id) = resolve_app_id(app) else {
        return;
    };
    let (key, png) = crate::icon::notification_icon(app);
    let (file_name, icon) = resolve_icon_target(app, &key);
    let gen = APP_ID_NAME_GEN.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    sync_app_id(&id, icon.as_deref(), &file_name, png.as_deref(), name, gen);
}

#[cfg(windows)]
static APP_ID_SYNC_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
#[cfg(windows)]
static APP_ID_NAME_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

#[cfg(windows)]
fn sync_app_id(
    id: &str,
    icon: Option<&std::path::Path>,
    file_name: &str,
    png: Option<&[u8]>,
    name: &str,
    gen: u64,
) {
    let _guard = APP_ID_SYNC_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if APP_ID_NAME_GEN.load(std::sync::atomic::Ordering::SeqCst) != gen {
        return;
    }
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegQueryValueExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER,
        KEY_QUERY_VALUE, KEY_SET_VALUE, REG_OPTION_NON_VOLATILE, REG_SZ, REG_VALUE_TYPE,
    };

    let icon_bytes = resolve_icon_bytes(png);
    let wide = |text: &str| text.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
    if let Some(dir) = icon.and_then(std::path::Path::parent) {
        mirror_notification_icons(dir, file_name, icon_bytes);
    }
    unsafe {
        let mut key: HKEY = std::ptr::null_mut();
        let path = wide(&format!(r"Software\Classes\AppUserModelId\{id}"));
        let opened = RegCreateKeyExW(
            HKEY_CURRENT_USER,
            path.as_ptr(),
            0,
            std::ptr::null(),
            REG_OPTION_NON_VOLATILE,
            KEY_QUERY_VALUE | KEY_SET_VALUE,
            std::ptr::null(),
            &mut key,
            std::ptr::null_mut(),
        );
        if opened != 0 {
            return;
        }
        let set_if_changed = |value_name: &str, value: &str| {
            let value_name = wide(value_name);
            let value = wide(value);
            let expected_bytes = (value.len() * 2) as u32;
            let mut val_type: REG_VALUE_TYPE = 0;
            let mut byte_len: u32 = 0;
            let queried = RegQueryValueExW(
                key,
                value_name.as_ptr(),
                std::ptr::null(),
                &mut val_type,
                std::ptr::null_mut(),
                &mut byte_len,
            );
            if queried == 0 && val_type == REG_SZ && byte_len == expected_bytes {
                let mut buf = vec![0u16; value.len()];
                let mut read_len = expected_bytes;
                let read = RegQueryValueExW(
                    key,
                    value_name.as_ptr(),
                    std::ptr::null(),
                    &mut val_type,
                    buf.as_mut_ptr().cast(),
                    &mut read_len,
                );
                if read == 0 && val_type == REG_SZ && read_len == expected_bytes && buf == value {
                    return;
                }
            }
            RegSetValueExW(
                key,
                value_name.as_ptr(),
                0,
                REG_SZ,
                value.as_ptr().cast(),
                expected_bytes,
            );
        };
        set_if_changed("DisplayName", name);
        if let Some(icon) = icon {
            set_if_changed("IconUri", &icon.to_string_lossy());
        }
        RegCloseKey(key);
    }
}

/// A click on a notification brings Messa forward and replays the click in
/// the page, so Messenger's own handler opens the right conversation.
pub fn route_clicks<R: Runtime>(app: &AppHandle<R>) -> tauri_plugin_notification::Result<()> {
    let handle = app.clone();
    app.notification().on_action(move |action| {
        if action.action_id() != "tap" {
            return;
        }
        if let Some(notification) = action.notification() {
            open_clicked(&handle, notification.id(), None);
        }
    })
}

fn open_clicked<R: Runtime>(app: &AppHandle<R>, id: i32, thread: Option<String>) {
    let app_for_main = app.clone();
    // Clicks arrive on a background thread.
    let _ = app.run_on_main_thread(move || {
        show_main_window(&app_for_main);
        if let Some(window) = app_for_main.get_webview_window(MAIN_WINDOW) {
            let thread = serde_json::to_string(&thread).expect("JSON serializes");
            let _ = window.eval(format!(
                "window.__fmessNotificationClicked?.({id}, {thread})"
            ));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tag_is_shown_once() {
        let mut shown = Shown(VecDeque::new());
        assert!(shown.add("mid.1"));
        assert!(shown.add("mid.2"));
        assert!(!shown.add("mid.1"));
        for n in 3..Shown::KEPT + 3 {
            assert!(shown.add(&format!("mid.{n}")));
        }
        assert_eq!(shown.0.len(), Shown::KEPT);
        assert!(!shown.add("mid.3"));
        assert!(shown.add("mid.1"));
    }

    #[test]
    fn resolve_icon_bytes_uses_embedded_default_when_none() {
        assert_eq!(resolve_icon_bytes(None), DEFAULT_ICON_BYTES);
        let override_bytes = b"custom-png-bytes";
        assert_eq!(resolve_icon_bytes(Some(override_bytes)), override_bytes);
    }

    #[test]
    fn mirror_notification_icons_preserves_legacy_aliases_and_existing_variants() {
        struct TempDir(std::path::PathBuf);
        impl Drop for TempDir {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("clock")
            .as_nanos();
        let dir = TempDir(std::env::temp_dir().join(format!(
            "messa-notify-mirror-{}-{nanos}",
            std::process::id()
        )));
        std::fs::create_dir_all(&dir.0).expect("create temp dir");
        let historical = dir.0.join("notification-icon-oldvariant.png");
        std::fs::write(&historical, b"stale").expect("write historical");

        let default_bytes = resolve_icon_bytes(None);
        mirror_notification_icons(&dir.0, "notification-icon-default.png", default_bytes);

        let mut expected = vec![
            "notification-icon.png".to_string(),
            "notification-icon-default.png".to_string(),
            "notification-icon-oldvariant.png".to_string(),
        ];
        for (id, _) in crate::themes::BUILT_IN {
            expected.push(format!("notification-icon-{id}.png"));
        }
        for name in &expected {
            assert_eq!(
                std::fs::read(dir.0.join(name)).expect("read alias"),
                default_bytes,
                "{name} should match default bytes"
            );
        }

        let custom = b"override-png";
        mirror_notification_icons(&dir.0, "notification-icon-teams.deadbeef.png", custom);
        expected.push("notification-icon-teams.deadbeef.png".to_string());
        for name in &expected {
            assert_eq!(
                std::fs::read(dir.0.join(name)).expect("read updated alias"),
                custom,
                "{name} should be updated to override bytes"
            );
        }
    }
}
