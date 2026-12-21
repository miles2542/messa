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

#[cfg(debug_assertions)]
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CapturedNotification {
    pub id: i32,
    pub title: String,
    pub body: String,
    pub sound: bool,
    pub is_test: bool,
}

#[cfg(debug_assertions)]
static CAPTURED_NOTIFICATIONS: std::sync::Mutex<Vec<CapturedNotification>> =
    std::sync::Mutex::new(Vec::new());

#[cfg(debug_assertions)]
fn capture_notification(id: i32, title: &str, body: &str, sound: bool, is_test: bool) {
    if let Ok(mut list) = CAPTURED_NOTIFICATIONS.lock() {
        list.push(CapturedNotification {
            id,
            title: title.to_owned(),
            body: body.to_owned(),
            sound,
            is_test,
        });
    }
    eprintln!("[notify-captured] #{id} (test={is_test}, sound={sound}): {title}");
}

#[cfg(debug_assertions)]
fn should_capture_synthetic() -> bool {
    crate::test_env::active().is_some_and(|env| env.aumid.is_none())
}

/// Called by inject.js whenever the page creates a web `Notification`. `icon`
/// is its picture and `image` a photo in the message (base64); `message`
/// says who wrote in which chat, when the page knows. `sound`: it rings with
/// the system's sound (Windows only; see inject.js shouldRing).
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
) -> Result<(), String> {
    #[cfg(debug_assertions)]
    eprintln!(
        "[fmess] notify #{id}: {title} (thread {:?}, group {}, sound {})",
        message.as_ref().map(|message| &message.thread),
        message
            .as_ref()
            .is_some_and(|message| message.group.is_some()),
        sound.unwrap_or(false)
    );
    let settings = settings::current(&app);
    if !settings.notifications {
        return Ok(());
    }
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
        capture_notification(id, &title, &body, sound.unwrap_or(false), false);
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
        capture_notification(0, title, body, settings::messenger_sounds_on(&app), true);
        return Ok(());
    }
    // It rings as a message's would.
    let builder = app.notification().builder().title(title).body(body);
    with_sound(builder, settings::messenger_sounds_on(&app))
        .show()
        .map_err(|err| err.to_string())
}

/// Windows shows notifications only from apps it knows by their app ID
/// (AppUserModelID): the installer's Start menu shortcut carries it, but the
/// MSI's doesn't, and a copy run from elsewhere has none. So fMess registers
/// the ID itself, with its name and icon, and runs under it. The name is the
/// one at the top of each notification: the App name from Settings.
#[cfg(windows)]
pub fn register_app_id<R: Runtime>(app: &AppHandle<R>, name: &str) {
    use windows_sys::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;

    #[cfg(debug_assertions)]
    let raw_id = if let Some(env) = crate::test_env::active() {
        let Some(aumid) = env.aumid.as_deref() else {
            eprintln!("[test-env] skipped AUMID registration");
            return;
        };
        aumid.to_owned()
    } else {
        app.config().identifier.clone()
    };
    #[cfg(not(debug_assertions))]
    let raw_id = app.config().identifier.clone();

    let id = raw_id.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
    unsafe { SetCurrentProcessExplicitAppUserModelID(id.as_ptr()) };
    name_app_id(app, name);
}

/// Writes the app ID's name and icon where Windows reads them for each
/// notification; called again when the App name changes in Settings.
#[cfg(windows)]
pub fn name_app_id<R: Runtime>(app: &AppHandle<R>, name: &str) {
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_WRITE,
        REG_OPTION_NON_VOLATILE, REG_SZ,
    };

    #[cfg(debug_assertions)]
    let id = if let Some(env) = crate::test_env::active() {
        let Some(aumid) = env.aumid.as_deref() else {
            return;
        };
        aumid.to_owned()
    } else {
        app.config().identifier.clone()
    };
    #[cfg(not(debug_assertions))]
    let id = app.config().identifier.clone();

    let wide = |text: &str| text.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
    let icon = app
        .path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join("notification-icon.png"));
    if let Some(icon) = &icon {
        let _ = icon.parent().map(std::fs::create_dir_all);
        let _ = std::fs::write(icon, include_bytes!("../icons/128x128@2x.png"));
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
            KEY_WRITE,
            std::ptr::null(),
            &mut key,
            std::ptr::null_mut(),
        );
        if opened != 0 {
            return;
        }
        let set = |value_name: &str, value: &str| {
            let value_name = wide(value_name);
            let value = wide(value);
            RegSetValueExW(
                key,
                value_name.as_ptr(),
                0,
                REG_SZ,
                value.as_ptr().cast(),
                (value.len() * 2) as u32,
            );
        };
        set("DisplayName", name);
        if let Some(icon) = icon {
            set("IconUri", &icon.to_string_lossy());
        }
        RegCloseKey(key);
    }
}

/// Called by inject.js when a chat is read in Messa. Currently a no-op on Windows.
#[tauri::command]
pub fn clear_notifications(thread: String) {
    let _ = thread;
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
