//! Settings › Font (#42): the fonts the system has, to pick from, and fonts
//! added from a .ttf or .otf file, which Messa keeps in its data folder and
//! hands the page as @font-face rules (data: URLs, which Facebook's
//! Content-Security-Policy allows for fonts), so they need no installing.

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
    time::SystemTime,
};

use base64::Engine;
use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_dialog::DialogExt;
use ttf_parser::Tag;

use crate::{
    i18n::{self, pick, Lang},
    settings, MAIN_WINDOW,
};

/// The page gets an added font with its settings, after every load, so a
/// larger file is turned down.
const MAX_FILE: u64 = 10 * 1024 * 1024;

#[derive(Serialize)]
pub struct Fonts {
    /// The families the system has, sorted, without its hidden ones (".SF NS").
    installed: Vec<String>,
    /// The families of the added files, sorted.
    added: Vec<String>,
}

/// One face of an added font, as an @font-face in the page.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct FontFace {
    family: String,
    /// A data: URL.
    src: String,
    /// "400", or "100 900" for a variable font.
    weight: String,
    style: &'static str,
}

/// What Messa reads in a font file.
#[derive(Clone, Debug, PartialEq)]
struct FileFace {
    family: String,
    weight: String,
    italic: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct FileStamp {
    len: u64,
    modified: Option<SystemTime>,
}

impl FileStamp {
    fn of(path: &Path) -> Option<Self> {
        let meta = fs::metadata(path).ok()?;
        Some(Self {
            len: meta.len(),
            modified: meta.modified().ok(),
        })
    }
}

#[derive(Clone)]
struct CachedFont {
    stamp: FileStamp,
    face: FileFace,
    /// Lazily populated base64 data URI so metadata scans avoid encoding unused fonts.
    src: Option<String>,
}

static FONT_CACHE: OnceLock<Mutex<HashMap<PathBuf, CachedFont>>> = OnceLock::new();

fn font_cache() -> &'static Mutex<HashMap<PathBuf, CachedFont>> {
    FONT_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn invalidate_font(path: &Path) {
    if let Ok(mut cache) = font_cache().lock() {
        cache.remove(path);
    }
}

fn font_data_uri(path: &Path, data: &[u8]) -> Option<String> {
    let mime = match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "otf" => "font/otf",
        _ => "font/ttf",
    };
    let encoded = base64::engine::general_purpose::STANDARD.encode(data);
    Some(format!("data:{mime};base64,{encoded}"))
}

/// Read the way the system's fonts are listed (fontdb), names in Mac Roman
/// included; ttf-parser only for a variable font's weights.
fn read_face(data: Arc<Vec<u8>>) -> Option<FileFace> {
    let mut db = fontdb::Database::new();
    db.load_font_source(fontdb::Source::Binary(data));
    let info = db.faces().next()?;
    let id = info.id;
    // The typographic family ("Inter"), or for a font without one its family
    // ("Inter Medium"), in English if it has one: the way CSS names it.
    let family = info.families.first()?.0.trim().to_owned();
    if family.is_empty() {
        return None;
    }
    let fallback_weight = info.weight.0.to_string();
    let italic = info.style != fontdb::Style::Normal;
    let weight = db
        .with_face_data(id, |bytes, _| {
            ttf_parser::Face::parse(bytes, 0)
                .ok()
                .and_then(|face| {
                    face.variation_axes()
                        .into_iter()
                        .find(|axis| axis.tag == Tag::from_bytes(b"wght"))
                })
                .map(|axis| format!("{} {}", axis.min_value.round(), axis.max_value.round()))
        })
        .flatten()
        .unwrap_or(fallback_weight);
    Some(FileFace {
        family,
        weight,
        italic,
    })
}

fn folder<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|dir| dir.join("fonts"))
}

/// The added files with what is read in them, reusing cached metadata when unchanged.
fn added<R: Runtime>(app: &AppHandle<R>) -> Vec<(PathBuf, FileFace)> {
    let Some(dir) = folder(app) else {
        return Vec::new();
    };
    let mut cache = font_cache().lock().unwrap_or_else(|e| e.into_inner());
    added_in_dir(&dir, &mut cache)
}

fn added_in_dir(dir: &Path, cache: &mut HashMap<PathBuf, CachedFont>) -> Vec<(PathBuf, FileFace)> {
    let Ok(entries) = fs::read_dir(dir) else {
        cache.retain(|path, _| path.parent() != Some(dir));
        return Vec::new();
    };
    let mut seen = HashSet::new();
    let mut files = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(stamp) = FileStamp::of(&path) else {
            continue;
        };
        seen.insert(path.clone());
        let cached = match cache.get(&path) {
            Some(entry) if entry.stamp == stamp => Some(entry.face.clone()),
            _ => match fs::read(&path).ok().map(Arc::new).and_then(read_face) {
                Some(face) => {
                    cache.insert(
                        path.clone(),
                        CachedFont {
                            stamp,
                            face: face.clone(),
                            src: None,
                        },
                    );
                    Some(face)
                }
                None => {
                    cache.remove(&path);
                    None
                }
            },
        };
        if let Some(face) = cached {
            files.push((path, face));
        }
    }
    cache.retain(|path, _| path.parent() != Some(dir) || seen.contains(path));
    files.sort_by(|(a, _), (b, _)| a.cmp(b));
    files
}

/// The families named in the Font setting ("Inter, Roboto").
fn families(font: &str) -> impl Iterator<Item = &str> {
    font.split(',')
        .map(|family| family.trim().trim_matches(['"', '\'']))
        .filter(|family| !family.is_empty())
}

/// The @font-face rules the page needs for the Font setting: the added
/// files of the families it names. Reads each changed font file at most once.
pub fn faces_for<R: Runtime>(app: &AppHandle<R>, font: Option<&str>) -> Vec<FontFace> {
    let Some(font) = font else {
        return Vec::new();
    };
    let Some(dir) = folder(app) else {
        return Vec::new();
    };
    let mut cache = font_cache().lock().unwrap_or_else(|e| e.into_inner());
    faces_for_in_dir(&dir, Some(font), &mut cache)
}

fn faces_for_in_dir(
    dir: &Path,
    font: Option<&str>,
    cache: &mut HashMap<PathBuf, CachedFont>,
) -> Vec<FontFace> {
    let Some(font) = font else {
        return Vec::new();
    };
    let wanted: Vec<_> = families(font).map(str::to_lowercase).collect();
    if wanted.is_empty() {
        return Vec::new();
    }
    let Ok(entries) = fs::read_dir(dir) else {
        cache.retain(|path, _| path.parent() != Some(dir));
        return Vec::new();
    };
    let mut seen = HashSet::new();
    let mut paths: Vec<PathBuf> = entries.flatten().map(|entry| entry.path()).collect();
    paths.sort();
    let mut faces = Vec::new();
    for path in paths {
        let Some(stamp) = FileStamp::of(&path) else {
            continue;
        };
        seen.insert(path.clone());
        let (face, src) = match cache.get(&path) {
            Some(entry) if entry.stamp == stamp => {
                if !wanted.contains(&entry.face.family.to_lowercase()) {
                    continue;
                }
                if let Some(src) = entry.src.clone() {
                    (entry.face.clone(), Some(src))
                } else {
                    let face = entry.face.clone();
                    let src = fs::read(&path)
                        .ok()
                        .and_then(|data| font_data_uri(&path, &data));
                    if let Some(encoded) = src.clone() {
                        if let Some(slot) = cache.get_mut(&path) {
                            slot.src = Some(encoded);
                        }
                    }
                    (face, src)
                }
            }
            _ => {
                let Some(data) = fs::read(&path).ok().map(Arc::new) else {
                    cache.remove(&path);
                    continue;
                };
                let Some(face) = read_face(Arc::clone(&data)) else {
                    cache.remove(&path);
                    continue;
                };
                let wanted_here = wanted.contains(&face.family.to_lowercase());
                let src = if wanted_here {
                    font_data_uri(&path, &data)
                } else {
                    None
                };
                cache.insert(
                    path.clone(),
                    CachedFont {
                        stamp,
                        face: face.clone(),
                        src: src.clone(),
                    },
                );
                if !wanted_here {
                    continue;
                }
                (face, src)
            }
        };
        if let Some(src) = src {
            faces.push(FontFace {
                family: face.family,
                src,
                weight: face.weight,
                style: if face.italic { "italic" } else { "normal" },
            });
        }
    }
    cache.retain(|path, _| path.parent() != Some(dir) || seen.contains(path));
    faces
}

/// Sorted A to Z whatever the case, once each.
fn sorted(mut names: Vec<String>) -> Vec<String> {
    names.sort_by_key(|name| name.to_lowercase());
    names.dedup_by(|a, b| a.to_lowercase() == b.to_lowercase());
    names
}

static SYSTEM_FONTS: OnceLock<Vec<String>> = OnceLock::new();

fn scan_system_fonts() -> Vec<String> {
    let mut db = fontdb::Database::new();
    db.load_system_fonts();
    let names = db
        .faces()
        .filter_map(|face| {
            face.families
                .first()
                .map(|(family, _)| family.trim().to_owned())
        })
        .filter(|family| !family.is_empty() && !family.starts_with('.'))
        .collect();
    drop(db);
    #[cfg(target_os = "linux")]
    crate::linux::trim_heap();
    sorted(names)
}

fn system_fonts_with<F: FnOnce() -> Vec<String>>(
    cache: &OnceLock<Vec<String>>,
    scan: F,
) -> Vec<String> {
    cache.get_or_init(scan).clone()
}

fn system_fonts() -> Vec<String> {
    system_fonts_with(&SYSTEM_FONTS, scan_system_fonts)
}

#[tauri::command]
pub async fn list_fonts<R: Runtime>(app: AppHandle<R>) -> Fonts {
    // Reading every system font file takes a moment, so scan once per launch.
    let installed = if let Some(cached) = SYSTEM_FONTS.get() {
        cached.clone()
    } else {
        tauri::async_runtime::spawn_blocking(system_fonts)
            .await
            .unwrap_or_default()
    };
    Fonts {
        installed,
        added: sorted(
            added(&app)
                .into_iter()
                .map(|(_, face)| face.family)
                .collect(),
        ),
    }
}

/// Adds font files picked by the user (one family's styles may be picked
/// together). Returns the family of the first, or None when nothing was picked.
#[tauri::command]
pub async fn add_font<R: Runtime>(app: AppHandle<R>) -> Result<Option<String>, String> {
    let lang = i18n::current(&app);
    let picker = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        picker
            .dialog()
            .file()
            .set_title(pick(lang, "Add a font", "Thêm phông chữ"))
            .add_filter(pick(lang, "Font", "Phông chữ"), &["ttf", "otf"])
            .blocking_pick_files()
    })
    .await
    .map_err(|err| err.to_string())?;
    let Some(picked) = picked else {
        return Ok(None);
    };
    let dir = folder(&app).ok_or(pick(
        lang,
        "no data folder",
        "Không tìm thấy thư mục dữ liệu",
    ))?;
    fs::create_dir_all(&dir).map_err(|err| err.to_string())?;
    let mut first = None;
    for file in picked {
        let path = file.into_path().map_err(|err| err.to_string())?;
        let family = add_file(&path, &dir, lang)?;
        first.get_or_insert(family);
    }
    refresh_page(&app);
    Ok(first)
}

fn add_file(path: &Path, dir: &Path, lang: Lang) -> Result<String, String> {
    let shown = path.file_name().unwrap_or_default().to_string_lossy();
    if fs::metadata(path).map(|meta| meta.len()).unwrap_or(0) > MAX_FILE {
        return Err(match lang {
            Lang::En => format!("{shown} is over 10 MB, too big for Messa to hand the page"),
            Lang::Vi => format!("{shown} nặng hơn 10 MB, quá lớn để Messa đưa vào trang"),
        });
    }
    let data = Arc::new(fs::read(path).map_err(|err| match lang {
        Lang::En => format!("could not read {shown}: {err}"),
        Lang::Vi => format!("Không đọc được {shown}: {err}"),
    })?);
    let face = read_face(Arc::clone(&data)).ok_or_else(|| match lang {
        Lang::En => format!("{shown} isn't a font Messa can read (a .ttf or .otf file)"),
        Lang::Vi => format!("{shown} không phải phông chữ Messa đọc được (file .ttf hoặc .otf)"),
    })?;
    // The same name with other contents (another font's "Regular.ttf")
    // goes beside it, not over it.
    let target = (1..)
        .map(|n| match n {
            1 => dir.join(&*shown),
            n => dir.join(format!(
                "{}-{n}.{}",
                path.file_stem().unwrap_or_default().to_string_lossy(),
                path.extension().unwrap_or_default().to_string_lossy()
            )),
        })
        .find(|target| {
            fs::read(target).map_or(true, |existing| existing.as_slice() == data.as_slice())
        })
        .expect("an unused name");
    fs::write(&target, data.as_slice()).map_err(|err| match lang {
        Lang::En => format!("could not save the font to {}: {err}", target.display()),
        Lang::Vi => format!("Không lưu được phông chữ vào {}: {err}", target.display()),
    })?;
    invalidate_font(&target);
    Ok(face.family)
}

/// Removes the added files of a family.
#[tauri::command]
pub fn remove_font<R: Runtime>(app: AppHandle<R>, family: String) -> Result<(), String> {
    let mut by_family: BTreeMap<String, Vec<PathBuf>> = BTreeMap::new();
    for (path, face) in added(&app) {
        by_family
            .entry(face.family.to_lowercase())
            .or_default()
            .push(path);
    }
    for path in by_family.remove(&family.to_lowercase()).unwrap_or_default() {
        fs::remove_file(&path).map_err(|err| err.to_string())?;
        invalidate_font(&path);
    }
    refresh_page(&app);
    Ok(())
}

/// The page's @font-face rules follow the files even when the Font setting
/// stays the same (a file added for the font already picked).
fn refresh_page<R: Runtime>(app: &AppHandle<R>) {
    settings::bump_generation();
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.eval(settings::page_settings_script(app, &settings::current(app)));
    }
    settings::notify_settings_window(app);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_font_setting_names_families() {
        let named: Vec<_> = families(r#" Inter, "Be Vietnam Pro" ,,'Roboto'"#).collect();
        assert_eq!(named, ["Inter", "Be Vietnam Pro", "Roboto"]);
    }

    #[test]
    fn families_are_sorted_once_each() {
        let names = ["roboto", "Inter", "Roboto", "arial"]
            .map(String::from)
            .to_vec();
        assert_eq!(sorted(names), ["arial", "Inter", "roboto"]);
    }

    #[test]
    fn a_file_that_is_not_a_font_is_turned_down() {
        assert_eq!(read_face(Arc::new(b"body { color: red }".to_vec())), None);
    }

    #[test]
    fn read_face_shares_arc_buffer_without_cloning_and_matches_load_font_data() {
        let mut sys = fontdb::Database::new();
        sys.load_system_fonts();
        let files: Vec<PathBuf> = sys
            .faces()
            .filter_map(|face| match &face.source {
                fontdb::Source::File(path) if face.index == 0 => Some(path.clone()),
                _ => None,
            })
            .filter(|path| fs::metadata(path).is_ok_and(|meta| meta.len() <= MAX_FILE))
            .collect();
        assert!(!files.is_empty(), "no system fonts found");

        let mut checked = 0usize;
        let mut saw_variable = false;
        for path in files.iter().take(40) {
            let Ok(raw) = fs::read(path) else {
                continue;
            };
            let shared = Arc::new(raw.clone());
            let expected_ptr = shared.as_ptr();

            let mut db_shared = fontdb::Database::new();
            let source = Arc::clone(&shared) as Arc<dyn AsRef<[u8]> + Sync + Send>;
            db_shared.load_font_source(fontdb::Source::Binary(source));
            if let Some(info) = db_shared.faces().next() {
                let id = info.id;
                let shared_ptr = db_shared.with_face_data(id, |bytes, _| bytes.as_ptr());
                assert_eq!(
                    shared_ptr,
                    Some(expected_ptr),
                    "fontdb::Source::Binary must borrow the shared Arc buffer without copying"
                );
            }
            drop(db_shared);
            assert_eq!(Arc::strong_count(&shared), 1);

            let mut db_ref = fontdb::Database::new();
            db_ref.load_font_data(raw.clone());
            let expected = db_ref.faces().next().and_then(|info| {
                let family = info.families.first()?.0.trim().to_owned();
                if family.is_empty() {
                    return None;
                }
                let weight = ttf_parser::Face::parse(&raw, 0)
                    .ok()
                    .and_then(|face| {
                        face.variation_axes()
                            .into_iter()
                            .find(|axis| axis.tag == Tag::from_bytes(b"wght"))
                    })
                    .map(|axis| {
                        saw_variable = true;
                        format!("{} {}", axis.min_value.round(), axis.max_value.round())
                    })
                    .unwrap_or_else(|| info.weight.0.to_string());
                Some(FileFace {
                    family,
                    weight,
                    italic: info.style != fontdb::Style::Normal,
                })
            });
            assert_eq!(
                read_face(shared),
                expected,
                "mismatch for {}",
                path.display()
            );
            checked += 1;
        }
        assert!(checked > 0, "expected to verify at least one font file");
        let _ = saw_variable;
    }

    #[test]
    fn the_system_s_fonts_are_listed_and_their_files_read() {
        let started = std::time::Instant::now();
        let mut db = fontdb::Database::new();
        db.load_system_fonts();
        let files: Vec<_> = db
            .faces()
            .filter_map(|face| match &face.source {
                fontdb::Source::File(path) if face.index == 0 => Some(path.clone()),
                _ => None,
            })
            .collect();
        eprintln!("{} faces in {:?}", db.len(), started.elapsed());
        assert!(!files.is_empty(), "no system fonts found");
        let read = files
            .iter()
            .filter_map(|path| read_face(Arc::new(fs::read(path).ok()?)))
            .count();
        assert!(
            read * 10 >= files.len() * 9,
            "read {read} of {} font files",
            files.len()
        );
    }

    #[test]
    fn an_added_file_is_kept_beside_one_of_the_same_name() {
        let mut db = fontdb::Database::new();
        db.load_system_fonts();
        let fonts: Vec<PathBuf> = db
            .faces()
            .filter_map(|face| match &face.source {
                fontdb::Source::File(path) if path.extension().is_some_and(|ext| ext == "ttf") => {
                    Some(path.clone())
                }
                _ => None,
            })
            .filter(|path| fs::metadata(path).is_ok_and(|meta| meta.len() <= MAX_FILE))
            .collect();
        // Two that differ (by size, to be sure).
        let size = |path: &PathBuf| fs::metadata(path).map(|meta| meta.len()).unwrap_or(0);
        let fonts: Vec<PathBuf> = fonts
            .first()
            .into_iter()
            .chain(fonts.iter().find(|path| size(path) != size(&fonts[0])))
            .cloned()
            .collect();
        let [first, second] = fonts.as_slice() else {
            return eprintln!("fewer than two .ttf system fonts: skipped");
        };
        let from = std::env::temp_dir().join(format!("messa-font-test-{}", std::process::id()));
        let dir = from.join("fonts");
        fs::create_dir_all(from.join("a")).unwrap();
        fs::create_dir_all(from.join("b")).unwrap();
        // Two different fonts both named Regular.ttf, and the first again.
        let (a, b) = (from.join("a/Regular.ttf"), from.join("b/Regular.ttf"));
        fs::copy(first, &a).unwrap();
        fs::copy(second, &b).unwrap();
        fs::create_dir_all(&dir).unwrap();
        let family = add_file(&a, &dir, Lang::En).unwrap();
        add_file(&b, &dir, Lang::En).unwrap();
        assert_eq!(add_file(&a, &dir, Lang::En).unwrap(), family);
        let mut kept: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        kept.sort();
        assert_eq!(kept, ["Regular-2.ttf", "Regular.ttf"]);
        let not_a_font = from.join("a/notes.ttf");
        fs::write(&not_a_font, "not a font").unwrap();
        assert!(add_file(&not_a_font, &dir, Lang::En).is_err());
        fs::remove_dir_all(&from).unwrap();
    }

    #[test]
    fn caches_font_metadata_and_lazy_data_uri_and_invalidates_on_change() {
        let mut db = fontdb::Database::new();
        db.load_system_fonts();
        let fonts: Vec<PathBuf> = db
            .faces()
            .filter_map(|face| match &face.source {
                fontdb::Source::File(path) if path.extension().is_some_and(|ext| ext == "ttf") => {
                    Some(path.clone())
                }
                _ => None,
            })
            .filter(|path| fs::metadata(path).is_ok_and(|meta| meta.len() <= MAX_FILE))
            .collect();
        let size = |path: &PathBuf| fs::metadata(path).map(|meta| meta.len()).unwrap_or(0);
        let pair: Vec<PathBuf> = fonts
            .first()
            .into_iter()
            .chain(fonts.iter().find(|path| size(path) != size(&fonts[0])))
            .cloned()
            .collect();
        let [first, second] = pair.as_slice() else {
            return eprintln!("fewer than two .ttf system fonts: skipped");
        };

        let dir =
            std::env::temp_dir().join(format!("messa-font-cache-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let target = dir.join("Test.ttf");
        fs::copy(first, &target).unwrap();

        let mut cache = HashMap::new();
        // Metadata scan caches FileFace with src still None (no base64 allocation yet).
        let list = added_in_dir(&dir, &mut cache);
        assert_eq!(list.len(), 1);
        let family_a = list[0].1.family.clone();
        assert!(cache.get(&target).unwrap().src.is_none());

        // First faces_for populates cached src.
        let faces = faces_for_in_dir(&dir, Some(&family_a), &mut cache);
        assert_eq!(faces.len(), 1);
        let cached_src = cache.get(&target).unwrap().src.clone().expect("src cached");
        assert_eq!(faces[0].src, cached_src);

        // Second faces_for reuses cached entry with identical data URI.
        let faces_again = faces_for_in_dir(&dir, Some(&family_a), &mut cache);
        assert_eq!(faces_again, faces);

        // Overwrite with a different-sized font -> invalidates and updates metadata + src.
        fs::copy(second, &target).unwrap();
        let expected_b = read_face(Arc::new(fs::read(&target).unwrap()))
            .unwrap()
            .family;
        let updated = faces_for_in_dir(&dir, Some(&expected_b), &mut cache);
        assert_eq!(updated.len(), 1);
        assert_eq!(updated[0].family, expected_b);
        assert_ne!(updated[0].src, cached_src);

        // Removing the file evicts it from the cache on the next scan.
        fs::remove_file(&target).unwrap();
        assert!(added_in_dir(&dir, &mut cache).is_empty());
        assert!(!cache.contains_key(&target));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn system_fonts_are_cached_after_first_scan() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let cache = OnceLock::new();
        let scans = AtomicUsize::new(0);
        let first = system_fonts_with(&cache, || {
            scans.fetch_add(1, Ordering::SeqCst);
            sorted(vec!["Roboto".into(), "Inter".into(), "roboto".into()])
        });
        let second = system_fonts_with(&cache, || {
            scans.fetch_add(1, Ordering::SeqCst);
            vec!["ShouldNotRun".into()]
        });
        assert_eq!(scans.load(Ordering::SeqCst), 1);
        assert_eq!(first, ["Inter", "Roboto"]);
        assert_eq!(second, first);

        let sys_first = system_fonts();
        let sys_second = system_fonts();
        assert_eq!(sys_first, sys_second);
        assert!(!sys_first.is_empty(), "expected at least one system font");
    }
}
