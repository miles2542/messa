//! Themes change how Messenger looks: CSS that inject.js adds to the page,
//! picked in Settings. Zalo, WhatsApp and Teams come with Messa; other themes
//! are .css files the user adds, kept in the app data folder. A theme is CSS
//! and nothing more: no @import and no url() other than data: ones, so it
//! can't load anything.
//!
//! A theme may start with a comment naming it and asking for light colours:
//!
//! ```css
//! /* fMess theme
//!    name: Zalo
//!    mode: light
//!    preview: #005ae0 #ffffff #ebecf0 #e5f1ff #ffffff
//! */
//! ```
//!
//! The preview colours draw the theme's card in Settings: the bar at the
//! left, the chat list, the chat, your messages and theirs.

use std::{
    collections::HashMap,
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::SystemTime,
};

use cssparser::{ParseError, ParseErrorKind, Parser, ParserInput, Token};
use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_dialog::DialogExt;

use crate::{
    i18n::{self, pick, Lang},
    settings,
};

pub(crate) const BUILT_IN: &[(&str, &str)] = &[
    ("zalo", include_str!("../themes/zalo.css")),
    ("whatsapp", include_str!("../themes/whatsapp.css")),
    ("teams", include_str!("../themes/teams.css")),
];
const MAX_SIZE: usize = 2 * 1024 * 1024;
const HEADER_CHUNK_SIZE: usize = 4096;
const UTF8_BOM: &[u8; 3] = b"\xef\xbb\xbf";

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct FileStamp {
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
struct CachedTheme {
    stamp: FileStamp,
    css: String,
    light: bool,
}

static THEME_CACHE: OnceLock<Mutex<HashMap<PathBuf, CachedTheme>>> = OnceLock::new();

fn theme_cache() -> &'static Mutex<HashMap<PathBuf, CachedTheme>> {
    THEME_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn invalidate_theme(path: &Path) {
    if let Ok(mut cache) = theme_cache().lock() {
        cache.remove(path);
    }
}

/// Returns the on-disk stamp for a custom theme, or `None` for built-in/unset themes
/// (zero disk I/O when no custom theme is active).
pub(crate) fn custom_theme_stamp<R: Runtime>(
    app: &AppHandle<R>,
    id: Option<&str>,
) -> Option<FileStamp> {
    let id = id?;
    if !is_id(id) || BUILT_IN.iter().any(|(built_in, _)| *built_in == id) {
        return None;
    }
    let path = folder(app)?.join(format!("{id}.css"));
    FileStamp::of(&path)
}

fn load_custom_theme_with_cache(
    cache: &Mutex<HashMap<PathBuf, CachedTheme>>,
    path: &Path,
) -> Option<(String, bool, bool)> {
    let stamp = FileStamp::of(path)?;
    if let Ok(guard) = cache.lock() {
        if let Some(entry) = guard.get(path) {
            if entry.stamp == stamp {
                return Some((entry.css.clone(), entry.light, true));
            }
        }
    }
    let Some(css) = fs::read_to_string(path).ok() else {
        if let Ok(mut guard) = cache.lock() {
            guard.remove(path);
        }
        return None;
    };
    if check(&css).is_err() {
        if let Ok(mut guard) = cache.lock() {
            guard.remove(path);
        }
        return None;
    }
    let light = is_light(&css);
    if let Ok(mut guard) = cache.lock() {
        guard.insert(
            path.to_path_buf(),
            CachedTheme {
                stamp,
                css: css.clone(),
                light,
            },
        );
    }
    Some((css, light, false))
}

fn is_light(css: &str) -> bool {
    header(css, "mode").is_some_and(|mode| mode.eq_ignore_ascii_case("light"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThemeInfo {
    id: String,
    name: String,
    built_in: bool,
    preview: Option<Vec<String>>,
}

#[tauri::command]
pub fn list_themes<R: Runtime>(app: AppHandle<R>) -> Vec<ThemeInfo> {
    let mut themes: Vec<ThemeInfo> = BUILT_IN
        .iter()
        .map(|(id, css)| ThemeInfo {
            id: id.to_string(),
            name: header(css, "name").unwrap_or_else(|| id.to_string()),
            built_in: true,
            preview: preview(css),
        })
        .collect();
    let mut added: Vec<ThemeInfo> = folder(&app)
        .and_then(|dir| fs::read_dir(dir).ok())
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if path.extension()? != "css" {
                return None;
            }
            let id = path.file_stem()?.to_str()?.to_string();
            let css = read_theme_header(&path).ok()?;
            Some(ThemeInfo {
                name: header(&css, "name").unwrap_or_else(|| id.clone()),
                id,
                built_in: false,
                preview: preview(&css),
            })
        })
        .collect();
    added.sort_by_key(|theme| theme.name.to_lowercase());
    themes.extend(added);
    themes
}

/// Asks for a .css file, checks it and keeps a copy. Returns the new theme's
/// id, or None when the user cancelled.
#[tauri::command]
pub async fn add_theme<R: Runtime>(app: AppHandle<R>) -> Result<Option<String>, String> {
    let lang = i18n::current(&app);
    let picker = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        picker
            .dialog()
            .file()
            .set_title(pick(lang, "Add a theme", "Thêm theme"))
            .add_filter("Theme", &["css"])
            .blocking_pick_file()
    })
    .await
    .map_err(|err| err.to_string())?;
    let Some(picked) = picked else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(|err| err.to_string())?;
    let css = fs::read_to_string(&path).map_err(|err| match lang {
        Lang::En => format!("could not read {}: {err}", path.display()),
        Lang::Vi => format!("Không đọc được {}: {err}", path.display()),
    })?;
    check(&css).map_err(|problem| problem.text(lang))?;

    let mut id = slug(
        path.file_stem()
            .and_then(|stem| stem.to_str())
            .unwrap_or_default(),
    );
    if BUILT_IN.iter().any(|(built_in, _)| *built_in == id) {
        id.push_str("-custom");
    }
    let dir = folder(&app).ok_or(no_folder(lang))?;
    let target = dir.join(format!("{id}.css"));
    fs::create_dir_all(&dir)
        .and_then(|()| fs::write(&target, css))
        .map_err(|err| match lang {
            Lang::En => format!("could not save the theme to {}: {err}", target.display()),
            Lang::Vi => format!("Không lưu được theme vào {}: {err}", target.display()),
        })?;
    invalidate_theme(&target);
    if settings::current(&app).theme.as_deref() == Some(id.as_str()) {
        settings::bump_generation();
    }
    settings::notify_settings_window(&app);
    Ok(Some(id))
}

#[tauri::command]
pub fn remove_theme<R: Runtime>(app: AppHandle<R>, id: String) -> Result<(), String> {
    let lang = i18n::current(&app);
    if BUILT_IN.iter().any(|(built_in, _)| *built_in == id) || !is_id(&id) {
        return Err(pick(
            lang,
            "This theme comes with Messa.",
            "Theme này có sẵn trong Messa.",
        )
        .into());
    }
    let path = folder(&app)
        .ok_or(no_folder(lang))?
        .join(format!("{id}.css"));
    fs::remove_file(&path).map_err(|err| match lang {
        Lang::En => format!("could not remove {}: {err}", path.display()),
        Lang::Vi => format!("Không xoá được {}: {err}", path.display()),
    })?;
    invalidate_theme(&path);
    if settings::current(&app).theme.as_deref() == Some(id.as_str()) {
        settings::clear_theme(&app)?;
    } else {
        settings::notify_settings_window(&app);
    }
    Ok(())
}

/// The chosen theme as the page takes it: its CSS, and whether it wants
/// Messenger's light colours in dark mode too.
pub fn for_page<R: Runtime>(app: &AppHandle<R>, id: Option<&str>) -> serde_json::Value {
    let Some(id) = id else {
        return serde_json::Value::Null;
    };
    if let Some((_, css)) = BUILT_IN.iter().find(|(built_in, _)| *built_in == id) {
        return serde_json::json!({ "css": css, "light": is_light(css) });
    }
    if !is_id(id) {
        return serde_json::Value::Null;
    }
    let Some(path) = folder(app).map(|dir| dir.join(format!("{id}.css"))) else {
        return serde_json::Value::Null;
    };
    let Some((css, light, _)) = load_custom_theme_with_cache(theme_cache(), &path) else {
        return serde_json::Value::Null;
    };
    serde_json::json!({ "css": css, "light": light })
}

fn no_folder(lang: Lang) -> &'static str {
    pick(lang, "no data folder", "Không tìm thấy thư mục dữ liệu")
}

/// Why a file can't be a theme.
#[derive(Clone, Copy, Debug)]
enum Problem {
    TooBig,
    Link,
    Import,
    NotATheme,
}

impl Problem {
    fn text(self, lang: Lang) -> &'static str {
        match self {
            Problem::TooBig => pick(
                lang,
                "A theme can be at most 2 MB.",
                "Theme chỉ được nặng tối đa 2 MB.",
            ),
            Problem::Link => pick(
                lang,
                "A theme can only use pictures inside the file (data: URLs), not links.",
                "Theme chỉ được dùng hình nằm sẵn trong file (data: URL), không dùng link.",
            ),
            Problem::Import => pick(
                lang,
                "A theme can't load other files (@import).",
                "Theme không được tải file khác (@import).",
            ),
            Problem::NotATheme => pick(
                lang,
                "This file isn't a theme Messa can use.",
                "Messa không dùng được file này làm theme.",
            ),
        }
    }
}

/// A theme may only style the page: nothing it could load or run.
fn check(css: &str) -> Result<(), Problem> {
    if css.len() > MAX_SIZE {
        return Err(Problem::TooBig);
    }
    // The CSS is read the way the browser reads it, escapes, comments and
    // line breaks included: looking for "url(" in the text missed `\\75rl(`.
    let mut input = ParserInput::new(css);
    walk(&mut Parser::new(&mut input)).map_err(|err| match err.kind {
        ParseErrorKind::Custom(problem) => problem,
        ParseErrorKind::Basic(_) => Problem::NotATheme,
    })
}

/// Functions that load something or run script, besides url() and src().
const LOADING: [&str; 6] = [
    "image-set",
    "-webkit-image-set",
    "image",
    "cross-fade",
    "element",
    "expression",
];

/// Every token of the CSS, inside blocks and functions too.
fn walk<'i>(parser: &mut Parser<'i, '_>) -> Result<(), ParseError<'i, Problem>> {
    while let Ok(token) = parser.next_including_whitespace_and_comments() {
        match token.clone() {
            Token::UnquotedUrl(url) if !is_data(&url) => {
                return Err(parser.new_custom_error(Problem::Link))
            }
            Token::BadUrl(_) => return Err(parser.new_custom_error(Problem::Link)),
            Token::AtKeyword(name) if name.eq_ignore_ascii_case("import") => {
                return Err(parser.new_custom_error(Problem::Import))
            }
            Token::Function(name)
                if name.eq_ignore_ascii_case("url") || name.eq_ignore_ascii_case("src") =>
            {
                // url("data:...") is a function with a string in it.
                parser.parse_nested_block(|args| match args.expect_string().cloned() {
                    Ok(url) if is_data(&url) => {
                        while args.next().is_ok() {}
                        Ok(())
                    }
                    _ => Err(args.new_custom_error(Problem::Link)),
                })?;
            }
            Token::Function(name)
                if LOADING
                    .iter()
                    .any(|loading| name.eq_ignore_ascii_case(loading)) =>
            {
                return Err(parser.new_custom_error(Problem::NotATheme));
            }
            Token::Function(_)
            | Token::ParenthesisBlock
            | Token::SquareBracketBlock
            | Token::CurlyBracketBlock => {
                parser.parse_nested_block(walk)?;
            }
            _ => {}
        }
    }
    Ok(())
}

fn is_data(url: &str) -> bool {
    url.trim_start()
        .get(..5)
        .is_some_and(|scheme| scheme.eq_ignore_ascii_case("data:"))
}

fn read_theme_header(path: &Path) -> io::Result<String> {
    let file = fs::File::open(path)?;
    read_header_prefix(file, MAX_SIZE)
}

/// Reads only the opening `/* ... */` comment (bounded by `max_bytes`),
/// stopping as soon as the comment closes or the file clearly has none.
fn read_header_prefix<R: Read>(mut reader: R, max_bytes: usize) -> io::Result<String> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; HEADER_CHUNK_SIZE];
    let mut bom_checked = false;
    let mut pos = 0usize;
    let mut comment_start: Option<usize> = None;
    let mut search_from = 0usize;

    loop {
        let remaining = max_bytes.saturating_sub(buf.len());
        let to_read = remaining.min(HEADER_CHUNK_SIZE);
        let n = if to_read > 0 {
            match reader.read(&mut chunk[..to_read]) {
                Ok(n) => n,
                Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
                Err(err) => return Err(err),
            }
        } else {
            0
        };
        if n > 0 {
            buf.extend_from_slice(&chunk[..n]);
        }
        let eof = to_read > 0 && n == 0;
        let hit_limit = buf.len() >= max_bytes;

        if comment_start.is_none() {
            if !bom_checked {
                if buf.len() >= UTF8_BOM.len() {
                    bom_checked = true;
                    if buf.starts_with(UTF8_BOM) {
                        pos = UTF8_BOM.len();
                    }
                } else if eof || hit_limit {
                    bom_checked = true;
                } else {
                    continue;
                }
            }

            let mut need_more = false;
            while pos < buf.len() {
                let tail = &buf[pos..];
                let (valid, utf8_err) = match std::str::from_utf8(tail) {
                    Ok(s) => (s, None),
                    Err(err) => {
                        let prefix = std::str::from_utf8(&tail[..err.valid_up_to()])
                            .expect("valid UTF-8 prefix from Utf8Error");
                        (prefix, Some(err))
                    }
                };
                if let Some((rel, _)) = valid.char_indices().find(|(_, c)| !c.is_whitespace()) {
                    pos += rel;
                    let rest = &buf[pos..];
                    if rest.starts_with(b"/*") {
                        comment_start = Some(pos);
                        search_from = pos + 2;
                        break;
                    }
                    if rest == b"/" && !eof && !hit_limit {
                        need_more = true;
                        break;
                    }
                    if let Some(err) = utf8_err.filter(|e| e.error_len().is_some()) {
                        return Err(io::Error::new(io::ErrorKind::InvalidData, err));
                    }
                    return Ok(String::new());
                }
                if let Some(err) = utf8_err {
                    if err.error_len().is_some() || eof || hit_limit {
                        return Err(io::Error::new(io::ErrorKind::InvalidData, err));
                    }
                    pos += err.valid_up_to();
                    need_more = true;
                    break;
                }
                pos = buf.len();
            }

            if comment_start.is_none() {
                if eof || hit_limit || (!need_more && buf.is_empty()) {
                    return Ok(String::new());
                }
                continue;
            }
        }

        let start = comment_start.expect("comment_start set");
        if let Some(rel) = buf[search_from..].windows(2).position(|w| w == b"*/") {
            let end = search_from + rel + 2;
            let s = std::str::from_utf8(&buf[start..end])
                .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))?;
            return Ok(s.to_owned());
        }
        if eof || hit_limit {
            let slice = &buf[start..];
            return match std::str::from_utf8(slice) {
                Ok(s) => Ok(s.to_owned()),
                Err(err) if hit_limit && err.error_len().is_none() => {
                    let prefix = std::str::from_utf8(&slice[..err.valid_up_to()])
                        .expect("valid UTF-8 prefix from Utf8Error");
                    Ok(prefix.to_owned())
                }
                Err(err) => Err(io::Error::new(io::ErrorKind::InvalidData, err)),
            };
        }
        search_from = buf.len().saturating_sub(1).max(start + 2);
    }
}

/// A value from the theme's opening comment ("name: Zalo").
fn header(css: &str, key: &str) -> Option<String> {
    let comment = css
        .trim_start_matches('\u{feff}')
        .trim_start()
        .strip_prefix("/*")?
        .split("*/")
        .next()?;
    comment.lines().find_map(|line| {
        let (name, value) = line.trim().split_once(':')?;
        name.trim()
            .eq_ignore_ascii_case(key)
            .then(|| value.trim().to_string())
            .filter(|value| !value.is_empty())
    })
}

/// The five preview colours, when the theme gives all of them as hex.
fn preview(css: &str) -> Option<Vec<String>> {
    let colours: Vec<String> = header(css, "preview")?
        .split_whitespace()
        .map(str::to_string)
        .collect();
    let hex = |colour: &String| {
        colour.len() >= 4
            && colour.len() <= 9
            && colour.starts_with('#')
            && colour[1..].chars().all(|c| c.is_ascii_hexdigit())
    };
    (colours.len() == 5 && colours.iter().all(hex)).then_some(colours)
}

fn slug(name: &str) -> String {
    let slug: String = name
        .to_lowercase()
        .chars()
        .filter_map(|c| match c {
            c if c.is_ascii_alphanumeric() => Some(c),
            c if c.is_whitespace() || c.is_ascii_punctuation() => Some('-'),
            _ => None,
        })
        .collect::<String>()
        .split('-')
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("-");
    if slug.is_empty() {
        "theme".into()
    } else {
        slug
    }
}

fn is_id(id: &str) -> bool {
    !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

fn folder<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|dir| dir.join("themes"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_header() {
        let css = "/* fMess theme\n   name: Zalo\n   mode: light\n*/\nbody {}";
        assert_eq!(header(css, "name").as_deref(), Some("Zalo"));
        assert_eq!(header(css, "mode").as_deref(), Some("light"));
        assert_eq!(header("body {}", "name"), None);
        let card = "/* fMess theme\n   preview: #005ae0 #fff #ebecf0 #e5f1ff #ffffff\n*/";
        assert_eq!(preview(card).map(|colours| colours.len()), Some(5));
        assert_eq!(
            preview("/* fMess theme\n   preview: red #fff #000 #111 #222\n*/"),
            None
        );
    }

    #[test]
    fn accepts_only_css_that_loads_nothing() {
        assert!(check("a { background: url(\"data:image/svg+xml,x\") }").is_ok());
        assert!(check("a { background: url( 'data:image/png;base64,x') }").is_ok());
        assert!(check("@import 'x.css';").is_err());
        assert!(check("a { background: url(https://example.com/x.png) }").is_err());
        assert!(check("a { background: url(x.png) }").is_err());
        assert!(check("a { background: image-set('x.png' 1x) }").is_err());
        // The same, written with CSS escapes.
        assert!(check("a { background: \\75rl(https://example.com/x.png) }").is_err());
        assert!(check("a { background: \\75 rl(https://example.com/x.png) }").is_err());
        assert!(check("a { background: u\\rl(https://example.com/x.png) }").is_err());
        assert!(check("a { background: \\55\\52\\4c(https://example.com/x.png) }").is_err());
        assert!(check("@\\69mport 'x.css';").is_err());
        assert!(check("@\\000069mport 'x.css';").is_err());
        assert!(check("a { background: src('x.png') }").is_err());
        // Line breaks after an escape count as one, CRLF included.
        assert!(check("a { background: \\75\r\nrl(https://example.com/x.png) }").is_err());
        assert!(check("@\\69\r\nmport 'x.css';").is_err());
        assert!(check("a { background: \\75\x0crl(https://example.com/x.png) }").is_err());
        // Inside blocks and other functions too, and quoted.
        assert!(
            check("@media screen { a { b: var(--x, url('https://example.com/x.png')) } }").is_err()
        );
        assert!(check("a { background: url('https://example.com/x.png') }").is_err());
        assert!(check("a { background: -webkit-image-set(\"x.png\" 1x) }").is_err());
        // Pictures inside the file, however they are written.
        assert!(check("a { background: URL( 'DATA:image/png;base64,x' ) }").is_ok());
        assert!(check("a { background: \\75rl(data:image/png;base64,x) }").is_ok());
        // An escape that isn't one of those is fine.
        assert!(check("a::before { content: \"\\201C\" }").is_ok());
    }

    #[test]
    fn built_in_themes_load_nothing_and_have_cards() {
        for (id, css) in BUILT_IN {
            assert!(check(css).is_ok(), "{id} loads something");
            assert!(header(css, "name").is_some(), "{id} has no name");
            assert!(preview(css).is_some(), "{id} has no preview colours");
        }
    }

    #[test]
    fn starter_theme_loads_nothing_and_has_a_card() {
        // themes/starter/starter.css, the file people copy to make their own.
        let css = include_str!("../../themes/starter/starter.css");
        assert!(check(css).is_ok(), "the starter loads something");
        assert!(header(css, "name").is_some(), "the starter has no name");
        assert!(preview(css).is_some(), "the starter has no preview colours");
    }

    #[test]
    fn makes_ids_from_file_names() {
        assert_eq!(slug("Zalo Look (2)"), "zalo-look-2");
        assert_eq!(slug("Lục"), "lc");
        assert_eq!(slug("..."), "theme");
    }

    #[test]
    fn caches_custom_theme_and_invalidates_on_change_or_remove() {
        let dir =
            std::env::temp_dir().join(format!("messa-theme-cache-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("custom.css");
        let css_v1 = "/* fMess theme\n   name: One\n   mode: light\n*/\nbody { color: #111; }";
        fs::write(&path, css_v1).unwrap();

        let cache = Mutex::new(HashMap::new());
        let first = load_custom_theme_with_cache(&cache, &path).expect("v1 should load");
        assert_eq!(first, (css_v1.to_string(), true, false));

        let second = load_custom_theme_with_cache(&cache, &path).expect("v1 should hit cache");
        assert_eq!(second, (css_v1.to_string(), true, true));

        // Overwrite with different length and mode -> cache miss with updated CSS.
        let css_v2 = "body { color: #222; background: #000; }";
        fs::write(&path, css_v2).unwrap();
        let third = load_custom_theme_with_cache(&cache, &path).expect("v2 should reload");
        assert_eq!(third, (css_v2.to_string(), false, false));

        // Overwrite with disallowed @import -> rejected and evicted.
        fs::write(&path, "@import 'https://evil.example/a.css';").unwrap();
        assert_eq!(load_custom_theme_with_cache(&cache, &path), None);
        assert!(!cache.lock().unwrap().contains_key(&path));

        // Re-populate then delete -> returns None.
        fs::write(&path, css_v1).unwrap();
        assert!(load_custom_theme_with_cache(&cache, &path).is_some());
        fs::remove_file(&path).unwrap();
        assert_eq!(load_custom_theme_with_cache(&cache, &path), None);

        let _ = fs::remove_dir_all(&dir);
    }

    struct CountingReader<'a> {
        inner: &'a [u8],
        pos: usize,
        bytes_read: usize,
        reads: usize,
        max_read: Option<usize>,
    }

    impl<'a> CountingReader<'a> {
        fn new(inner: &'a [u8]) -> Self {
            Self {
                inner,
                pos: 0,
                bytes_read: 0,
                reads: 0,
                max_read: None,
            }
        }

        fn with_max_read(inner: &'a [u8], max_read: usize) -> Self {
            Self {
                max_read: Some(max_read),
                ..Self::new(inner)
            }
        }
    }

    impl Read for CountingReader<'_> {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            let cap = self
                .max_read
                .map_or(buf.len(), |limit| buf.len().min(limit));
            let available = &self.inner[self.pos..];
            let n = available.len().min(cap);
            buf[..n].copy_from_slice(&available[..n]);
            self.pos += n;
            self.bytes_read += n;
            if n > 0 {
                self.reads += 1;
            }
            Ok(n)
        }
    }

    #[test]
    fn streams_only_opening_header_for_large_theme() {
        let header_block = "/* fMess theme\n   name: Large Theme\n   mode: light\n   preview: #112233 #445566 #778899 #aabbcc #ddeeff\n*/\n";
        let mut css = String::with_capacity(1024 * 1024 + 256);
        css.push_str(header_block);
        while css.len() < 1024 * 1024 {
            css.push_str("body { color: #123456; background: #abcdef; }\n");
        }

        let mut reader = CountingReader::new(css.as_bytes());
        let streamed = read_header_prefix(&mut reader, MAX_SIZE).unwrap();

        assert_eq!(reader.bytes_read, HEADER_CHUNK_SIZE);
        assert_eq!(reader.reads, 1);
        assert_eq!(header(&streamed, "name"), header(&css, "name"));
        assert_eq!(header(&streamed, "mode"), header(&css, "mode"));
        assert_eq!(preview(&streamed), preview(&css));
    }

    #[test]
    fn streams_header_with_split_comment_delimiters_and_utf8() {
        // Closing `*/` straddles byte 4095/4096.
        let prefix = "/* fMess theme\n   name: Tiếng Việt\n   note: ";
        let pad_len = HEADER_CHUNK_SIZE - 1 - prefix.len();
        let mut css = String::from(prefix);
        css.push_str(&"x".repeat(pad_len));
        assert_eq!(css.len(), HEADER_CHUNK_SIZE - 1);
        css.push_str("*/\n");
        css.push_str(&"a{}\n".repeat(10_000));

        let mut reader = CountingReader::new(css.as_bytes());
        let streamed = read_header_prefix(&mut reader, MAX_SIZE).unwrap();
        assert_eq!(reader.bytes_read, HEADER_CHUNK_SIZE * 2);
        assert_eq!(header(&streamed, "name").as_deref(), Some("Tiếng Việt"));

        // Opening `/*` straddles byte 4095/4096 after leading whitespace.
        let mut split_open = " ".repeat(HEADER_CHUNK_SIZE - 1);
        split_open.push_str("/* fMess theme\n   name: Split Open\n*/\n");
        split_open.push_str(&"body {}\n".repeat(10_000));
        let mut reader = CountingReader::new(split_open.as_bytes());
        let streamed = read_header_prefix(&mut reader, MAX_SIZE).unwrap();
        assert_eq!(reader.bytes_read, HEADER_CHUNK_SIZE * 2);
        assert_eq!(header(&streamed, "name").as_deref(), Some("Split Open"));

        // Multi-byte UTF-8 character straddling a chunk boundary inside the comment.
        let mut utf8_split = String::from("/* fMess theme\n   name: Chủ đề 🎨\n   ");
        let needed = HEADER_CHUNK_SIZE - 1 - utf8_split.len();
        utf8_split.push_str(&"y".repeat(needed));
        utf8_split.push_str("ế*/\nbody {}");
        let mut reader = CountingReader::new(utf8_split.as_bytes());
        let streamed = read_header_prefix(&mut reader, MAX_SIZE).unwrap();
        assert_eq!(header(&streamed, "name").as_deref(), Some("Chủ đề 🎨"));

        // Multi-byte Unicode whitespace split across short reads before `/*`.
        let nbsp_css = "\u{00a0}  /* fMess theme\n   name: NBSP\n*/\nbody {}";
        let mut reader = CountingReader::with_max_read(nbsp_css.as_bytes(), 1);
        let streamed = read_header_prefix(&mut reader, MAX_SIZE).unwrap();
        assert_eq!(header(&streamed, "name").as_deref(), Some("NBSP"));
    }

    #[test]
    fn handles_bom_missing_header_unclosed_comment_and_invalid_utf8() {
        // BOM + leading whitespace before `/*`.
        let bom_css = "\u{feff}\n  \t /* fMess theme\n   name: BOM Theme\n*/\nbody {}";
        let mut reader = CountingReader::new(bom_css.as_bytes());
        let streamed = read_header_prefix(&mut reader, MAX_SIZE).unwrap();
        assert_eq!(header(&streamed, "name").as_deref(), Some("BOM Theme"));
        assert_eq!(header(bom_css, "name").as_deref(), Some("BOM Theme"));

        // Large file with no opening comment stops after the first chunk.
        let mut no_header = String::with_capacity(512 * 1024);
        while no_header.len() < 512 * 1024 {
            no_header.push_str("body { color: red; }\n");
        }
        let mut reader = CountingReader::new(no_header.as_bytes());
        let streamed = read_header_prefix(&mut reader, MAX_SIZE).unwrap();
        assert!(streamed.is_empty());
        assert_eq!(reader.bytes_read, HEADER_CHUNK_SIZE);

        // `/*/` is not a closed empty comment.
        let mut slash_star_slash = CountingReader::new(b"/*/");
        let streamed = read_header_prefix(&mut slash_star_slash, MAX_SIZE).unwrap();
        assert_eq!(streamed, "/*/");
        assert_eq!(header(&streamed, "name"), None);

        // Unclosed comment respects max_bytes.
        let mut unclosed = String::from("/* fMess theme\n   name: Unclosed\n");
        unclosed.push_str(&"z".repeat(1024));
        let mut reader = CountingReader::new(unclosed.as_bytes());
        let streamed = read_header_prefix(&mut reader, 64).unwrap();
        assert_eq!(reader.bytes_read, 64);
        assert_eq!(header(&streamed, "name").as_deref(), Some("Unclosed"));

        // Invalid UTF-8 inside opening comment fails cleanly.
        let bad_utf8 = b"/* fMess theme\n   name: \xff\xfe\n*/\nbody {}";
        let mut reader = CountingReader::new(bad_utf8);
        assert_eq!(
            read_header_prefix(&mut reader, MAX_SIZE)
                .unwrap_err()
                .kind(),
            io::ErrorKind::InvalidData
        );

        // Incomplete multi-byte UTF-8 at chunk boundary after non-comment CSS still returns empty.
        let mut split_body = "a".repeat(HEADER_CHUNK_SIZE - 1);
        split_body.push_str("é\nbody {}");
        let mut reader = CountingReader::new(split_body.as_bytes());
        assert_eq!(read_header_prefix(&mut reader, MAX_SIZE).unwrap(), "");
        assert_eq!(reader.bytes_read, HEADER_CHUNK_SIZE);

        // Valid header followed by invalid UTF-8 later in the file is read cleanly without scanning the tail.
        let mut mixed = b"/* fMess theme\n   name: Mixed\n*/\n".to_vec();
        mixed.resize(HEADER_CHUNK_SIZE * 2, b' ');
        mixed.extend_from_slice(b"\xff\xfe");
        let mut reader = CountingReader::new(&mixed);
        let streamed = read_header_prefix(&mut reader, MAX_SIZE).unwrap();
        assert_eq!(reader.bytes_read, HEADER_CHUNK_SIZE);
        assert_eq!(header(&streamed, "name").as_deref(), Some("Mixed"));
    }
}
