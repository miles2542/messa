//! Downloads: the photo viewer's Download button, files sent in chats.
//! WebView2 saves them to the Downloads folder without showing anything,
//! so the button looked like it did nothing. Messa tells the page when one
//! is done (features/downloads.ts shows it), and can show the file in its folder.

use std::{
    collections::VecDeque,
    path::PathBuf,
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::{Duration, Instant},
};

use tauri::{webview::DownloadEvent, AppHandle, Runtime, Webview};
use tauri_plugin_opener::OpenerExt;

use crate::MAIN_WINDOW;

const MAX_SAVED_DOWNLOADS: usize = 200;
const MAX_SAVING_DOWNLOADS: usize = 50;
const SAVING_TTL: Duration = Duration::from_secs(60 * 60);

struct SavingDownload {
    url: String,
    destination: PathBuf,
    started_at: Instant,
}

/// Where each download in progress is saved, by its URL, as a fallback when
/// Finished omits the path. Pruned on new requests so aborted downloads cannot leak.
static SAVING: Mutex<Vec<SavingDownload>> = Mutex::new(Vec::new());

static NEXT_DOWNLOAD_ID: AtomicU64 = AtomicU64::new(1);

/// Recent completed downloads keyed by monotonic ID so the page can only reveal
/// files Messa actually saved, while capping long-session memory.
static SAVED: Mutex<VecDeque<(u64, PathBuf)>> = Mutex::new(VecDeque::new());

fn record_saving(
    saving: &mut Vec<SavingDownload>,
    url: String,
    destination: PathBuf,
    now: Instant,
) {
    saving.retain(|entry| now.saturating_duration_since(entry.started_at) <= SAVING_TTL);
    saving.push(SavingDownload {
        url,
        destination,
        started_at: now,
    });
    if saving.len() > MAX_SAVING_DOWNLOADS {
        let overflow = saving.len() - MAX_SAVING_DOWNLOADS;
        saving.drain(0..overflow);
    }
}

fn take_saving(saving: &mut Vec<SavingDownload>, url: &str) -> Option<PathBuf> {
    let index = saving.iter().position(|entry| entry.url == url)?;
    Some(saving.remove(index).destination)
}

fn record_saved(saved: &mut VecDeque<(u64, PathBuf)>, next_id: &AtomicU64, path: PathBuf) -> u64 {
    let id = next_id.fetch_add(1, Ordering::Relaxed);
    saved.push_back((id, path));
    while saved.len() > MAX_SAVED_DOWNLOADS {
        saved.pop_front();
    }
    id
}

fn lookup_saved(saved: &VecDeque<(u64, PathBuf)>, id: u64) -> Option<PathBuf> {
    saved
        .iter()
        .find(|(entry_id, _)| *entry_id == id)
        .map(|(_, path)| path.clone())
}

/// The webviews' download handler: lets every download go to the Downloads
/// folder and reports each one done.
pub fn handle<R: Runtime>(webview: Webview<R>, event: DownloadEvent<'_>) -> bool {
    match event {
        DownloadEvent::Requested { url, destination } => {
            #[cfg(debug_assertions)]
            if let Some(env) = crate::test_env::active() {
                let name = destination
                    .file_name()
                    .map(|n| n.to_os_string())
                    .unwrap_or_else(|| "download".into());
                let dir = env.profile.join("downloads");
                let _ = std::fs::create_dir_all(&dir);
                *destination = dir.join(name);
            }
            #[cfg(debug_assertions)]
            eprintln!("[download] started, to {}", destination.display());
            record_saving(
                &mut SAVING.lock().unwrap(),
                url.to_string(),
                destination.clone(),
                Instant::now(),
            );
        }
        DownloadEvent::Finished { url, path, success } => {
            // Two downloads of one URL at once may be told apart wrongly
            // here, but both hold the same file.
            let url = url.to_string();
            let saving = take_saving(&mut SAVING.lock().unwrap(), &url);
            finished(&webview, path.or(saving), success);
        }
        _ => {}
    }
    true
}

fn finished<R: Runtime>(webview: &Webview<R>, path: Option<PathBuf>, success: bool) {
    #[cfg(debug_assertions)]
    eprintln!(
        "[download] {}: {path:?}",
        if success { "done" } else { "failed" }
    );
    let name = path
        .as_deref()
        .and_then(|path| path.file_name())
        .map(|name| name.to_string_lossy().into_owned());
    let id = match path {
        Some(path) if success => {
            let mut saved = SAVED.lock().unwrap();
            let id = record_saved(&mut saved, &NEXT_DOWNLOAD_ID, path);
            // Only the main window may call show_download (see
            // capabilities/messenger-web.json): a popup gets no button.
            (webview.label() == MAIN_WINDOW).then_some(id)
        }
        _ => None,
    };
    let report = serde_json::json!({ "ok": success, "name": name, "id": id });
    let _ = webview.eval(format!("window.__fmessDownloaded?.({report})"));
}

/// Called by inject.js when "Show in folder" is clicked on a finished download.
#[tauri::command]
pub fn show_download<R: Runtime>(app: AppHandle<R>, id: u64) {
    let Some(path) = lookup_saved(&SAVED.lock().unwrap(), id) else {
        return;
    };
    #[cfg(debug_assertions)]
    if crate::test_env::is_active() {
        eprintln!(
            "[download] suppressed reveal in synthetic mode: {}",
            path.display()
        );
        return;
    }
    if let Err(err) = app.opener().reveal_item_in_dir(&path) {
        eprintln!("could not show {}: {err}", path.display());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saved_ring_evicts_oldest_beyond_cap() {
        let mut saved = VecDeque::new();
        let next_id = AtomicU64::new(1);
        for i in 1..=(MAX_SAVED_DOWNLOADS as u64 + 5) {
            let id = record_saved(&mut saved, &next_id, PathBuf::from(format!("file-{i}.bin")));
            assert_eq!(id, i);
        }
        assert_eq!(saved.len(), MAX_SAVED_DOWNLOADS);
        assert_eq!(lookup_saved(&saved, 1), None);
        assert_eq!(lookup_saved(&saved, 5), None);
        assert_eq!(lookup_saved(&saved, 6), Some(PathBuf::from("file-6.bin")));
        assert_eq!(
            lookup_saved(&saved, MAX_SAVED_DOWNLOADS as u64 + 5),
            Some(PathBuf::from(format!(
                "file-{}.bin",
                MAX_SAVED_DOWNLOADS + 5
            )))
        );
    }

    #[test]
    fn saving_prunes_stale_and_evicts_oldest_beyond_cap() {
        let mut saving = Vec::new();
        let base = Instant::now();
        record_saving(
            &mut saving,
            "https://example.com/stale.bin".into(),
            PathBuf::from("stale.bin"),
            base,
        );
        let after_ttl = base + SAVING_TTL + Duration::from_secs(1);
        record_saving(
            &mut saving,
            "https://example.com/fresh.bin".into(),
            PathBuf::from("fresh.bin"),
            after_ttl,
        );
        assert_eq!(saving.len(), 1);
        assert_eq!(
            take_saving(&mut saving, "https://example.com/stale.bin"),
            None
        );
        assert_eq!(
            take_saving(&mut saving, "https://example.com/fresh.bin"),
            Some(PathBuf::from("fresh.bin"))
        );

        for i in 1..=(MAX_SAVING_DOWNLOADS + 5) {
            record_saving(
                &mut saving,
                format!("https://example.com/item-{i}.bin"),
                PathBuf::from(format!("item-{i}.bin")),
                after_ttl,
            );
        }
        assert_eq!(saving.len(), MAX_SAVING_DOWNLOADS);
        assert_eq!(
            take_saving(&mut saving, "https://example.com/item-1.bin"),
            None
        );
        assert_eq!(
            take_saving(&mut saving, "https://example.com/item-5.bin"),
            None
        );
        assert_eq!(
            take_saving(&mut saving, "https://example.com/item-6.bin"),
            Some(PathBuf::from("item-6.bin"))
        );
        assert_eq!(
            take_saving(
                &mut saving,
                &format!("https://example.com/item-{}.bin", MAX_SAVING_DOWNLOADS + 5)
            ),
            Some(PathBuf::from(format!(
                "item-{}.bin",
                MAX_SAVING_DOWNLOADS + 5
            )))
        );
    }
}
