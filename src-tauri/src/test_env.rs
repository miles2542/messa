//! Debug-only controlled synthetic environment (`MESSA_TEST_URL` +
//! `MESSA_TEST_PROFILE`). Isolated from production auth, profile data,
//! registry keys, OS notifications, downloads, and single-instance locks.
use std::{
    ffi::OsString,
    fs,
    path::{Component, Path, PathBuf},
    sync::OnceLock,
};

use tauri::Url;

const DEFAULT_ACCOUNT: &str = "10001";
const APP_IDENTIFIER: &str = "io.github.miles2542.messa";
const EXIT_INVALID_TEST_ENV: i32 = 2;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TestEnv {
    pub url: Url,
    pub profile: PathBuf,
    pub account: String,
    pub aumid: Option<String>,
}

static ACTIVE: OnceLock<Option<TestEnv>> = OnceLock::new();

impl TestEnv {
    /// Allows `about:blank`, Messa's local offline screen, or the configured loopback origin.
    pub fn origin_allowed(&self, url: &Url) -> bool {
        url.as_str() == "about:blank"
            || crate::webview::is_offline_url(url)
            || url.origin() == self.url.origin()
    }

    /// Runtime capability JSON granting `messenger-web` permissions solely to
    /// the configured synthetic loopback origin on the `main` window.
    pub fn capability_json(&self) -> String {
        let mut cap: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/messenger-web.json"))
                .expect("messenger-web.json is valid JSON");
        let obj = cap.as_object_mut().expect("capability is a JSON object");
        obj.remove("$schema");
        obj.insert(
            "identifier".into(),
            serde_json::json!("synthetic-messenger"),
        );
        obj.insert("local".into(), serde_json::json!(false));
        obj.insert("windows".into(), serde_json::json!(["main"]));
        let origin_pattern = format!("{}/*", self.url.origin().ascii_serialization());
        obj.insert(
            "remote".into(),
            serde_json::json!({ "urls": [origin_pattern] }),
        );
        serde_json::to_string(&cap).expect("synthetic capability serializes")
    }
}

/// Validates and caches `TestEnv` from process env vars before any Tauri plugin
/// initializes. If either `MESSA_TEST_URL` or `MESSA_TEST_PROFILE` is present
/// (even empty), both must be valid or the process exits immediately with code 2.
pub fn init_from_env() -> Option<&'static TestEnv> {
    if let Some(cached) = ACTIVE.get() {
        return cached.as_ref();
    }
    let parsed = match parse_from_lookup(|k| std::env::var_os(k)) {
        Ok(Some(env)) => {
            if let Err(err) = fs::create_dir_all(&env.profile) {
                eprintln!(
                    "[test-env] could not create MESSA_TEST_PROFILE {}: {err}",
                    env.profile.display()
                );
                std::process::exit(EXIT_INVALID_TEST_ENV);
            }
            Some(env)
        }
        Ok(None) => None,
        Err(err) => {
            eprintln!("[test-env] {err}");
            std::process::exit(EXIT_INVALID_TEST_ENV);
        }
    };
    let _ = ACTIVE.set(parsed);
    ACTIVE.get().and_then(Option::as_ref)
}

pub fn active() -> Option<&'static TestEnv> {
    ACTIVE.get().and_then(Option::as_ref)
}

pub fn is_active() -> bool {
    active().is_some()
}

pub fn parse_from_lookup<F>(lookup: F) -> Result<Option<TestEnv>, String>
where
    F: Fn(&str) -> Option<OsString>,
{
    let raw_url = lookup("MESSA_TEST_URL");
    let raw_profile = lookup("MESSA_TEST_PROFILE");
    if raw_url.is_none() && raw_profile.is_none() {
        return Ok(None);
    }
    let url_str = raw_url
        .ok_or_else(|| "MESSA_TEST_URL must be set when MESSA_TEST_PROFILE is set".to_owned())?
        .to_string_lossy()
        .trim()
        .to_owned();
    let profile_str = raw_profile
        .ok_or_else(|| "MESSA_TEST_PROFILE must be set when MESSA_TEST_URL is set".to_owned())?
        .to_string_lossy()
        .trim()
        .to_owned();

    let url = validate_url(&url_str)?;
    let forbidden = forbidden_profile_roots(&lookup);
    let profile = validate_profile(&profile_str, &forbidden)?;
    let account = match lookup("MESSA_TEST_ACCOUNT") {
        Some(raw) => validate_account(&raw.to_string_lossy())?,
        None => DEFAULT_ACCOUNT.to_owned(),
    };
    let aumid = match lookup("MESSA_TEST_AUMID") {
        Some(raw) => {
            let trimmed = raw.to_string_lossy().trim().to_owned();
            if trimmed.is_empty() {
                None
            } else {
                Some(validate_aumid(&trimmed)?)
            }
        }
        None => None,
    };

    Ok(Some(TestEnv {
        url,
        profile,
        account,
        aumid,
    }))
}

fn validate_url(raw: &str) -> Result<Url, String> {
    if raw.is_empty() {
        return Err("MESSA_TEST_URL must not be empty".into());
    }
    let url = Url::parse(raw).map_err(|err| format!("invalid MESSA_TEST_URL '{raw}': {err}"))?;
    if url.scheme() != "http" {
        return Err(format!(
            "MESSA_TEST_URL scheme must be 'http', got '{}'",
            url.scheme()
        ));
    }
    if url.host_str() != Some("127.0.0.1") {
        return Err(format!(
            "MESSA_TEST_URL host must be literal '127.0.0.1', got {:?}",
            url.host_str()
        ));
    }
    if url.username() != "" || url.password().is_some() {
        return Err("MESSA_TEST_URL must not include username or password".into());
    }
    let Some(port) = url.port() else {
        return Err("MESSA_TEST_URL must include an explicit non-80 port".into());
    };
    if port == 80 {
        return Err("MESSA_TEST_URL port must not be 80".into());
    }
    if !url.path().starts_with("/messages/") {
        return Err(format!(
            "MESSA_TEST_URL path must start with '/messages/', got '{}'",
            url.path()
        ));
    }
    Ok(url)
}

pub(crate) fn forbidden_profile_roots<F>(lookup: &F) -> Vec<PathBuf>
where
    F: Fn(&str) -> Option<OsString>,
{
    let mut roots = Vec::new();
    for var in ["APPDATA", "LOCALAPPDATA"] {
        if let Some(base) = lookup(var) {
            let trimmed = base.to_string_lossy().trim().to_owned();
            if !trimmed.is_empty() {
                roots.push(PathBuf::from(trimmed).join(APP_IDENTIFIER));
            }
        }
    }
    roots
}

/// Walk up until an existing ancestor can be canonicalized so non-existent
/// child dirs are still resolved against real filesystem parents/symlinks.
pub(crate) fn normalize_path_for_compare(path: &Path) -> PathBuf {
    let mut missing = Vec::new();
    let mut cur = path;
    loop {
        if cur.exists() {
            let mut base = fs::canonicalize(cur).unwrap_or_else(|_| cur.to_path_buf());
            for part in missing.into_iter().rev() {
                base.push(part);
            }
            return base;
        }
        match (cur.file_name(), cur.parent()) {
            (Some(name), Some(parent)) if !parent.as_os_str().is_empty() => {
                missing.push(name.to_os_string());
                cur = parent;
            }
            _ => return path.to_path_buf(),
        }
    }
}

fn strip_windows_verbatim(s: &str) -> &str {
    s.strip_prefix(r"\\?\").unwrap_or(s)
}

fn path_starts_with_ci(path: &Path, root: &Path) -> bool {
    let norm_components = |p: &Path| -> Vec<String> {
        let mut out = Vec::new();
        for c in p.components() {
            match c {
                Component::Prefix(pre) => {
                    let s = strip_windows_verbatim(&pre.as_os_str().to_string_lossy())
                        .to_ascii_lowercase();
                    out.push(s);
                }
                Component::CurDir => {}
                Component::ParentDir => {
                    out.pop();
                }
                other => out.push(other.as_os_str().to_string_lossy().to_ascii_lowercase()),
            }
        }
        out
    };
    let p = norm_components(path);
    let r = norm_components(root);
    !r.is_empty() && p.len() >= r.len() && p[..r.len()] == r[..]
}

pub(crate) fn validate_profile(raw: &str, forbidden_roots: &[PathBuf]) -> Result<PathBuf, String> {
    if raw.is_empty() {
        return Err("MESSA_TEST_PROFILE must not be empty".into());
    }
    let path = PathBuf::from(raw);
    if !path.is_absolute() {
        return Err(format!(
            "MESSA_TEST_PROFILE must be an absolute path, got '{raw}'"
        ));
    }
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err("MESSA_TEST_PROFILE must not contain '..' components".into());
    }
    let norm = normalize_path_for_compare(&path);
    for root in forbidden_roots {
        let norm_root = normalize_path_for_compare(root);
        let hits = if cfg!(windows) {
            path_starts_with_ci(&path, root) || path_starts_with_ci(&norm, &norm_root)
        } else {
            path.starts_with(root) || norm.starts_with(&norm_root)
        };
        if hits {
            return Err(format!(
                "MESSA_TEST_PROFILE must not be equal to or inside {}",
                root.display()
            ));
        }
    }
    Ok(path)
}

fn validate_account(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 32
        || !trimmed.bytes().all(|b| b.is_ascii_digit())
        || trimmed == "0"
    {
        return Err(format!(
            "MESSA_TEST_ACCOUNT must be a non-zero numeric ID of 1-32 digits, got '{trimmed}'"
        ));
    }
    Ok(trimmed.to_owned())
}

fn validate_aumid(raw: &str) -> Result<String, String> {
    if raw.eq_ignore_ascii_case(APP_IDENTIFIER) {
        return Err(format!(
            "MESSA_TEST_AUMID must not equal production identifier '{APP_IDENTIFIER}'"
        ));
    }
    Ok(raw.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn map(entries: &[(&str, &str)]) -> HashMap<String, OsString> {
        entries
            .iter()
            .map(|(k, v)| ((*k).to_owned(), OsString::from(*v)))
            .collect()
    }

    fn temp_profile(name: &str) -> String {
        std::env::temp_dir()
            .join(format!("messa-test-env-{}-{name}", std::process::id()))
            .to_string_lossy()
            .into_owned()
    }

    #[test]
    fn absent_env_disables_synthetic_mode() {
        let m = map(&[]);
        assert_eq!(parse_from_lookup(|k| m.get(k).cloned()).unwrap(), None);
    }

    #[test]
    fn partial_env_is_rejected() {
        let only_url = map(&[("MESSA_TEST_URL", "http://127.0.0.1:4567/messages/")]);
        assert!(parse_from_lookup(|k| only_url.get(k).cloned()).is_err());

        let only_profile = map(&[("MESSA_TEST_PROFILE", &temp_profile("only"))]);
        assert!(parse_from_lookup(|k| only_profile.get(k).cloned()).is_err());

        let empty_url = map(&[
            ("MESSA_TEST_URL", ""),
            ("MESSA_TEST_PROFILE", &temp_profile("empty")),
        ]);
        assert!(parse_from_lookup(|k| empty_url.get(k).cloned()).is_err());
    }

    #[test]
    fn strict_url_validation() {
        let profile = temp_profile("url");
        let valid = map(&[
            ("MESSA_TEST_URL", "http://127.0.0.1:45678/messages/t/1"),
            ("MESSA_TEST_PROFILE", &profile),
        ]);
        let env = parse_from_lookup(|k| valid.get(k).cloned())
            .unwrap()
            .unwrap();
        assert_eq!(env.account, "10001");
        assert!(env.aumid.is_none());

        for bad in [
            "https://127.0.0.1:45678/messages/",
            "http://localhost:45678/messages/",
            "http://[::1]:45678/messages/",
            "http://127.0.0.2:45678/messages/",
            "http://127.0.0.1/messages/",
            "http://127.0.0.1:80/messages/",
            "http://127.0.0.1:45678/other/",
            "http://user:pass@127.0.0.1:45678/messages/",
            "http://user@127.0.0.1:45678/messages/",
            "https://example.com/messages/",
        ] {
            let m = map(&[("MESSA_TEST_URL", bad), ("MESSA_TEST_PROFILE", &profile)]);
            assert!(
                parse_from_lookup(|k| m.get(k).cloned()).is_err(),
                "expected reject for {bad}"
            );
        }
    }

    #[test]
    fn strict_profile_account_and_aumid_validation() {
        let url = "http://127.0.0.1:45678/messages/";
        let rel = map(&[
            ("MESSA_TEST_URL", url),
            ("MESSA_TEST_PROFILE", "relative/dir"),
        ]);
        assert!(parse_from_lookup(|k| rel.get(k).cloned()).is_err());

        let appdata = if cfg!(windows) {
            r"C:\Users\Test\AppData\Roaming"
        } else {
            "/home/test/.config"
        };
        let localappdata = if cfg!(windows) {
            r"C:\Users\Test\AppData\Local"
        } else {
            "/home/test/.local/share"
        };
        let prod_roaming = Path::new(appdata)
            .join(APP_IDENTIFIER)
            .to_string_lossy()
            .into_owned();
        let prod_local_sub = Path::new(localappdata)
            .join(APP_IDENTIFIER)
            .join("sub")
            .to_string_lossy()
            .into_owned();

        for forbidden in [prod_roaming, prod_local_sub] {
            let m = map(&[
                ("MESSA_TEST_URL", url),
                ("MESSA_TEST_PROFILE", &forbidden),
                ("APPDATA", appdata),
                ("LOCALAPPDATA", localappdata),
            ]);
            assert!(
                parse_from_lookup(|k| m.get(k).cloned()).is_err(),
                "expected reject for {forbidden}"
            );
        }

        let profile = temp_profile("opts");
        let trav = format!(
            "{profile}{}..{}x",
            std::path::MAIN_SEPARATOR,
            std::path::MAIN_SEPARATOR
        );
        let m_trav = map(&[("MESSA_TEST_URL", url), ("MESSA_TEST_PROFILE", &trav)]);
        assert!(parse_from_lookup(|k| m_trav.get(k).cloned()).is_err());

        let bad_acc = map(&[
            ("MESSA_TEST_URL", url),
            ("MESSA_TEST_PROFILE", &profile),
            ("MESSA_TEST_ACCOUNT", "abc"),
        ]);
        assert!(parse_from_lookup(|k| bad_acc.get(k).cloned()).is_err());

        let zero_acc = map(&[
            ("MESSA_TEST_URL", url),
            ("MESSA_TEST_PROFILE", &profile),
            ("MESSA_TEST_ACCOUNT", "0"),
        ]);
        assert!(parse_from_lookup(|k| zero_acc.get(k).cloned()).is_err());

        let long_acc = "1".repeat(33);
        let m_long = map(&[
            ("MESSA_TEST_URL", url),
            ("MESSA_TEST_PROFILE", &profile),
            ("MESSA_TEST_ACCOUNT", &long_acc),
        ]);
        assert!(parse_from_lookup(|k| m_long.get(k).cloned()).is_err());

        let prod_aumid = map(&[
            ("MESSA_TEST_URL", url),
            ("MESSA_TEST_PROFILE", &profile),
            ("MESSA_TEST_AUMID", "IO.GITHUB.MILES2542.MESSA"),
        ]);
        assert!(parse_from_lookup(|k| prod_aumid.get(k).cloned()).is_err());

        let ok = map(&[
            ("MESSA_TEST_URL", url),
            ("MESSA_TEST_PROFILE", &profile),
            ("MESSA_TEST_ACCOUNT", "424242"),
            ("MESSA_TEST_AUMID", "io.github.miles2542.messa.smoke"),
        ]);
        let env = parse_from_lookup(|k| ok.get(k).cloned()).unwrap().unwrap();
        assert_eq!(env.account, "424242");
        assert_eq!(
            env.aumid.as_deref(),
            Some("io.github.miles2542.messa.smoke")
        );
    }

    #[test]
    fn origin_filtering_and_capability_json() {
        let env = TestEnv {
            url: Url::parse("http://127.0.0.1:45678/messages/").unwrap(),
            profile: PathBuf::from(temp_profile("cap")),
            account: "10001".into(),
            aumid: None,
        };
        assert!(env.origin_allowed(&Url::parse("http://127.0.0.1:45678/messages/t/1").unwrap()));
        assert!(env.origin_allowed(&Url::parse("http://127.0.0.1:45678/other").unwrap()));
        assert!(env.origin_allowed(&Url::parse("about:blank").unwrap()));
        assert!(!env.origin_allowed(&Url::parse("http://127.0.0.1:45679/messages/").unwrap()));
        assert!(!env.origin_allowed(&Url::parse("https://www.facebook.com/messages/").unwrap()));
        assert!(!env.origin_allowed(&Url::parse("https://example.com/").unwrap()));
        assert!(!env.origin_allowed(&Url::parse("mailto:a@example.com").unwrap()));
        assert!(!env.origin_allowed(&Url::parse("data:text/html,hi").unwrap()));

        let cap: serde_json::Value = serde_json::from_str(&env.capability_json()).unwrap();
        assert_eq!(cap["identifier"], "synthetic-messenger");
        assert_eq!(cap["local"], false);
        assert_eq!(cap["windows"], serde_json::json!(["main"]));
        assert_eq!(
            cap["remote"]["urls"],
            serde_json::json!(["http://127.0.0.1:45678/*"])
        );
        assert!(cap["permissions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p == "allow-get-pinned-chats"));
    }
}
