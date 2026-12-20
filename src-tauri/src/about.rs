//! Messa's About dialog, with credits that link to upstream fMess and its author.

use tauri::{AppHandle, Runtime};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

use crate::i18n::{self, Lang};

pub const REPOSITORY: &str = "https://github.com/toanbku/fmess";
const AUTHOR: (&str, &str) = ("Toan Ho", "https://github.com/toanbku");
const WEBSITE: &str = "https://fmess.app";

pub fn show<R: Runtime>(app: &AppHandle<R>) {
    let lang = i18n::current(app);
    let version = app.package_info().version.to_string();
    let version = match lang {
        Lang::En => format!("Version {version}"),
        Lang::Vi => format!("Phiên bản {version}"),
    };
    let (name, _) = AUTHOR;
    let handle = app.clone();
    app.dialog()
        .message(format!("{version}\n\n{}\n{WEBSITE}", based_on(lang, name)))
        .title("Messa")
        .buttons(MessageDialogButtons::OkCancelCustom(
            i18n::pick(lang, "Open fMess GitHub", "Mở GitHub fMess").into(),
            i18n::pick(lang, "Close", "Đóng").into(),
        ))
        .show(move |open| {
            if open {
                if let Ok(url) = tauri::Url::parse(REPOSITORY) {
                    crate::links::open_external(&handle, &url);
                }
            }
        });
}

/// The credits' first line, attributing upstream fMess and its author.
fn based_on(lang: Lang, name: &str) -> String {
    match lang {
        Lang::En => format!("Based on fMess by {name}"),
        Lang::Vi => format!("Dựa trên fMess của {name}"),
    }
}
