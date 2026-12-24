//! Signed updates from GitHub releases (see `plugins.updater` in
//! `tauri.conf.json`); the release workflow signs each installer, and Messa
//! installs only what carries that signature. All update status and actions
//! render inline inside the Settings window (with a subtle indicator on the
//! main window's account avatar when a background check finds a new version)
//! rather than spawning native OS popup dialogs.

use std::{
    path::Path,
    sync::{Mutex, OnceLock},
    time::Duration,
};

use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::{
    i18n::{self, Lang},
    webview::{self, SETTINGS_WINDOW},
    MAIN_WINDOW,
};

/// Wait briefly after launch so the Messenger window loads first.
const INITIAL_DELAY: Duration = Duration::from_secs(20);

/// Messa often runs for days from the tray, so it looks again periodically.
const CHECK_EVERY: Duration = Duration::from_secs(12 * 60 * 60);

/// Portable Windows executables (`Messa-windows-portable.exe`) open the
/// portable download URL instead of running the installer. Detected once at
/// runtime (so release CI doesn't have to compile a second binary) by checking
/// for an explicit `MESSA_PORTABLE` override, a `portable` filename, a sibling
/// NSIS `uninstall.exe`, or a matching Windows Uninstall registry entry.
const PORTABLE_DOWNLOAD: &str =
    "https://github.com/miles2542/messa/releases/latest/download/Messa-windows-portable.exe";

fn env_portable_override() -> bool {
    option_env!("MESSA_PORTABLE").is_some()
        || std::env::var_os("MESSA_PORTABLE").is_some_and(|v| !v.is_empty() && v != "0")
}

fn split_path_components(raw: &str) -> (&str, &str) {
    let trimmed = raw.trim().trim_matches('"');
    let without_verbatim = trimmed.strip_prefix(r"\\?\").unwrap_or(trimmed);
    let cleaned = without_verbatim.trim_end_matches(['\\', '/']);
    match cleaned.rfind(['\\', '/']) {
        Some(idx) => (&cleaned[..idx], &cleaned[idx + 1..]),
        None => ("", cleaned),
    }
}

fn normalize_dir_str(raw: &str) -> String {
    let trimmed = raw.trim().trim_matches('"');
    let without_verbatim = trimmed.strip_prefix(r"\\?\").unwrap_or(trimmed);
    without_verbatim
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_ascii_lowercase()
}

#[cfg(any(windows, test))]
fn dir_from_registry_value(value: &str, is_file_path: bool) -> Option<String> {
    let trimmed = value.trim().trim_matches('"');
    if trimmed.is_empty() {
        return None;
    }
    let dir = if is_file_path {
        let before_comma = trimmed
            .split(',')
            .next()
            .unwrap_or(trimmed)
            .trim()
            .trim_matches('"');
        let (parent, _) = split_path_components(before_comma);
        parent
    } else {
        trimmed
    };
    let normalized = normalize_dir_str(dir);
    (!normalized.is_empty()).then_some(normalized)
}

fn detect_portable_from(
    exe_path: &Path,
    has_uninstaller_sibling: bool,
    installed_dirs: &[String],
    debug_build: bool,
) -> bool {
    if env_portable_override() {
        return true;
    }
    let exe_str = exe_path.to_string_lossy();
    let (parent, file_name) = split_path_components(&exe_str);
    if file_name.to_ascii_lowercase().contains("portable") {
        return true;
    }
    if has_uninstaller_sibling {
        return false;
    }
    let exe_dir = normalize_dir_str(parent);
    if !exe_dir.is_empty() && installed_dirs.iter().any(|installed| installed == &exe_dir) {
        return false;
    }
    !debug_build
}

#[cfg(windows)]
fn registered_windows_install_dirs() -> Vec<String> {
    use windows_sys::Win32::{
        Foundation::{ERROR_NO_MORE_ITEMS, ERROR_SUCCESS},
        System::Registry::{
            RegCloseKey, RegEnumKeyExW, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER,
            HKEY_LOCAL_MACHINE, KEY_READ, REG_EXPAND_SZ, REG_SZ,
        },
    };

    fn to_wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn read_reg_string(hkey: HKEY, name: &str) -> Option<String> {
        let wide_name = to_wide(name);
        let mut reg_type = 0u32;
        let mut bytes = 0u32;
        let status = unsafe {
            RegQueryValueExW(
                hkey,
                wide_name.as_ptr(),
                std::ptr::null_mut(),
                &mut reg_type,
                std::ptr::null_mut(),
                &mut bytes,
            )
        };
        if status != ERROR_SUCCESS || bytes < 2 || (reg_type != REG_SZ && reg_type != REG_EXPAND_SZ)
        {
            return None;
        }
        let mut buf = vec![0u16; (bytes as usize).div_ceil(2)];
        let mut read_bytes = (buf.len() * 2) as u32;
        let status = unsafe {
            RegQueryValueExW(
                hkey,
                wide_name.as_ptr(),
                std::ptr::null_mut(),
                &mut reg_type,
                buf.as_mut_ptr().cast::<u8>(),
                &mut read_bytes,
            )
        };
        if status != ERROR_SUCCESS {
            return None;
        }
        let units = (read_bytes as usize / 2).min(buf.len());
        let len = buf[..units].iter().position(|&c| c == 0).unwrap_or(units);
        String::from_utf16(&buf[..len]).ok()
    }

    const UNINSTALL_ROOTS: &[(HKEY, &str)] = &[
        (
            HKEY_CURRENT_USER,
            r"Software\Microsoft\Windows\CurrentVersion\Uninstall",
        ),
        (
            HKEY_LOCAL_MACHINE,
            r"Software\Microsoft\Windows\CurrentVersion\Uninstall",
        ),
        (
            HKEY_LOCAL_MACHINE,
            r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall",
        ),
    ];

    let mut dirs = Vec::new();
    for &(root, subkey_path) in UNINSTALL_ROOTS {
        let wide_root = to_wide(subkey_path);
        let mut parent: HKEY = std::ptr::null_mut();
        if unsafe { RegOpenKeyExW(root, wide_root.as_ptr(), 0, KEY_READ, &mut parent) }
            != ERROR_SUCCESS
        {
            continue;
        }
        let mut index = 0u32;
        let mut name_buf = [0u16; 256];
        loop {
            let mut name_len = name_buf.len() as u32;
            let status = unsafe {
                RegEnumKeyExW(
                    parent,
                    index,
                    name_buf.as_mut_ptr(),
                    &mut name_len,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                )
            };
            index += 1;
            if status == ERROR_NO_MORE_ITEMS {
                break;
            }
            if status != ERROR_SUCCESS {
                continue;
            }
            let key_name = String::from_utf16_lossy(&name_buf[..name_len as usize]);
            let mut child: HKEY = std::ptr::null_mut();
            let wide_child = to_wide(&key_name);
            if unsafe { RegOpenKeyExW(parent, wide_child.as_ptr(), 0, KEY_READ, &mut child) }
                != ERROR_SUCCESS
            {
                continue;
            }
            let is_messa = key_name.eq_ignore_ascii_case("Messa")
                || read_reg_string(child, "DisplayName")
                    .is_some_and(|n| n.trim().eq_ignore_ascii_case("Messa"));
            if is_messa {
                if let Some(loc) = read_reg_string(child, "InstallLocation")
                    .and_then(|v| dir_from_registry_value(&v, false))
                {
                    dirs.push(loc);
                }
                if let Some(icon_dir) = read_reg_string(child, "DisplayIcon")
                    .and_then(|v| dir_from_registry_value(&v, true))
                {
                    dirs.push(icon_dir);
                }
            }
            unsafe {
                RegCloseKey(child);
            }
        }
        unsafe {
            RegCloseKey(parent);
        }
    }
    dirs
}

fn is_portable() -> bool {
    static PORTABLE: OnceLock<bool> = OnceLock::new();
    *PORTABLE.get_or_init(|| {
        #[cfg(windows)]
        {
            if env_portable_override() {
                return true;
            }
            let Ok(exe) = std::env::current_exe() else {
                return false;
            };
            let has_uninstaller = exe
                .parent()
                .is_some_and(|dir| dir.join("uninstall.exe").is_file());
            let installed_dirs = if has_uninstaller {
                Vec::new()
            } else {
                registered_windows_install_dirs()
            };
            detect_portable_from(
                &exe,
                has_uninstaller,
                &installed_dirs,
                cfg!(debug_assertions),
            )
        }
        #[cfg(not(windows))]
        {
            let _ = detect_portable_from;
            env_portable_override()
        }
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum UpdatePhase {
    Idle,
    Checking,
    UpToDate,
    Available,
    Downloading,
    Ready,
    Error,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateSnapshot {
    pub state: UpdatePhase,
    pub version: Option<String>,
    pub notes: Option<String>,
    pub progress: Option<u8>,
    pub error: Option<String>,
    pub portable: bool,
}

struct UpdateStore {
    phase: UpdatePhase,
    version: Option<String>,
    raw_notes: Option<String>,
    progress: Option<u8>,
    error: Option<String>,
    pending: Option<Update>,
    in_flight: bool,
}

impl Default for UpdateStore {
    fn default() -> Self {
        Self {
            phase: UpdatePhase::Idle,
            version: None,
            raw_notes: None,
            progress: None,
            error: None,
            pending: None,
            in_flight: false,
        }
    }
}

impl UpdateStore {
    fn snapshot(&self, lang: Lang) -> UpdateSnapshot {
        let notes = self
            .raw_notes
            .as_deref()
            .and_then(|raw| notes_in(raw, lang))
            .map(str::to_owned);
        UpdateSnapshot {
            state: self.phase,
            version: self.version.clone(),
            notes,
            progress: self.progress,
            error: self.error.clone(),
            portable: is_portable(),
        }
    }

    fn available_version(&self) -> Option<String> {
        match self.phase {
            UpdatePhase::Available | UpdatePhase::Ready => self.version.clone(),
            _ => None,
        }
    }
}

static STORE: OnceLock<Mutex<UpdateStore>> = OnceLock::new();

fn store() -> &'static Mutex<UpdateStore> {
    STORE.get_or_init(|| Mutex::new(UpdateStore::default()))
}

fn lock_store() -> std::sync::MutexGuard<'static, UpdateStore> {
    store().lock().unwrap_or_else(|err| err.into_inner())
}

fn snapshot_for<R: Runtime>(app: &AppHandle<R>) -> UpdateSnapshot {
    let lang = i18n::current(app);
    lock_store().snapshot(lang)
}

fn notify_settings<R: Runtime>(app: &AppHandle<R>) {
    let Some(window) = app.get_webview_window(SETTINGS_WINDOW) else {
        return;
    };
    let snap = snapshot_for(app);
    if let Ok(json) = serde_json::to_string(&snap) {
        let _ = window.eval(format!("window.__messaApplyUpdateStatus?.({json});"));
    }
}

fn notify_main<R: Runtime>(app: &AppHandle<R>) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW) else {
        return;
    };
    let version = lock_store().available_version();
    if let Ok(json) = serde_json::to_string(&version) {
        let _ = window.eval(format!("window.__messaSetUpdateAvailable?.({json});"));
    }
}

fn notify_all<R: Runtime>(app: &AppHandle<R>) {
    notify_settings(app);
    notify_main(app);
}

/// Re-applies any pending update indicator after the Messenger page reloads.
pub fn sync_main_window<R: Runtime>(app: &AppHandle<R>) {
    if lock_store().available_version().is_some() {
        notify_main(app);
    }
}

/// Looks for updates in the background: shortly after launch, then every
/// `CHECK_EVERY`. Disabled in debug builds so dev binaries never self-replace.
pub fn check_in_background<R: Runtime>(app: &AppHandle<R>) {
    if cfg!(debug_assertions) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(INITIAL_DELAY);
        loop {
            tauri::async_runtime::block_on(run_check(&app, false));
            std::thread::sleep(CHECK_EVERY);
        }
    });
}

/// Tray menu "Check for Updates…": opens/focuses Settings independently (even
/// when the main window is hidden in the tray) and runs the inline check there.
pub fn check_from_tray<R: Runtime>(app: &AppHandle<R>) {
    webview::open_settings_window(app);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = run_check(&app, true).await;
    });
}

/// Returns the current update status so Settings can hydrate immediately on open.
#[tauri::command]
pub fn get_update_status<R: Runtime>(app: AppHandle<R>) -> UpdateSnapshot {
    snapshot_for(&app)
}

/// Settings "Check for updates" button: checks inline and returns the outcome.
#[tauri::command]
pub async fn check_for_updates<R: Runtime>(app: AppHandle<R>) -> UpdateSnapshot {
    run_check(&app, true).await
}

/// Settings "Install & restart" / "Download" / "Restart to update" button.
#[tauri::command]
pub async fn install_update<R: Runtime>(app: AppHandle<R>) -> Result<UpdateSnapshot, String> {
    if is_portable() {
        app.opener()
            .open_url(PORTABLE_DOWNLOAD, None::<&str>)
            .map_err(|err| err.to_string())?;
        return Ok(snapshot_for(&app));
    }

    let (pending, already_ready) = {
        let mut s = lock_store();
        if s.phase == UpdatePhase::Ready {
            (None, true)
        } else if s.phase == UpdatePhase::Downloading {
            return Ok(s.snapshot(i18n::current(&app)));
        } else if let Some(update) = s.pending.take() {
            s.phase = UpdatePhase::Downloading;
            s.progress = Some(0);
            s.error = None;
            (Some(update), false)
        } else {
            (None, false)
        }
    };

    if already_ready {
        app.restart();
    }

    let Some(update) = pending else {
        return Ok(run_check(&app, true).await);
    };

    notify_settings(&app);

    let app_for_progress = app.clone();
    let downloaded_bytes = std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0));
    let last_pct = std::sync::Arc::new(std::sync::atomic::AtomicU8::new(0));
    let dl_counter = downloaded_bytes.clone();
    let pct_counter = last_pct.clone();

    let result = update
        .download_and_install(
            move |chunk_len, content_length| {
                let total_so_far = dl_counter
                    .fetch_add(chunk_len as u64, std::sync::atomic::Ordering::Relaxed)
                    + chunk_len as u64;
                let pct = progress_percent(total_so_far, content_length);
                if let Some(pct) = pct {
                    let prev = pct_counter.load(std::sync::atomic::Ordering::Relaxed);
                    if pct >= 100 || pct.saturating_sub(prev) >= 2 {
                        pct_counter.store(pct, std::sync::atomic::Ordering::Relaxed);
                        {
                            let mut s = lock_store();
                            if s.phase == UpdatePhase::Downloading {
                                s.progress = Some(pct);
                            }
                        }
                        notify_settings(&app_for_progress);
                    }
                }
            },
            || {},
        )
        .await;

    match result {
        Ok(()) => {
            {
                let mut s = lock_store();
                s.phase = UpdatePhase::Ready;
                s.progress = Some(100);
                s.error = None;
            }
            notify_all(&app);
            app.restart();
        }
        Err(err) => {
            let msg = err.to_string();
            {
                let mut s = lock_store();
                s.phase = UpdatePhase::Error;
                s.progress = None;
                s.error = Some(msg.clone());
            }
            notify_all(&app);
            Err(msg)
        }
    }
}

async fn run_check<R: Runtime>(app: &AppHandle<R>, manual: bool) -> UpdateSnapshot {
    {
        let mut s = lock_store();
        if s.in_flight || matches!(s.phase, UpdatePhase::Downloading | UpdatePhase::Ready) {
            return s.snapshot(i18n::current(app));
        }
        s.in_flight = true;
        if manual {
            s.phase = UpdatePhase::Checking;
            s.progress = None;
            s.error = None;
        }
    }
    if manual {
        notify_settings(app);
    }

    let found = match app.updater() {
        Ok(updater) => updater.check().await,
        Err(err) => Err(err),
    };

    let snap = {
        let mut s = lock_store();
        s.in_flight = false;
        match found {
            Ok(Some(update)) => {
                s.phase = UpdatePhase::Available;
                s.version = Some(update.version.clone());
                s.raw_notes = update.body.clone();
                s.progress = None;
                s.error = None;
                s.pending = Some(update);
            }
            Ok(None) => {
                s.pending = None;
                s.version = None;
                s.raw_notes = None;
                s.progress = None;
                s.error = None;
                s.phase = if manual {
                    UpdatePhase::UpToDate
                } else {
                    UpdatePhase::Idle
                };
            }
            Err(err) => {
                if manual {
                    s.phase = UpdatePhase::Error;
                    s.progress = None;
                    s.error = Some(err.to_string());
                } else {
                    #[cfg(debug_assertions)]
                    eprintln!("[messa] update check failed: {err}");
                }
            }
        }
        s.snapshot(i18n::current(app))
    };

    notify_all(app);
    snap
}

fn progress_percent(downloaded: u64, total: Option<u64>) -> Option<u8> {
    let total = total.filter(|&n| n > 0)?;
    let pct = downloaded.saturating_mul(100) / total;
    Some(pct.min(100) as u8)
}

/// Splits bilingual release notes on standalone `---` lines (LF or CRLF):
/// segment 0 is English, segment 1 is Vietnamese, and any trailing `---`
/// segment (such as a GitHub-only changelog / PR attribution block) is ignored.
fn split_bilingual_notes(notes: &str) -> (&str, Option<&str>) {
    let mut first_sep: Option<(usize, usize)> = None;
    let mut offset = 0;
    for line in notes.split_inclusive('\n') {
        let next = offset + line.len();
        if line.trim_end_matches(['\r', '\n']) == "---" {
            if let Some((first_start, first_end)) = first_sep {
                return (&notes[..first_start], Some(&notes[first_end..offset]));
            }
            first_sep = Some((offset, next));
        }
        offset = next;
    }
    match first_sep {
        Some((first_start, first_end)) => (&notes[..first_start], Some(&notes[first_end..])),
        None => (notes, None),
    }
}

/// Returns the release notes in `lang`, falling back to English when no
/// Vietnamese section is present.
fn notes_in(notes: &str, lang: Lang) -> Option<&str> {
    let (english, vietnamese) = split_bilingual_notes(notes);
    let selected = match (lang, vietnamese) {
        (Lang::Vi, Some(vi)) => vi,
        _ => english,
    };
    Some(selected.trim()).filter(|text| !text.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notes_in_each_language() {
        let both = "What's new:\n- A\n---\nCó gì mới:\n- A";
        assert_eq!(notes_in(both, Lang::En), Some("What's new:\n- A"));
        assert_eq!(notes_in(both, Lang::Vi), Some("Có gì mới:\n- A"));
        assert_eq!(notes_in("Only English", Lang::Vi), Some("Only English"));
        assert_eq!(notes_in("  \n\t ", Lang::En), None);
    }

    #[test]
    fn notes_in_handles_crlf_separator() {
        let crlf = "English notes\r\n---\r\nGhi chú tiếng Việt\r\n";
        assert_eq!(notes_in(crlf, Lang::En), Some("English notes"));
        assert_eq!(notes_in(crlf, Lang::Vi), Some("Ghi chú tiếng Việt"));
    }

    #[test]
    fn notes_in_ignores_trailing_changelog_segment() {
        let with_changelog = "English notes\n- A\n---\nGhi chú tiếng Việt\n- A\n---\n### Changelog\n- Fix (#35) — @miles2542\n";
        assert_eq!(
            notes_in(with_changelog, Lang::En),
            Some("English notes\n- A")
        );
        assert_eq!(
            notes_in(with_changelog, Lang::Vi),
            Some("Ghi chú tiếng Việt\n- A")
        );
    }

    #[test]
    fn phase_serializes_as_kebab_case() {
        assert_eq!(
            serde_json::to_string(&UpdatePhase::UpToDate).unwrap(),
            "\"up-to-date\""
        );
        assert_eq!(
            serde_json::to_string(&UpdatePhase::Available).unwrap(),
            "\"available\""
        );
        assert_eq!(
            serde_json::to_string(&UpdatePhase::Downloading).unwrap(),
            "\"downloading\""
        );
    }

    #[test]
    fn progress_percent_clamps_and_handles_missing_total() {
        assert_eq!(progress_percent(50, None), None);
        assert_eq!(progress_percent(50, Some(0)), None);
        assert_eq!(progress_percent(0, Some(200)), Some(0));
        assert_eq!(progress_percent(50, Some(200)), Some(25));
        assert_eq!(progress_percent(250, Some(200)), Some(100));
    }

    #[test]
    fn store_snapshot_localizes_notes_and_tracks_available_version() {
        let store = UpdateStore {
            phase: UpdatePhase::Available,
            version: Some("26.12.1".into()),
            raw_notes: Some("- Fix A\n---\n- Sửa A".into()),
            progress: None,
            error: None,
            pending: None,
            in_flight: false,
        };
        let en = store.snapshot(Lang::En);
        let vi = store.snapshot(Lang::Vi);
        assert_eq!(en.notes.as_deref(), Some("- Fix A"));
        assert_eq!(vi.notes.as_deref(), Some("- Sửa A"));
        assert_eq!(store.available_version().as_deref(), Some("26.12.1"));
        assert_eq!(en.portable, is_portable());
        assert!(PORTABLE_DOWNLOAD.ends_with("/Messa-windows-portable.exe"));
    }

    #[test]
    fn portable_detection_handles_nsis_msi_portable_and_debug() {
        let installed = vec![
            dir_from_registry_value(r#""C:\Program Files\Messa""#, false).unwrap(),
            dir_from_registry_value(r#""C:\Users\Miles\AppData\Local\Messa\messa.exe",0"#, true)
                .unwrap(),
        ];
        // Explicit portable filename always resolves to portable, even in an install folder.
        assert!(detect_portable_from(
            Path::new(r"C:\Program Files\Messa\Messa-windows-portable.exe"),
            true,
            &installed,
            false,
        ));
        // NSIS install has a sibling uninstall.exe.
        assert!(!detect_portable_from(
            Path::new(r"D:\Custom\Messa\messa.exe"),
            true,
            &[],
            false,
        ));
        // MSI install has no uninstall.exe, but matches Uninstall registry InstallLocation.
        assert!(!detect_portable_from(
            Path::new(r"\\?\C:\Program Files\Messa\messa.exe"),
            false,
            &installed,
            false,
        ));
        // Standalone release binary renamed to messa.exe outside any install dir is portable.
        assert!(detect_portable_from(
            Path::new(r"D:\Portable\Messa\messa.exe"),
            false,
            &installed,
            false,
        ));
        // Debug builds default to non-portable so local dev/E2E runs exercise installer UI.
        assert!(!detect_portable_from(
            Path::new(r"X:\repo\src-tauri\target\debug\messa.exe"),
            false,
            &[],
            true,
        ));
    }
}
