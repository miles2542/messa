//! Signed updates from GitHub releases (see `plugins.updater` in
//! `tauri.conf.json`); the release workflow signs each installer, and Messa
//! installs only what carries that signature.

use std::{sync::Mutex, time::Duration};

use tauri::{AppHandle, Runtime};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::i18n::{self, pick, Lang};

/// Wait briefly after launch so the Messenger window loads first.
const INITIAL_DELAY: Duration = Duration::from_secs(20);

/// Messa often runs for days from the tray, so it looks again periodically.
const CHECK_EVERY: Duration = Duration::from_secs(12 * 60 * 60);

/// Set when building the portable Windows executable (`Messa-windows-portable.exe`):
/// updates open the portable download URL instead of running the installer.
const PORTABLE: bool = option_env!("MESSA_PORTABLE").is_some();
const PORTABLE_DOWNLOAD: &str =
    "https://github.com/miles2542/messa/releases/latest/download/Messa-windows-portable.exe";

/// A version the user chose to install later, so background checks do not
/// re-prompt until a newer version arrives or the user checks manually.
static POSTPONED: Mutex<Option<String>> = Mutex::new(None);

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
            tauri::async_runtime::block_on(check(&app, false));
            std::thread::sleep(CHECK_EVERY);
        }
    });
}

/// Tray menu "Check for Updates…": answers even when already up to date.
pub fn check_now<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move { check(&app, true).await });
}

/// Settings "Check Now" button.
#[tauri::command]
pub fn check_for_updates<R: Runtime>(app: AppHandle<R>) {
    check_now(&app);
}

fn should_offer_version(version: &str, asked: bool, postponed: Option<&str>) -> bool {
    asked || postponed != Some(version)
}

async fn check<R: Runtime>(app: &AppHandle<R>, asked: bool) {
    let found = match app.updater() {
        Ok(updater) => updater.check().await,
        Err(err) => Err(err),
    };
    let lang = i18n::current(app);
    match found {
        Ok(Some(update)) => {
            let postponed = POSTPONED.lock().unwrap_or_else(|err| err.into_inner());
            let should_offer = should_offer_version(&update.version, asked, postponed.as_deref());
            drop(postponed);
            if should_offer {
                offer(app, update);
            }
        }
        Ok(None) if asked => {
            let version = app.package_info().version.to_string();
            app.dialog()
                .message(match lang {
                    Lang::En => format!("Messa {version} is the newest version."),
                    Lang::Vi => format!("Messa {version} là phiên bản mới nhất."),
                })
                .title(pick(
                    lang,
                    "You're up to date",
                    "Bạn đang dùng bản mới nhất",
                ))
                .show(|_| {});
        }
        Err(err) if asked => {
            app.dialog()
                .message(match lang {
                    Lang::En => format!("Messa couldn't check for updates.\n\n{err}"),
                    Lang::Vi => format!("Messa không kiểm tra được bản cập nhật.\n\n{err}"),
                })
                .title(pick(lang, "Check for Updates", "Kiểm tra cập nhật"))
                .kind(MessageDialogKind::Warning)
                .show(|_| {});
        }
        _ =>
        {
            #[cfg(debug_assertions)]
            if let Err(err) = found {
                eprintln!("[messa] update check failed: {err}");
            }
        }
    }
}

fn offer_primary_label(lang: Lang, portable: bool) -> &'static str {
    if portable {
        pick(lang, "Download", "Tải về")
    } else {
        pick(lang, "Install and Restart", "Cài và khởi động lại")
    }
}

fn offer_message(
    lang: Lang,
    current: &str,
    next_version: &str,
    body: Option<&str>,
    portable: bool,
) -> String {
    let available = match lang {
        Lang::En => format!("Messa {next_version} is available. You have {current}."),
        Lang::Vi => format!("Đã có Messa {next_version}. Bạn đang dùng bản {current}."),
    };
    let notes = body.and_then(|notes| notes_in(notes, lang));
    let mut message = match notes {
        Some(notes) => format!("{available}\n\n{notes}"),
        None => available,
    };
    if portable {
        message.push_str(pick(
            lang,
            "\n\nThis Messa runs without installing: download the new one and use it in place of this file.",
            "\n\nBản Messa này chạy không cần cài: tải bản mới về rồi dùng thay cho file này.",
        ));
    }
    message
}

fn offer<R: Runtime>(app: &AppHandle<R>, update: Update) {
    let lang = i18n::current(app);
    let current = app.package_info().version.to_string();
    let message = offer_message(
        lang,
        &current,
        &update.version,
        update.body.as_deref(),
        PORTABLE,
    );
    let handle = app.clone();
    app.dialog()
        .message(message)
        .title(pick(
            lang,
            "A new version of Messa is available",
            "Đã có phiên bản Messa mới",
        ))
        .buttons(MessageDialogButtons::OkCancelCustom(
            offer_primary_label(lang, PORTABLE).into(),
            pick(lang, "Later", "Để sau").into(),
        ))
        .show(move |install| {
            if !install {
                *POSTPONED.lock().unwrap_or_else(|err| err.into_inner()) =
                    Some(update.version.clone());
                return;
            }
            if PORTABLE {
                let _ = handle.opener().open_url(PORTABLE_DOWNLOAD, None::<&str>);
                return;
            }
            tauri::async_runtime::spawn(async move {
                match update.download_and_install(|_, _| {}, || {}).await {
                    Ok(()) => handle.restart(),
                    Err(err) => {
                        handle
                            .dialog()
                            .message(match lang {
                                Lang::En => format!("Messa couldn't install the update.\n\n{err}"),
                                Lang::Vi => {
                                    format!("Messa không cài được bản cập nhật.\n\n{err}")
                                }
                            })
                            .title(pick(lang, "Update failed", "Cập nhật không thành công"))
                            .kind(MessageDialogKind::Error)
                            .show(|_| {});
                    }
                }
            });
        });
}

/// Splits bilingual release notes on a standalone `---` line (LF or CRLF):
/// English before `---`, Vietnamese after.
fn split_bilingual_notes(notes: &str) -> (&str, Option<&str>) {
    let mut offset = 0;
    for line in notes.split_inclusive('\n') {
        if line.trim_end_matches(['\r', '\n']) == "---" {
            return (&notes[..offset], Some(&notes[offset + line.len()..]));
        }
        offset += line.len();
    }
    (notes, None)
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
    fn postpone_suppresses_only_matching_background_version() {
        assert!(should_offer_version("0.3.0", false, None));
        assert!(!should_offer_version("0.3.0", false, Some("0.3.0")));
        assert!(should_offer_version("0.3.1", false, Some("0.3.0")));
        assert!(should_offer_version("0.3.0", true, Some("0.3.0")));
    }

    #[test]
    fn portable_mode_matches_env_and_dialog_copy() {
        assert_eq!(PORTABLE, option_env!("MESSA_PORTABLE").is_some());
        assert!(PORTABLE_DOWNLOAD.ends_with("/Messa-windows-portable.exe"));
        assert_eq!(offer_primary_label(Lang::En, true), "Download");
        assert_eq!(offer_primary_label(Lang::Vi, true), "Tải về");
        assert_eq!(offer_primary_label(Lang::En, false), "Install and Restart");
        assert_eq!(offer_primary_label(Lang::Vi, false), "Cài và khởi động lại");

        let portable_msg = offer_message(Lang::En, "0.2.0", "0.3.0", Some("Fixes"), true);
        assert!(portable_msg.contains("Messa 0.3.0 is available. You have 0.2.0."));
        assert!(portable_msg.contains("Fixes"));
        assert!(portable_msg.contains("runs without installing"));

        let installer_msg = offer_message(Lang::Vi, "0.2.0", "0.3.0", None, false);
        assert!(installer_msg.contains("Đã có Messa 0.3.0. Bạn đang dùng bản 0.2.0."));
        assert!(!installer_msg.contains("chạy không cần cài"));
    }
}
