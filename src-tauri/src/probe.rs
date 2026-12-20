// Debug builds only, for checking the live page while developing.
// Accepts MESSA_* env vars with FMESS_* fallback:
//   MESSA_PROBE=<file.js>            async function body (may await, must return)
//   MESSA_PROBE_OUT=<report.json>    atomic structured JSON report; implies auto-exit
//   MESSA_PROBE_EXIT=0|1             explicitly toggle app.exit(code)
//   MESSA_PROBE_READY=chats|any|none readiness gate (default "chats" in structured mode)
//   MESSA_PROBE_READY_WAIT=<seconds> readiness timeout (default 30)
//   MESSA_PROBE_DELAY=<seconds>      post-ready settle (1 in structured chats, 0 any/none, 15 legacy)
//   MESSA_PROBE_WAIT=<seconds>       overall probe execution timeout (default 60)
//   MESSA_PROBE_MAX_RELOADS=<n>      cap on probe-requested reloads (default 3)
//   MESSA_PROBE_NO_FOCUS=0|1         do not focus main window (default false)
//   MESSA_PROBE_OBSERVE_PAINT=0|1    install document-start paint observer before inject.js
//   MESSA_PROBE_RUN_ID=<id>          echoed in the structured report
//   MESSA_WINDOW_SIZE=<w>x<h>        resize main window first (window-state disabled in probe mode)
//   MESSA_SNAPSHOT=<file.png>        capture PNG via WebView2/WebKit before writing report
//   MESSA_PROXY=<http://host:port>   route webview traffic through proxy (webview.rs)
//   MESSA_NO_INJECT=0|1              skip inject.js and audio-idle.js (webview.rs)
//
// Exit codes when auto-exit is active:
//   0 = ok, 1 = error, 2 = collision, 3 = timeout, 4 = authentication-required
use std::{
    ffi::OsString,
    fs,
    io,
    path::{Component, Path, PathBuf},
    sync::{mpsc, Arc, Mutex},
    thread,
    time::{Duration, Instant},
};

use serde::Serialize;
use tauri::{AppHandle, LogicalSize, Manager, Runtime, Url};

pub const EXIT_OK: i32 = 0;
pub const EXIT_ERROR: i32 = 1;
pub const EXIT_COLLISION: i32 = 2;
pub const EXIT_TIMEOUT: i32 = 3;
pub const EXIT_AUTH_REQUIRED: i32 = 4;

const MAX_PAGE_ERRORS: usize = 200;
const SINGLE_INSTANCE_MUTEX: &str = "io.github.miles2542.messa-sim";

/// Tiny document-start observer injected before inject.js when
/// MESSA_PROBE_OBSERVE_PAINT=1. Captures only timestamps and element counts
/// (no message text, names, URLs, or auth tokens).
pub const PAINT_OBSERVER_SCRIPT: &str = r#"(() => {
  if (window.__messaPaintTrace) return;
  const trace = {
    timeOrigin: performance.timeOrigin,
    scriptStart: performance.now(),
    splashAdded: null,
    firstGridRow: null,
    firstPinnedGroup: null,
    firstPinnedRow: null,
    splashDone: null,
    splashDoneRaf: null,
    splashDoneRowCount: null,
    splashDonePinnedCount: null,
    splashRemoved: null,
    splashRemovedRaf: null,
    splashRemovedRowCount: null,
    splashRemovedPinnedCount: null,
  };
  window.__messaPaintTrace = trace;
  let splashSaw = false;
  let timer = null;
  let observer = null;
  const stop = () => {
    if (observer) { observer.disconnect(); observer = null; }
    if (timer) { clearTimeout(timer); timer = null; }
  };
  const counts = () => ({
    rows: document.querySelectorAll('[role="grid"] [role="row"]').length,
    pinned: document.querySelectorAll('[data-fmess-pinned-row]').length,
  });
  const sample = () => {
    const now = performance.now();
    const splash = document.getElementById('fmess-splash');
    if (splash && !splashSaw) {
      splashSaw = true;
      trace.splashAdded = now;
    }
    if (trace.firstGridRow === null && document.querySelector('[role="grid"] [role="row"]')) {
      trace.firstGridRow = now;
    }
    if (trace.firstPinnedGroup === null && document.querySelector('[data-fmess-ui="pinned-chats"]')) {
      trace.firstPinnedGroup = now;
    }
    if (trace.firstPinnedRow === null && document.querySelector('[data-fmess-pinned-row]')) {
      trace.firstPinnedRow = now;
    }
    if (splash && splash.classList.contains('done') && trace.splashDone === null) {
      const c = counts();
      trace.splashDone = now;
      trace.splashDoneRowCount = c.rows;
      trace.splashDonePinnedCount = c.pinned;
      requestAnimationFrame(() => { trace.splashDoneRaf = performance.now(); });
    }
    if (splashSaw && !splash && trace.splashRemoved === null) {
      const c = counts();
      trace.splashRemoved = now;
      trace.splashRemovedRowCount = c.rows;
      trace.splashRemovedPinnedCount = c.pinned;
      requestAnimationFrame(() => { trace.splashRemovedRaf = performance.now(); });
    }
    if (trace.splashRemoved !== null && trace.firstGridRow !== null && trace.firstPinnedRow !== null) {
      stop();
    }
  };
  observer = new MutationObserver(sample);
  try {
    observer.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  } catch (_) {}
  timer = setTimeout(stop, 30000);
  sample();
})();"#;

fn env_raw_from<F>(suffix: &str, lookup: F) -> Option<OsString>
where
    F: Fn(&str) -> Option<OsString>,
{
    lookup(&format!("MESSA_{suffix}")).or_else(|| lookup(&format!("FMESS_{suffix}")))
}

pub(crate) fn env_string_from<F>(suffix: &str, lookup: F) -> Option<String>
where
    F: Fn(&str) -> Option<OsString>,
{
    let val = env_raw_from(suffix, lookup)?;
    let s = val.to_string_lossy().trim().to_owned();
    (!s.is_empty()).then_some(s)
}

pub(crate) fn env_string(suffix: &str) -> Option<String> {
    env_string_from(suffix, |key| std::env::var_os(key))
}

pub(crate) fn parse_bool(raw: &str) -> Option<bool> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "1" | "true" | "yes" => Some(true),
        "0" | "false" | "no" | "" => Some(false),
        _ => None,
    }
}

pub(crate) fn env_bool_from<F>(suffix: &str, lookup: F) -> Option<bool>
where
    F: Fn(&str) -> Option<OsString>,
{
    let raw = env_raw_from(suffix, lookup)?;
    parse_bool(&raw.to_string_lossy())
}

pub(crate) fn env_bool(suffix: &str) -> Option<bool> {
    env_bool_from(suffix, |key| std::env::var_os(key))
}

pub fn is_probe_mode() -> bool {
    env_string("PROBE").is_some()
}

pub fn no_inject() -> bool {
    env_bool("NO_INJECT").unwrap_or(false)
}

pub fn observe_paint() -> bool {
    env_bool("PROBE_OBSERVE_PAINT").unwrap_or(false)
}

pub fn proxy_url() -> Option<Url> {
    env_string("PROXY").and_then(|proxy| proxy.parse::<Url>().ok())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReadyMode {
    Legacy,
    Chats,
    Any,
    None,
}

impl ReadyMode {
    fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "chats" => Some(Self::Chats),
            "any" => Some(Self::Any),
            "none" => Some(Self::None),
            "legacy" => Some(Self::Legacy),
            _ => None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct ProbeConfig {
    pub probe_path: PathBuf,
    pub out_path: Option<PathBuf>,
    pub exit_on_finish: bool,
    pub ready_mode: ReadyMode,
    pub ready_wait_secs: f64,
    pub delay_secs: f64,
    pub wait_secs: f64,
    pub max_reloads: usize,
    pub no_focus: bool,
    pub window_size: Option<(f64, f64)>,
    pub snapshot_path: Option<PathBuf>,
    pub run_id: Option<String>,
}

impl ProbeConfig {
    pub fn from_env() -> Option<Self> {
        Self::from_lookup(|key| std::env::var_os(key))
    }

    pub fn from_lookup<F>(lookup: F) -> Option<Self>
    where
        F: Fn(&str) -> Option<OsString> + Copy,
    {
        let probe_path = env_string_from("PROBE", lookup).map(PathBuf::from)?;
        let out_path = env_string_from("PROBE_OUT", lookup).map(PathBuf::from);
        let explicit_exit = env_bool_from("PROBE_EXIT", lookup);
        let exit_on_finish = explicit_exit.unwrap_or(out_path.is_some());
        let explicit_ready = env_string_from("PROBE_READY", lookup);
        let structured = out_path.is_some() || exit_on_finish;
        let ready_mode = match explicit_ready.as_deref() {
            Some(val) => ReadyMode::parse(val).unwrap_or(ReadyMode::Chats),
            None if structured => ReadyMode::Chats,
            None => ReadyMode::Legacy,
        };
        let default_delay = match ready_mode {
            ReadyMode::Legacy => 15.0,
            ReadyMode::Chats => 1.0,
            ReadyMode::Any | ReadyMode::None => 0.0,
        };
        let parse_non_neg = |suffix: &str, default: f64| -> f64 {
            env_string_from(suffix, lookup)
                .and_then(|v| v.parse::<f64>().ok())
                .filter(|v| v.is_finite() && *v >= 0.0)
                .unwrap_or(default)
        };
        let delay_secs = parse_non_neg("PROBE_DELAY", default_delay);
        let wait_secs = parse_non_neg("PROBE_WAIT", 60.0).max(0.5);
        let ready_wait_secs = parse_non_neg("PROBE_READY_WAIT", 30.0).max(0.5);
        let max_reloads = env_string_from("PROBE_MAX_RELOADS", lookup)
            .and_then(|v| v.parse::<usize>().ok())
            .unwrap_or(3);
        let no_focus = env_bool_from("PROBE_NO_FOCUS", lookup).unwrap_or(false);
        let window_size = env_string_from("WINDOW_SIZE", lookup).and_then(|size| {
            let lower = size.to_ascii_lowercase();
            let (w, h) = lower.split_once('x')?;
            let w = w.trim().parse::<f64>().ok()?;
            let h = h.trim().parse::<f64>().ok()?;
            (w.is_finite() && h.is_finite() && w > 0.0 && h > 0.0).then_some((w, h))
        });
        let snapshot_path = env_string_from("SNAPSHOT", lookup).map(PathBuf::from);
        let run_id = env_string_from("PROBE_RUN_ID", lookup);

        Some(Self {
            probe_path,
            out_path,
            exit_on_finish,
            ready_mode,
            ready_wait_secs,
            delay_secs,
            wait_secs,
            max_reloads,
            no_focus,
            window_size,
            snapshot_path,
            run_id,
        })
    }

    fn allowed_snapshot_dirs(&self) -> Vec<PathBuf> {
        let mut dirs = Vec::new();
        if let Some(parent) = self.out_path.as_deref().and_then(Path::parent) {
            if !parent.as_os_str().is_empty() {
                dirs.push(parent.to_path_buf());
            } else if let Ok(cwd) = std::env::current_dir() {
                dirs.push(cwd);
            }
        }
        if let Some(parent) = self.snapshot_path.as_deref().and_then(Path::parent) {
            if !parent.as_os_str().is_empty() {
                dirs.push(parent.to_path_buf());
            }
        }
        if let Ok(cwd) = std::env::current_dir() {
            dirs.push(cwd.join(".scratch"));
        }
        dirs
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeReport {
    pub run_id: Option<String>,
    pub status: String,
    pub phase: String,
    pub result: Option<serde_json::Value>,
    pub error: Option<String>,
    pub reloads: usize,
    pub elapsed_ms: u64,
    pub ready_ms: Option<u64>,
    pub probe_ms: Option<u64>,
    pub snapshot_ms: Option<u64>,
    pub page_errors: Vec<String>,
    pub snapshot_path: Option<String>,
    pub snapshot_saved: bool,
}

fn exit_code_for_status(status: &str) -> i32 {
    match status {
        "ok" => EXIT_OK,
        "collision" => EXIT_COLLISION,
        "timeout" => EXIT_TIMEOUT,
        "authentication-required" => EXIT_AUTH_REQUIRED,
        _ => EXIT_ERROR,
    }
}

pub fn write_report_atomic(path: &Path, report: &ProbeReport) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }
    let json = serde_json::to_vec_pretty(report)
        .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))?;
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("probe-report.json");
    let tmp = path.with_file_name(format!("{file_name}.{}.tmp", std::process::id()));
    fs::write(&tmp, json)?;
    fs::rename(&tmp, path)
}

/// Before building Tauri or acquiring tauri-plugin-single-instance's mutex,
/// check whether the mutex is already held. Never creates or acquires it.
#[cfg(windows)]
pub fn preflight_single_instance() {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, GetLastError, ERROR_ACCESS_DENIED},
        System::Threading::OpenMutexW,
    };
    // Win32 SYNCHRONIZE access right (0x00100000); windows-sys 0.61 exposes it under Storage::FileSystem.
    const SYNCHRONIZE: u32 = 0x0010_0000;

    let name: Vec<u16> = format!("{SINGLE_INSTANCE_MUTEX}\0").encode_utf16().collect();
    // SAFETY: null-terminated UTF-16 name; handle is closed immediately if opened.
    let handle = unsafe { OpenMutexW(SYNCHRONIZE, 0, name.as_ptr()) };
    let denied = handle.is_null() && unsafe { GetLastError() } == ERROR_ACCESS_DENIED;
    if !handle.is_null() {
        // SAFETY: valid handle returned by OpenMutexW.
        unsafe { CloseHandle(handle) };
    }
    if !handle.is_null() || denied {
        let out_path = env_string("PROBE_OUT").map(PathBuf::from);
        let run_id = env_string("PROBE_RUN_ID");
        let report = ProbeReport {
            run_id,
            status: "collision".into(),
            phase: "preflight".into(),
            result: None,
            error: Some(format!("single-instance mutex {SINGLE_INSTANCE_MUTEX} is already held")),
            reloads: 0,
            elapsed_ms: 0,
            ready_ms: None,
            probe_ms: None,
            snapshot_ms: None,
            page_errors: Vec::new(),
            snapshot_path: None,
            snapshot_saved: false,
        };
        if let Some(out) = out_path.as_deref() {
            let _ = write_report_atomic(out, &report);
        }
        eprintln!("[probe] single-instance collision: {SINGLE_INSTANCE_MUTEX}");
        std::process::exit(EXIT_COLLISION);
    }
}

#[cfg(not(windows))]
pub fn preflight_single_instance() {}

/// A URL as it may be printed: query keys only (values can be tokens), no
/// fragment. Off Facebook only the host, as a path can say what was shared,
/// and only the scheme of mailto:, tel: or data: (an address, a number, a file).
pub fn loggable(url: &Url) -> String {
    let host = match (url.scheme(), url.host_str()) {
        ("about", _) => return url.as_str().to_owned(),
        ("http" | "https", Some(host)) => host,
        (scheme, _) => return format!("{scheme}:…"),
    };
    let on_facebook = ["facebook.com", "messenger.com", "fbcdn.net", "fbsbx.com", "facebook.net"]
        .iter()
        .any(|domain| host == *domain || host.ends_with(&format!(".{domain}")));
    let mut out = format!("{}://{host}", url.scheme());
    if !on_facebook {
        return out + "/…";
    }
    out += url.path();
    let keys: Vec<_> = url.query_pairs().map(|(key, _)| key.into_owned()).collect();
    if !keys.is_empty() {
        let keys = keys.join(",");
        let keys: String = keys.chars().take(80).collect();
        out += &format!("?{keys}");
    }
    out
}

pub fn log_navigation(label: &str, url: &Url, allowed: bool) {
    let verdict = if allowed {
        "allowed"
    } else if matches!(url.scheme(), "http" | "https" | "mailto" | "tel") {
        "opened externally"
    } else {
        "blocked"
    };
    eprintln!("[nav] {label} {verdict} {}", loggable(url));
}

type ErrorLog = Arc<Mutex<Vec<String>>>;

fn push_page_errors(log: &ErrorLog, label: &str, entries: Vec<String>) {
    if entries.is_empty() {
        return;
    }
    let mut guard = log.lock().unwrap_or_else(|e| e.into_inner());
    for entry in entries {
        eprintln!("[page] {label} {entry}");
        if guard.len() < MAX_PAGE_ERRORS {
            guard.push(format!("[{label}] {entry}"));
        }
    }
}

/// Decodes a JSON string returned from `eval_with_callback("JSON.stringify(...)")`.
fn decode_eval_json<T: serde::de::DeserializeOwned>(raw: &str) -> Option<T> {
    if raw == "null" || raw.is_empty() {
        return None;
    }
    match serde_json::from_str::<serde_json::Value>(raw).ok()? {
        serde_json::Value::String(inner) => serde_json::from_str::<T>(&inner).ok(),
        other => serde_json::from_value::<T>(other).ok(),
    }
}

/// Prints what inject.js collected in window.__fmessErrors, from every window,
/// appending into the bounded shared error log.
fn watch_page_errors<R: Runtime>(app: AppHandle<R>, log: ErrorLog) {
    thread::spawn(move || loop {
        thread::sleep(Duration::from_secs(2));
        for (label, window) in app.webview_windows() {
            let log = Arc::clone(&log);
            let _ = window.eval_with_callback(
                "JSON.stringify((window.__fmessErrors || []).splice(0))",
                move |result| {
                    if let Some(entries) = decode_eval_json::<Vec<String>>(&result) {
                        push_page_errors(&log, &label, entries);
                    }
                },
            );
        }
    });
}

fn drain_window_errors<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
    label: &str,
    log: &ErrorLog,
    timeout: Duration,
) {
    let (tx, rx) = mpsc::channel();
    let _ = window.eval_with_callback(
        "JSON.stringify((window.__fmessErrors || []).splice(0))",
        move |result| {
            let _ = tx.send(result);
        },
    );
    if let Ok(result) = rx.recv_timeout(timeout) {
        if let Some(entries) = decode_eval_json::<Vec<String>>(&result) {
            push_page_errors(log, label, entries);
        }
    }
}

#[derive(Debug, PartialEq)]
enum ProbeEnvelope {
    Ok(serde_json::Value),
    Err(String),
}

fn parse_probe_envelope(raw: &str) -> Option<ProbeEnvelope> {
    if raw == "null" || raw.is_empty() {
        return None;
    }
    let val = decode_eval_json::<serde_json::Value>(raw)?;
    if val.get("__ok").and_then(|v| v.as_bool()) == Some(true) {
        Some(ProbeEnvelope::Ok(
            val.get("value").cloned().unwrap_or(serde_json::Value::Null),
        ))
    } else if val.get("__ok").and_then(|v| v.as_bool()) == Some(false) {
        let msg = val
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("unknown probe error")
            .to_owned();
        Some(ProbeEnvelope::Err(msg))
    } else {
        Some(ProbeEnvelope::Err(format!("unexpected probe envelope: {val}")))
    }
}

#[derive(Debug, PartialEq, Eq)]
enum ProbeAction {
    Done,
    Retry { delay_ms: u64 },
    Reload { legacy: bool },
}

fn classify_probe_action(value: &serde_json::Value) -> ProbeAction {
    if value.as_str() == Some("again") {
        return ProbeAction::Reload { legacy: true };
    }
    if let Some(obj) = value.as_object() {
        match obj.get("__messaProbeAction").and_then(|v| v.as_str()) {
            Some("reload") => return ProbeAction::Reload { legacy: false },
            Some("retry") => {
                let delay_ms = obj
                    .get("delayMs")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(200)
                    .min(30_000);
                return ProbeAction::Retry { delay_ms };
            }
            _ => {}
        }
    }
    ProbeAction::Done
}

fn build_probe_start_js(script: &str) -> String {
    let encoded_script = serde_json::json!(script);
    format!(
        "window.__fmessProbe = undefined;\n\
         (async () => {{\n\
           const __safeStringify = (value) => {{\n\
             const seen = new WeakSet();\n\
             try {{\n\
               return JSON.stringify(value, (_k, v) => {{\n\
                 if (typeof v === 'bigint') return v.toString() + 'n';\n\
                 if (typeof v === 'object' && v !== null) {{\n\
                   if (seen.has(v)) return '[Circular]';\n\
                   seen.add(v);\n\
                 }}\n\
                 return v;\n\
               }});\n\
             }} catch (err) {{\n\
               return JSON.stringify({{ __ok: false, error: 'serialize failed: ' + String((err && err.stack) || err) }});\n\
             }}\n\
           }};\n\
           try {{\n\
             const AsyncFunction = Object.getPrototypeOf(async function () {{}}).constructor;\n\
             const __fn = new AsyncFunction({encoded_script});\n\
             const __result = await __fn();\n\
             window.__fmessProbe = __safeStringify({{ __ok: true, value: __result === undefined ? null : __result }});\n\
           }} catch (__err) {{\n\
             window.__fmessProbe = __safeStringify({{ __ok: false, error: String((__err && __err.stack) || __err) }});\n\
           }}\n\
         }})();"
    )
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReadyState {
    ready_state: String,
    href: String,
    time_origin: Option<f64>,
    has_row: bool,
    has_login: bool,
    old_page: bool,
}

#[derive(Debug, PartialEq)]
enum ReadyOutcome {
    Ready(Option<f64>),
    AuthRequired,
    Timeout,
}

fn eval_json_with_deadline<R: Runtime, T: serde::de::DeserializeOwned + Send + 'static>(
    window: &tauri::WebviewWindow<R>,
    expr: &str,
    deadline: Instant,
) -> Option<T> {
    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return None;
    }
    let (tx, rx) = mpsc::channel();
    let _ = window.eval_with_callback(expr, move |result| {
        let _ = tx.send(result);
    });
    let raw = rx.recv_timeout(remaining.min(Duration::from_secs(5))).ok()?;
    decode_eval_json::<T>(&raw)
}

fn wait_for_ready<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
    mode: ReadyMode,
    deadline: Instant,
    old_origin: Option<f64>,
    require_new_doc: bool,
) -> ReadyOutcome {
    if mode == ReadyMode::Legacy && !require_new_doc {
        return ReadyOutcome::Ready(None);
    }
    let js = "JSON.stringify({ readyState: document.readyState || '', href: location.href || '', timeOrigin: performance.timeOrigin, hasRow: Boolean(document.querySelector('[role=\"grid\"] [role=\"row\"]')), hasLogin: Boolean(document.querySelector('input[name=\"email\"], input[name=\"pass\"]')), oldPage: window.__fmessProbeOldPage === true })";
    loop {
        if Instant::now() >= deadline {
            return ReadyOutcome::Timeout;
        }
        if let Some(state) = eval_json_with_deadline::<R, ReadyState>(window, js, deadline) {
            let is_new_doc = if require_new_doc {
                if state.old_page {
                    false
                } else if let (Some(old), Some(curr)) = (old_origin, state.time_origin) {
                    (curr - old).abs() > 0.001
                } else {
                    true
                }
            } else {
                true
            };
            if is_new_doc {
                let non_blank = !state.href.is_empty() && state.href != "about:blank";
                match mode {
                    ReadyMode::Legacy => {
                        if state.ready_state == "complete" && non_blank {
                            return ReadyOutcome::Ready(state.time_origin);
                        }
                    }
                    ReadyMode::None => {
                        if non_blank {
                            return ReadyOutcome::Ready(state.time_origin);
                        }
                    }
                    ReadyMode::Any => {
                        if non_blank && state.ready_state == "complete" {
                            return ReadyOutcome::Ready(state.time_origin);
                        }
                    }
                    ReadyMode::Chats => {
                        if non_blank && state.ready_state == "complete" {
                            if state.has_login {
                                return ReadyOutcome::AuthRequired;
                            }
                            if state.has_row {
                                return ReadyOutcome::Ready(state.time_origin);
                            }
                        }
                    }
                }
            }
        }
        let sleep = deadline
            .saturating_duration_since(Instant::now())
            .min(Duration::from_millis(200));
        if sleep.is_zero() {
            return ReadyOutcome::Timeout;
        }
        thread::sleep(sleep);
    }
}

fn sleep_clamped(duration: Duration, deadline: Instant) {
    let remaining = deadline.saturating_duration_since(Instant::now());
    let actual = duration.min(remaining);
    if !actual.is_zero() {
        thread::sleep(actual);
    }
}

fn normalize_for_prefix(path: &Path) -> PathBuf {
    // Walk up until an existing ancestor can be canonicalized so non-existent
    // child dirs are still resolved against real filesystem parents/symlinks.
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

fn path_starts_with_ci(path: &Path, dir: &Path) -> bool {
    if cfg!(windows) {
        let p: Vec<String> = path
            .components()
            .map(|c| c.as_os_str().to_string_lossy().to_ascii_lowercase())
            .collect();
        let d: Vec<String> = dir
            .components()
            .map(|c| c.as_os_str().to_string_lossy().to_ascii_lowercase())
            .collect();
        p.len() >= d.len() && p[..d.len()] == d[..]
    } else {
        path.starts_with(dir)
    }
}

fn validate_snapshot_path(raw: &str, allowed_dirs: &[PathBuf]) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("empty snapshot path".into());
    }
    let candidate = PathBuf::from(trimmed);
    if !candidate.is_absolute() {
        return Err("snapshot path must be absolute".into());
    }
    if candidate.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err("snapshot path must not contain '..'".into());
    }
    let Some(parent) = candidate.parent() else {
        return Err("snapshot path has no parent directory".into());
    };
    let norm_parent = normalize_for_prefix(parent);
    let allowed = allowed_dirs.iter().any(|dir| {
        let norm_dir = normalize_for_prefix(dir);
        path_starts_with_ci(&norm_parent, &norm_dir)
    });
    if !allowed {
        return Err("snapshot path is outside allowed output directories".into());
    }
    Ok(candidate)
}

pub fn run<R: Runtime>(app: AppHandle<R>) {
    let error_log: ErrorLog = Arc::new(Mutex::new(Vec::new()));
    watch_page_errors(app.clone(), Arc::clone(&error_log));

    let Some(cfg) = ProbeConfig::from_env() else {
        return;
    };
    let allowed_dirs = cfg.allowed_snapshot_dirs();

    thread::spawn(move || {
        let started_at = Instant::now();
        let mut reloads = 0usize;
        let mut ready_ms: Option<u64> = None;
        let mut probe_ms: Option<u64> = None;

        let finish = |status: &str,
                      phase: &str,
                      result: Option<serde_json::Value>,
                      error: Option<String>,
                      reloads: usize,
                      ready_ms: Option<u64>,
                      probe_ms: Option<u64>,
                      window: Option<&tauri::WebviewWindow<R>>| {
            let mut snapshot_path_out: Option<String> = None;
            let mut snapshot_saved = false;
            let mut snapshot_ms: Option<u64> = None;

            #[cfg(any(target_os = "macos", windows))]
            if let (Some(win), Some(snap_path)) = (window, cfg.snapshot_path.as_deref()) {
                let snap_start = Instant::now();
                let path_str = snap_path.to_string_lossy().into_owned();
                snapshot_path_out = Some(path_str.clone());
                let (tx, rx) = mpsc::channel();
                snapshot(win, path_str, Some(tx));
                match rx.recv_timeout(Duration::from_secs(10)) {
                    Ok(Ok(_)) => snapshot_saved = true,
                    Ok(Err(err)) => eprintln!("[snapshot] failed before exit: {err}"),
                    Err(_) => eprintln!("[snapshot] timed out before exit"),
                }
                snapshot_ms = Some(snap_start.elapsed().as_millis() as u64);
            }

            if let Some(win) = window {
                drain_window_errors(win, crate::MAIN_WINDOW, &error_log, Duration::from_secs(2));
            }
            let page_errors = error_log.lock().unwrap_or_else(|e| e.into_inner()).clone();
            let elapsed_ms = started_at.elapsed().as_millis() as u64;

            if status == "ok" {
                eprintln!("[probe] ok {}", result.as_ref().map_or("null".into(), |v| v.to_string()));
            } else {
                eprintln!(
                    "[probe] {status} ({phase}): {}",
                    error.as_deref().unwrap_or("none")
                );
            }

            let report = ProbeReport {
                run_id: cfg.run_id.clone(),
                status: status.to_owned(),
                phase: phase.to_owned(),
                result,
                error,
                reloads,
                elapsed_ms,
                ready_ms,
                probe_ms,
                snapshot_ms,
                page_errors,
                snapshot_path: snapshot_path_out,
                snapshot_saved,
            };

            if let Some(out) = cfg.out_path.as_deref() {
                if let Err(err) = write_report_atomic(out, &report) {
                    eprintln!("[probe] failed to write report to {}: {err}", out.display());
                }
            }

            if cfg.exit_on_finish {
                app.exit(exit_code_for_status(status));
            }
        };

        let script = match fs::read_to_string(&cfg.probe_path) {
            Ok(script) => script,
            Err(err) => {
                finish(
                    "error",
                    "script",
                    None,
                    Some(format!("cannot read {}: {err}", cfg.probe_path.display())),
                    reloads,
                    ready_ms,
                    probe_ms,
                    None,
                );
                return;
            }
        };

        let Some(window) = app.get_webview_window(crate::MAIN_WINDOW) else {
            finish(
                "error",
                "script",
                None,
                Some("main window unavailable".into()),
                reloads,
                ready_ms,
                probe_ms,
                None,
            );
            return;
        };

        // Wait for initial readiness.
        let ready_deadline = started_at + Duration::from_secs_f64(cfg.ready_wait_secs);
        match wait_for_ready(&window, cfg.ready_mode, ready_deadline, None, false) {
            ReadyOutcome::Ready(_) => {}
            ReadyOutcome::AuthRequired => {
                ready_ms = Some(started_at.elapsed().as_millis() as u64);
                finish(
                    "authentication-required",
                    "ready",
                    None,
                    Some("login form detected".into()),
                    reloads,
                    ready_ms,
                    probe_ms,
                    Some(&window),
                );
                return;
            }
            ReadyOutcome::Timeout => {
                ready_ms = Some(started_at.elapsed().as_millis() as u64);
                finish(
                    "timeout",
                    "ready",
                    None,
                    Some(format!("page did not reach {:?} ready state within {} s", cfg.ready_mode, cfg.ready_wait_secs)),
                    reloads,
                    ready_ms,
                    probe_ms,
                    Some(&window),
                );
                return;
            }
        }

        if cfg.delay_secs > 0.0 {
            thread::sleep(Duration::from_secs_f64(cfg.delay_secs));
        }

        if let Some((width, height)) = cfg.window_size {
            let _ = window.set_size(LogicalSize::new(width, height));
            thread::sleep(Duration::from_millis(500));
        }
        // Focused unless PROBE_NO_FOCUS=1 (so background probes never steal focus).
        if !cfg.no_focus {
            let _ = window.set_focus();
            thread::sleep(Duration::from_millis(300));
        }
        ready_ms = Some(started_at.elapsed().as_millis() as u64);

        let probe_start = Instant::now();
        let overall_deadline = probe_start + Duration::from_secs_f64(cfg.wait_secs);
        let start_js = build_probe_start_js(&script);
        let _ = window.eval(&start_js);

        loop {
            if Instant::now() >= overall_deadline {
                probe_ms = Some(probe_start.elapsed().as_millis() as u64);
                finish(
                    "timeout",
                    "probe",
                    None,
                    Some(format!("no result after {} s", cfg.wait_secs)),
                    reloads,
                    ready_ms,
                    probe_ms,
                    Some(&window),
                );
                return;
            }

            sleep_clamped(Duration::from_millis(250), overall_deadline);

            #[cfg(any(target_os = "macos", windows))]
            serve_snapshot_request(&window, &allowed_dirs, overall_deadline);
            #[cfg(any(target_os = "macos", windows))]
            serve_input_request(&window, overall_deadline);

            let remaining = overall_deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                continue;
            }
            let (tx, rx) = mpsc::channel();
            let _ = window.eval_with_callback("window.__fmessProbe ?? null", move |result| {
                let _ = tx.send(result);
            });
            let Ok(raw) = rx.recv_timeout(remaining.min(Duration::from_secs(5))) else {
                continue;
            };
            let Some(envelope) = parse_probe_envelope(&raw) else {
                continue;
            };

            match envelope {
                ProbeEnvelope::Err(err) => {
                    probe_ms = Some(probe_start.elapsed().as_millis() as u64);
                    finish(
                        "error",
                        "probe",
                        None,
                        Some(err),
                        reloads,
                        ready_ms,
                        probe_ms,
                        Some(&window),
                    );
                    return;
                }
                ProbeEnvelope::Ok(value) => match classify_probe_action(&value) {
                    ProbeAction::Done => {
                        probe_ms = Some(probe_start.elapsed().as_millis() as u64);
                        finish(
                            "ok",
                            "probe",
                            Some(value),
                            None,
                            reloads,
                            ready_ms,
                            probe_ms,
                            Some(&window),
                        );
                        return;
                    }
                    ProbeAction::Retry { delay_ms } => {
                        eprintln!("[probe] retry in {delay_ms} ms");
                        let _ = window.eval("window.__fmessProbe = undefined;");
                        sleep_clamped(Duration::from_millis(delay_ms), overall_deadline);
                        let _ = window.eval(&start_js);
                    }
                    ProbeAction::Reload { legacy } => {
                        if reloads >= cfg.max_reloads {
                            probe_ms = Some(probe_start.elapsed().as_millis() as u64);
                            finish(
                                "error",
                                "reload",
                                Some(value),
                                Some(format!("exceeded max reloads ({})", cfg.max_reloads)),
                                reloads,
                                ready_ms,
                                probe_ms,
                                Some(&window),
                            );
                            return;
                        }
                        reloads += 1;
                        eprintln!("[probe] reload {reloads}/{} (legacy={legacy})", cfg.max_reloads);
                        let old_origin: Option<f64> = eval_json_with_deadline(
                            &window,
                            "JSON.stringify(performance.timeOrigin)",
                            overall_deadline,
                        );
                        if legacy {
                            let _ = window.eval("window.__fmessProbe = undefined; window.__fmessProbeOldPage = true;");
                        } else {
                            let _ = window.eval("window.__fmessProbe = undefined; window.__fmessProbeOldPage = true; location.reload();");
                        }
                        let reload_deadline =
                            overall_deadline.min(Instant::now() + Duration::from_secs_f64(cfg.ready_wait_secs));
                        match wait_for_ready(&window, cfg.ready_mode, reload_deadline, old_origin, true) {
                            ReadyOutcome::Ready(_) => {
                                if cfg.delay_secs > 0.0 {
                                    sleep_clamped(Duration::from_secs_f64(cfg.delay_secs), overall_deadline);
                                }
                                let _ = window.eval(&start_js);
                            }
                            ReadyOutcome::AuthRequired => {
                                probe_ms = Some(probe_start.elapsed().as_millis() as u64);
                                finish(
                                    "authentication-required",
                                    "reload",
                                    None,
                                    Some("login form detected after reload".into()),
                                    reloads,
                                    ready_ms,
                                    probe_ms,
                                    Some(&window),
                                );
                                return;
                            }
                            ReadyOutcome::Timeout => {
                                probe_ms = Some(probe_start.elapsed().as_millis() as u64);
                                finish(
                                    "timeout",
                                    "reload",
                                    None,
                                    Some("page did not become ready after reload".into()),
                                    reloads,
                                    ready_ms,
                                    probe_ms,
                                    Some(&window),
                                );
                                return;
                            }
                        }
                    }
                },
            }
        }
    });
}

/// A probe can click, drag, scroll and type as a person does (macOS, Windows).
#[cfg(any(target_os = "macos", windows))]
fn serve_input_request<R: Runtime>(window: &tauri::WebviewWindow<R>, deadline: Instant) {
    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return;
    }
    let (tx, rx) = mpsc::channel();
    let _ = window.eval_with_callback("JSON.stringify(window.__fmessInputRequest ?? null)", move |result| {
        let _ = tx.send(result);
    });
    let Ok(result) = rx.recv_timeout(remaining.min(Duration::from_secs(5))) else {
        return;
    };
    let Some(steps) = decode_eval_json::<Option<Vec<serde_json::Value>>>(&result).flatten() else {
        return;
    };
    let _ = window.eval("window.__fmessInputRequest = null;");
    dispatch_input(window, steps);
}

#[cfg(target_os = "macos")]
fn dispatch_input<R: Runtime>(window: &tauri::WebviewWindow<R>, steps: Vec<serde_json::Value>) {
    let page = window.clone();
    let _ = window.with_webview(move |webview| {
        // SAFETY: Tauri gives the live WKWebView and NSWindow, on the main thread.
        unsafe { send_input(webview.inner().cast(), webview.ns_window().cast(), &steps) };
        let _ = page.eval("window.__fmessInputError = null; window.__fmessInputDone = (window.__fmessInputDone || 0) + 1;");
    });
}

#[cfg(target_os = "macos")]
#[repr(C)]
#[derive(Clone, Copy)]
struct Point {
    x: f64,
    y: f64,
}

#[cfg(target_os = "macos")]
// SAFETY: laid out as CGPoint (NSPoint), two doubles.
unsafe impl objc2::Encode for Point {
    const ENCODING: objc2::Encoding = objc2::Encoding::Struct("CGPoint", &[f64::ENCODING, f64::ENCODING]);
}

/// # Safety
/// `view` is a live WKWebView and `ns_window` its NSWindow; on the main thread.
#[cfg(target_os = "macos")]
unsafe fn send_input(view: *mut objc2::runtime::AnyObject, ns_window: *mut objc2::runtime::AnyObject, steps: &[serde_json::Value]) {
    use objc2::{class, msg_send, runtime::AnyObject};
    use objc2_foundation::NSString;

    const MOUSE_DOWN: usize = 1;
    const MOUSE_UP: usize = 2;
    const RIGHT_MOUSE_DOWN: usize = 3;
    const RIGHT_MOUSE_UP: usize = 4;
    const MOUSE_DRAGGED: usize = 6;
    const KEY_DOWN: usize = 10;
    const KEY_UP: usize = 11;

    let zoom: f64 = msg_send![view, pageZoom];
    let flipped: bool = msg_send![view, isFlipped];
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Rect {
        origin: Point,
        size: Point,
    }
    // SAFETY: laid out as CGRect.
    unsafe impl objc2::Encode for Rect {
        const ENCODING: objc2::Encoding = objc2::Encoding::Struct("CGRect", &[Point::ENCODING, Point::ENCODING]);
    }
    let bounds: Rect = msg_send![view, bounds];
    let number: isize = msg_send![ns_window, windowNumber];
    let at = |x: f64, y: f64| -> Point {
        let (x, y) = (x * zoom, y * zoom);
        let in_view = Point { x, y: if flipped { y } else { bounds.size.y - y } };
        let nil: *mut AnyObject = std::ptr::null_mut();
        msg_send![view, convertPoint: in_view, toView: nil]
    };
    let key_window: bool = msg_send![ns_window, isKeyWindow];
    let deliver = |kind: usize, event: *mut AnyObject| unsafe {
        if key_window {
            let _: () = msg_send![ns_window, sendEvent: event];
            return;
        }
        match kind {
            MOUSE_DOWN => msg_send![view, mouseDown: event],
            MOUSE_UP => msg_send![view, mouseUp: event],
            MOUSE_DRAGGED => msg_send![view, mouseDragged: event],
            RIGHT_MOUSE_DOWN => msg_send![view, rightMouseDown: event],
            RIGHT_MOUSE_UP => msg_send![view, rightMouseUp: event],
            KEY_DOWN => msg_send![view, keyDown: event],
            _ => msg_send![view, keyUp: event],
        }
    };
    let now = || -> f64 {
        let info: *mut AnyObject = msg_send![class!(NSProcessInfo), processInfo];
        msg_send![info, systemUptime]
    };
    let mouse = |kind: usize, point: Point, count: isize| {
        let nil: *mut AnyObject = std::ptr::null_mut();
        let event: *mut AnyObject = msg_send![class!(NSEvent),
            mouseEventWithType: kind, location: point, modifierFlags: 0usize, timestamp: now(),
            windowNumber: number, context: nil, eventNumber: 0isize, clickCount: count, pressure: 1.0f32];
        deliver(kind, event);
    };
    let key = |characters: &str, code: u16| {
        let nil: *mut AnyObject = std::ptr::null_mut();
        let text = NSString::from_str(characters);
        for kind in [KEY_DOWN, KEY_UP] {
            let event: *mut AnyObject = msg_send![class!(NSEvent),
                keyEventWithType: kind, location: Point { x: 0.0, y: 0.0 }, modifierFlags: 0usize, timestamp: now(),
                windowNumber: number, context: nil, characters: &*text, charactersIgnoringModifiers: &*text,
                isARepeat: false, keyCode: code];
            deliver(kind, event);
        }
    };
    let numbers = |value: &serde_json::Value| -> Vec<f64> {
        value.as_array().map(|list| list.iter().filter_map(|n| n.as_f64()).collect()).unwrap_or_default()
    };
    for step in steps {
        if let [x, y] = numbers(&step["click"])[..] {
            let count = step["count"].as_i64().unwrap_or(1) as isize;
            for n in 1..=count {
                mouse(MOUSE_DOWN, at(x, y), n);
                mouse(MOUSE_UP, at(x, y), n);
            }
        } else if let [x, y] = numbers(&step["rightClick"])[..] {
            mouse(RIGHT_MOUSE_DOWN, at(x, y), 1);
            mouse(RIGHT_MOUSE_UP, at(x, y), 1);
        } else if let [x1, y1, x2, y2] = numbers(&step["drag"])[..] {
            mouse(MOUSE_DOWN, at(x1, y1), 1);
            for i in 1..=10 {
                let f = f64::from(i) / 10.0;
                mouse(MOUSE_DRAGGED, at(x1 + (x2 - x1) * f, y1 + (y2 - y1) * f), 1);
            }
            mouse(MOUSE_UP, at(x2, y2), 1);
        } else if let Some(text) = step["type"].as_str() {
            for c in text.chars() {
                key(&c.to_string(), 0);
            }
        } else if let Some(name) = step["key"].as_str() {
            let (characters, code) = match name {
                "Enter" => ("\r", 36),
                "Tab" => ("\t", 48),
                "Backspace" => ("\u{7f}", 51),
                _ => ("\u{1b}", 53),
            };
            key(characters, code);
        }
    }
}

#[cfg(any(target_os = "macos", windows))]
fn serve_snapshot_request<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
    allowed_dirs: &[PathBuf],
    deadline: Instant,
) {
    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return;
    }
    let (tx, rx) = mpsc::channel();
    let _ = window.eval_with_callback("window.__fmessSnapshotRequest ?? null", move |result| {
        let _ = tx.send(result);
    });
    let Ok(result) = rx.recv_timeout(remaining.min(Duration::from_secs(5))) else {
        return;
    };
    let Ok(Some(path)) = serde_json::from_str::<Option<String>>(&result) else {
        return;
    };
    let _ = window.eval("window.__fmessSnapshotRequest = null;");
    match validate_snapshot_path(&path, allowed_dirs) {
        Ok(valid) => snapshot(window, valid.to_string_lossy().into_owned(), None),
        Err(err) => {
            eprintln!("[snapshot] rejected {path}: {err}");
            let payload = serde_json::json!({ "ok": false, "path": path, "error": err });
            let _ = window.eval(format!("window.__fmessSnapshotDone = {payload};"));
        }
    }
}

#[cfg(any(target_os = "macos", windows))]
fn finish_snapshot<R: Runtime>(
    page: &tauri::WebviewWindow<R>,
    path: String,
    result: Result<(), String>,
    done_tx: Option<mpsc::Sender<Result<String, String>>>,
) {
    match &result {
        Ok(()) => eprintln!("[snapshot] saved {path}"),
        Err(err) => eprintln!("[snapshot] failed {path}: {err}"),
    }
    let payload = match &result {
        Ok(()) => serde_json::json!({ "ok": true, "path": path, "error": null }),
        Err(err) => serde_json::json!({ "ok": false, "path": path, "error": err }),
    };
    let _ = page.eval(format!("window.__fmessSnapshotDone = {payload};"));
    if let Some(tx) = done_tx {
        let _ = tx.send(result.map(|()| path));
    }
}

#[cfg(target_os = "macos")]
fn snapshot<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
    path: String,
    done_tx: Option<mpsc::Sender<Result<String, String>>>,
) {
    use block2::RcBlock;
    use objc2::{class, msg_send, rc::Retained, runtime::AnyObject};
    use objc2_foundation::NSString;

    let page = window.clone();
    let _ = window.with_webview(move |webview| {
        let view = webview.inner().cast::<AnyObject>();
        let done = RcBlock::new(move |image: *mut AnyObject, _error: *mut AnyObject| {
            if image.is_null() {
                finish_snapshot(&page, path.clone(), Err("NSImage was null".into()), done_tx.clone());
                return;
            }
            // SAFETY: an NSImage from WebKit; NSBitmapImageFileTypePNG is 4.
            let saved: bool = unsafe {
                let tiff: *mut AnyObject = msg_send![image, TIFFRepresentation];
                let bitmap: *mut AnyObject = msg_send![class!(NSBitmapImageRep), imageRepWithData: tiff];
                let options: *mut AnyObject = msg_send![class!(NSDictionary), dictionary];
                let png: *mut AnyObject = msg_send![bitmap, representationUsingType: 4usize, properties: options];
                msg_send![png, writeToFile: &*NSString::from_str(&path), atomically: true]
            };
            let res = if saved { Ok(()) } else { Err("writeToFile failed".into()) };
            finish_snapshot(&page, path.clone(), res, done_tx.clone());
        });
        // SAFETY: the platform web view is a WKWebView, on the main thread.
        unsafe {
            let config: Retained<AnyObject> = msg_send![class!(WKSnapshotConfiguration), new];
            let yes: *mut AnyObject = msg_send![class!(NSNumber), numberWithBool: true];
            let _: () = msg_send![&*config, setValue: yes, forKey: &*NSString::from_str("includesSelectionHighlighting")];
            let _: () = msg_send![view, takeSnapshotWithConfiguration: &*config, completionHandler: &*done];
        }
    });
}

#[cfg(windows)]
fn finish_input<R: Runtime>(page: &tauri::WebviewWindow<R>, error: Option<String>) {
    let err_json = match error {
        Some(err) => serde_json::json!(err).to_string(),
        None => "null".to_owned(),
    };
    let _ = page.eval(format!(
        "window.__fmessInputError = {err_json}; window.__fmessInputDone = (window.__fmessInputDone || 0) + 1;"
    ));
}

#[cfg(windows)]
fn dispatch_input<R: Runtime>(window: &tauri::WebviewWindow<R>, steps: Vec<serde_json::Value>) {
    let commands = cdp_commands_for_steps(&steps);
    let page = window.clone();
    let _ = window.with_webview(move |webview| {
        // SAFETY: Tauri gives the live WebView2 controller on the UI thread.
        let Ok(core) = (unsafe { webview.controller().CoreWebView2() }) else {
            finish_input(&page, Some("no CoreWebView2".into()));
            return;
        };
        run_cdp_sequence(core, commands, page, None);
    });
}

#[cfg(windows)]
fn run_cdp_sequence<R: Runtime>(
    core: webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2,
    mut commands: std::collections::VecDeque<(&'static str, String)>,
    page: tauri::WebviewWindow<R>,
    first_error: Option<String>,
) {
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows_core::HSTRING;

    let Some((method, params)) = commands.pop_front() else {
        finish_input(&page, first_error);
        return;
    };
    let next_core = core.clone();
    let done_page = page.clone();
    let prev_err = first_error.clone();
    let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |err, _result| {
        let mut tracked_err = prev_err;
        if let Err(err) = err {
            let msg = format!("{method} failed: {err}");
            eprintln!("[input] {msg}");
            if tracked_err.is_none() {
                tracked_err = Some(msg);
            }
        }
        run_cdp_sequence(next_core, commands, done_page, tracked_err);
        Ok(())
    }));
    let method_h = HSTRING::from(method);
    let params_h = HSTRING::from(params);
    // SAFETY: COM call on the UI thread with valid HSTRINGs and handler.
    if let Err(err) = unsafe { core.CallDevToolsProtocolMethod(&method_h, &params_h, &handler) } {
        let msg = format!("{method} dispatch failed: {err}");
        eprintln!("[input] {msg}");
        finish_input(&page, first_error.or(Some(msg)));
    }
}

#[cfg(any(windows, test))]
fn cdp_modifiers(step: &serde_json::Value) -> i32 {
    if let Some(mask) = step["modifiers"].as_i64() {
        return mask as i32;
    }
    let Some(list) = step["modifiers"].as_array() else {
        return 0;
    };
    list.iter().filter_map(|v| v.as_str()).fold(0, |mask, name| {
        mask | match name.to_ascii_lowercase().as_str() {
            "alt" => 1,
            "control" | "ctrl" => 2,
            "meta" | "cmd" | "command" => 4,
            "shift" => 8,
            _ => 0,
        }
    })
}

#[cfg(any(windows, test))]
fn cdp_key_spec(name: &str) -> (String, String, i32, Option<String>) {
    match name {
        "Enter" => ("Enter".into(), "Enter".into(), 13, Some("\r".into())),
        "Tab" => ("Tab".into(), "Tab".into(), 9, None),
        "Backspace" => ("Backspace".into(), "Backspace".into(), 8, None),
        "Escape" => ("Escape".into(), "Escape".into(), 27, None),
        "Delete" => ("Delete".into(), "Delete".into(), 46, None),
        "ArrowUp" => ("ArrowUp".into(), "ArrowUp".into(), 38, None),
        "ArrowDown" => ("ArrowDown".into(), "ArrowDown".into(), 40, None),
        "ArrowLeft" => ("ArrowLeft".into(), "ArrowLeft".into(), 37, None),
        "ArrowRight" => ("ArrowRight".into(), "ArrowRight".into(), 39, None),
        "Home" => ("Home".into(), "Home".into(), 36, None),
        "End" => ("End".into(), "End".into(), 35, None),
        "PageUp" => ("PageUp".into(), "PageUp".into(), 33, None),
        "PageDown" => ("PageDown".into(), "PageDown".into(), 34, None),
        "Space" | " " => (" ".into(), "Space".into(), 32, Some(" ".into())),
        _ => {
            if let Some(num) = name.strip_prefix('F').and_then(|s| s.parse::<i32>().ok()) {
                if (1..=12).contains(&num) {
                    return (name.into(), name.into(), 111 + num, None);
                }
            }
            let mut chars = name.chars();
            if let (Some(c), None) = (chars.next(), chars.next()) {
                if c.is_ascii_alphabetic() {
                    let upper = c.to_ascii_uppercase();
                    return (name.into(), format!("Key{upper}"), upper as i32, Some(name.into()));
                }
                if c.is_ascii_digit() {
                    return (name.into(), format!("Digit{c}"), c as i32, Some(name.into()));
                }
                return (name.into(), String::new(), 0, Some(name.into()));
            }
            (name.into(), name.into(), 0, None)
        }
    }
}

#[cfg(any(windows, test))]
fn cdp_commands_for_steps(steps: &[serde_json::Value]) -> std::collections::VecDeque<(&'static str, String)> {
    use serde_json::json;

    let mut out = std::collections::VecDeque::new();
    let numbers = |value: &serde_json::Value| -> Vec<f64> {
        value.as_array().map(|list| list.iter().filter_map(|n| n.as_f64()).collect()).unwrap_or_default()
    };
    let push_mouse = |out: &mut std::collections::VecDeque<(&'static str, String)>, payload: serde_json::Value| {
        out.push_back(("Input.dispatchMouseEvent", payload.to_string()));
    };
    let push_key = |out: &mut std::collections::VecDeque<(&'static str, String)>,
                    key: &str,
                    code: &str,
                    vk: i32,
                    text: Option<&str>,
                    modifiers: i32| {
        let mut down = json!({
            "type": if text.is_some() && (modifiers & 7) == 0 { "keyDown" } else { "rawKeyDown" },
            "key": key,
            "code": code,
            "windowsVirtualKeyCode": vk,
            "nativeVirtualKeyCode": vk,
            "modifiers": modifiers,
        });
        if let Some(t) = text.filter(|_| (modifiers & 7) == 0) {
            down["text"] = json!(t);
            down["unmodifiedText"] = json!(t);
        }
        out.push_back(("Input.dispatchKeyEvent", down.to_string()));
        out.push_back((
            "Input.dispatchKeyEvent",
            json!({
                "type": "keyUp",
                "key": key,
                "code": code,
                "windowsVirtualKeyCode": vk,
                "nativeVirtualKeyCode": vk,
                "modifiers": modifiers,
            })
            .to_string(),
        ));
    };

    for step in steps {
        let modifiers = cdp_modifiers(step);
        if let [x, y] = numbers(&step["click"])[..] {
            let count = step["count"].as_i64().unwrap_or(1).max(1);
            push_mouse(&mut out, json!({ "type": "mouseMoved", "x": x, "y": y, "modifiers": modifiers }));
            for n in 1..=count {
                push_mouse(
                    &mut out,
                    json!({ "type": "mousePressed", "x": x, "y": y, "button": "left", "buttons": 1, "clickCount": n, "modifiers": modifiers }),
                );
                push_mouse(
                    &mut out,
                    json!({ "type": "mouseReleased", "x": x, "y": y, "button": "left", "buttons": 0, "clickCount": n, "modifiers": modifiers }),
                );
            }
        } else if let [x, y] = numbers(&step["rightClick"])[..] {
            push_mouse(&mut out, json!({ "type": "mouseMoved", "x": x, "y": y, "modifiers": modifiers }));
            push_mouse(
                &mut out,
                json!({ "type": "mousePressed", "x": x, "y": y, "button": "right", "buttons": 2, "clickCount": 1, "modifiers": modifiers }),
            );
            push_mouse(
                &mut out,
                json!({ "type": "mouseReleased", "x": x, "y": y, "button": "right", "buttons": 0, "clickCount": 1, "modifiers": modifiers }),
            );
        } else if let [x1, y1, x2, y2] = numbers(&step["drag"])[..] {
            push_mouse(&mut out, json!({ "type": "mouseMoved", "x": x1, "y": y1, "modifiers": modifiers }));
            push_mouse(
                &mut out,
                json!({ "type": "mousePressed", "x": x1, "y": y1, "button": "left", "buttons": 1, "clickCount": 1, "modifiers": modifiers }),
            );
            for i in 1..=10 {
                let f = f64::from(i) / 10.0;
                push_mouse(
                    &mut out,
                    json!({
                        "type": "mouseMoved",
                        "x": x1 + (x2 - x1) * f,
                        "y": y1 + (y2 - y1) * f,
                        "button": "left",
                        "buttons": 1,
                        "modifiers": modifiers,
                    }),
                );
            }
            push_mouse(
                &mut out,
                json!({ "type": "mouseReleased", "x": x2, "y": y2, "button": "left", "buttons": 0, "clickCount": 1, "modifiers": modifiers }),
            );
        } else if let Some(wheel) = step.get("wheel") {
            let nums = numbers(wheel);
            let (x, y, dx, dy) = match nums[..] {
                [x, y] => (
                    x,
                    y,
                    step["deltaX"].as_f64().unwrap_or(0.0),
                    step["deltaY"].as_f64().unwrap_or(0.0),
                ),
                [x, y, dx, dy] => (x, y, dx, dy),
                _ => continue,
            };
            push_mouse(&mut out, json!({ "type": "mouseMoved", "x": x, "y": y, "modifiers": modifiers }));
            push_mouse(
                &mut out,
                json!({ "type": "mouseWheel", "x": x, "y": y, "deltaX": dx, "deltaY": dy, "modifiers": modifiers }),
            );
        } else if let Some(text) = step["type"].as_str() {
            for c in text.chars() {
                if c == '\n' {
                    push_key(&mut out, "Enter", "Enter", 13, Some("\r"), modifiers);
                } else if c.is_ascii_graphic() || c == ' ' {
                    let s = c.to_string();
                    let (key, code, vk, txt) = cdp_key_spec(&s);
                    push_key(&mut out, &key, &code, vk, txt.as_deref(), modifiers);
                } else {
                    out.push_back(("Input.insertText", json!({ "text": c.to_string() }).to_string()));
                }
            }
        } else if let Some(name) = step["key"].as_str() {
            let (key, code, vk, text) = cdp_key_spec(name);
            push_key(&mut out, &key, &code, vk, text.as_deref(), modifiers);
        }
    }
    out
}

/// Saves a picture of the page as a PNG via WebView2 DevTools Protocol, then
/// sets window.__fmessSnapshotDone to `{ ok, path, error }` and notifies `done_tx`.
#[cfg(windows)]
fn snapshot<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
    path: String,
    done_tx: Option<mpsc::Sender<Result<String, String>>>,
) {
    use base64::Engine;
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows_core::HSTRING;

    let page = window.clone();
    let res = window.with_webview(move |webview| {
        // SAFETY: Tauri gives the live WebView2 controller on the UI thread.
        let Ok(core) = (unsafe { webview.controller().CoreWebView2() }) else {
            finish_snapshot(&page, path, Err("no CoreWebView2".into()), done_tx);
            return;
        };
        let done_page = page.clone();
        let cb_path = path.clone();
        let cb_tx = done_tx.clone();
        let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |err, result| {
            if let Err(err) = err {
                finish_snapshot(&done_page, cb_path.clone(), Err(format!("CDP error: {err}")), cb_tx.clone());
                return Ok(());
            }
            let bytes = serde_json::from_str::<serde_json::Value>(&result)
                .map_err(|e| format!("invalid screenshot JSON: {e}"))
                .and_then(|value| {
                    value["data"]
                        .as_str()
                        .map(str::to_owned)
                        .ok_or_else(|| "missing screenshot data field".to_owned())
                })
                .and_then(|data| {
                    base64::engine::general_purpose::STANDARD
                        .decode(data)
                        .map_err(|e| format!("invalid screenshot base64: {e}"))
                });
            let write_res = bytes.and_then(|bytes| {
                let p = Path::new(&cb_path);
                if let Some(parent) = p.parent() {
                    if !parent.as_os_str().is_empty() {
                        fs::create_dir_all(parent).map_err(|e| format!("create_dir_all failed: {e}"))?;
                    }
                }
                fs::write(p, bytes).map_err(|e| format!("write failed: {e}"))
            });
            finish_snapshot(&done_page, cb_path.clone(), write_res, cb_tx.clone());
            Ok(())
        }));
        let method = HSTRING::from("Page.captureScreenshot");
        let params = HSTRING::from(r#"{"format":"png"}"#);
        // SAFETY: COM call on the UI thread with valid HSTRINGs and handler.
        if let Err(err) = unsafe { core.CallDevToolsProtocolMethod(&method, &params, &handler) } {
            finish_snapshot(&page, path, Err(format!("CDP dispatch failed: {err}")), done_tx);
        }
    });
    if let Err(err) = res {
        // with_webview itself failed (e.g. window closed).
        let _ = err;
    }
}

#[cfg(test)]
mod tests {
    use super::{
        cdp_commands_for_steps, classify_probe_action, env_bool_from, loggable, parse_bool,
        parse_probe_envelope, validate_snapshot_path, write_report_atomic, ProbeAction,
        ProbeConfig, ProbeEnvelope, ProbeReport, ReadyMode,
    };
    use serde_json::json;
    use std::{collections::HashMap, ffi::OsString, fs, path::PathBuf};
    use tauri::Url;

    fn log(url: &str) -> String {
        loggable(&Url::parse(url).unwrap())
    }

    fn lookup_map(entries: &[(&str, &str)]) -> HashMap<String, OsString> {
        entries
            .iter()
            .map(|(k, v)| ((*k).to_owned(), OsString::from(*v)))
            .collect()
    }

    #[test]
    fn env_parsing_and_bool_precedence() {
        assert_eq!(parse_bool("1"), Some(true));
        assert_eq!(parse_bool("true"), Some(true));
        assert_eq!(parse_bool("YES"), Some(true));
        assert_eq!(parse_bool("0"), Some(false));
        assert_eq!(parse_bool("false"), Some(false));
        assert_eq!(parse_bool("No"), Some(false));
        assert_eq!(parse_bool(""), Some(false));
        assert_eq!(parse_bool("maybe"), None);

        // MESSA_* overrides FMESS_* even when explicitly false.
        let m = lookup_map(&[("FMESS_NO_INJECT", "1"), ("MESSA_NO_INJECT", "0")]);
        assert_eq!(env_bool_from("NO_INJECT", |k| m.get(k).cloned()), Some(false));

        // Legacy fallback when MESSA_* is absent.
        let m = lookup_map(&[("FMESS_PROBE", "p.js")]);
        let cfg = ProbeConfig::from_lookup(|k| m.get(k).cloned()).unwrap();
        assert_eq!(cfg.ready_mode, ReadyMode::Legacy);
        assert_eq!(cfg.delay_secs, 15.0);
        assert!(!cfg.exit_on_finish);

        // Structured mode defaults.
        let m = lookup_map(&[
            ("MESSA_PROBE", "p.js"),
            ("MESSA_PROBE_OUT", "out.json"),
            ("MESSA_WINDOW_SIZE", "1280X720"),
            ("MESSA_PROBE_MAX_RELOADS", "1"),
            ("MESSA_PROBE_RUN_ID", "run-123"),
        ]);
        let cfg = ProbeConfig::from_lookup(|k| m.get(k).cloned()).unwrap();
        assert_eq!(cfg.ready_mode, ReadyMode::Chats);
        assert_eq!(cfg.delay_secs, 1.0);
        assert!(cfg.exit_on_finish);
        assert_eq!(cfg.window_size, Some((1280.0, 720.0)));
        assert_eq!(cfg.max_reloads, 1);
        assert_eq!(cfg.run_id.as_deref(), Some("run-123"));

        // Explicit PROBE_READY=any defaults delay to 0.
        let m = lookup_map(&[("MESSA_PROBE", "p.js"), ("MESSA_PROBE_READY", "any")]);
        let cfg = ProbeConfig::from_lookup(|k| m.get(k).cloned()).unwrap();
        assert_eq!(cfg.ready_mode, ReadyMode::Any);
        assert_eq!(cfg.delay_secs, 0.0);
    }

    #[test]
    fn tagged_envelope_and_actions() {
        assert_eq!(parse_probe_envelope("null"), None);
        assert_eq!(
            parse_probe_envelope(r#""{\"__ok\":true,\"value\":{\"count\":3}}""#),
            Some(ProbeEnvelope::Ok(json!({ "count": 3 })))
        );
        assert_eq!(
            parse_probe_envelope(r#""{\"__ok\":false,\"error\":\"boom\"}""#),
            Some(ProbeEnvelope::Err("boom".into()))
        );
        assert_eq!(classify_probe_action(&json!("again")), ProbeAction::Reload { legacy: true });
        assert_eq!(
            classify_probe_action(&json!({ "__messaProbeAction": "reload" })),
            ProbeAction::Reload { legacy: false }
        );
        assert_eq!(
            classify_probe_action(&json!({ "__messaProbeAction": "retry", "delayMs": 250 })),
            ProbeAction::Retry { delay_ms: 250 }
        );
        assert_eq!(classify_probe_action(&json!({ "ok": true })), ProbeAction::Done);
    }

    #[test]
    fn report_serialization_and_atomic_write() {
        let dir = std::env::temp_dir().join(format!("messa-probe-test-{}", std::process::id()));
        let out = dir.join("report.json");
        let report = ProbeReport {
            run_id: Some("r1".into()),
            status: "ok".into(),
            phase: "probe".into(),
            result: Some(json!({ "rows": 5 })),
            error: None,
            reloads: 1,
            elapsed_ms: 1200,
            ready_ms: Some(800),
            probe_ms: Some(300),
            snapshot_ms: Some(100),
            page_errors: vec!["[main] warn".into()],
            snapshot_path: Some("s.png".into()),
            snapshot_saved: true,
        };
        write_report_atomic(&out, &report).unwrap();
        let parsed: serde_json::Value = serde_json::from_slice(&fs::read(&out).unwrap()).unwrap();
        assert_eq!(parsed["runId"], "r1");
        assert_eq!(parsed["status"], "ok");
        assert_eq!(parsed["reloads"], 1);
        assert_eq!(parsed["readyMs"], 800);
        assert_eq!(parsed["snapshotSaved"], true);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn snapshot_path_validation() {
        let base = std::env::temp_dir().join(format!("messa-snap-allow-{}", std::process::id()));
        fs::create_dir_all(&base).unwrap();
        let ok = base.join("shot.png");
        assert!(validate_snapshot_path(&ok.to_string_lossy(), std::slice::from_ref(&base)).is_ok());
        let nested = base.join("sub").join("shot.png");
        assert!(validate_snapshot_path(&nested.to_string_lossy(), std::slice::from_ref(&base)).is_ok());
        let trav = format!("{}\\..\\evil.png", base.display());
        assert!(validate_snapshot_path(&trav, std::slice::from_ref(&base)).is_err());
        let outside = PathBuf::from(if cfg!(windows) { r"C:\Windows\Temp\x.png" } else { "/etc/x.png" });
        assert!(validate_snapshot_path(&outside.to_string_lossy(), std::slice::from_ref(&base)).is_err());
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn logged_urls_keep_no_private_parts() {
        assert_eq!(
            log("https://www.facebook.com/messages/t/123/?token=abc&x=1#frag"),
            "https://www.facebook.com/messages/t/123/?token,x"
        );
        assert_eq!(log("https://example.com/private/path?q=secret"), "https://example.com/…");
        assert_eq!(log("mailto:someone@example.com"), "mailto:…");
        assert_eq!(log("tel:+84123456789"), "tel:…");
        assert_eq!(log("data:text/plain,hello"), "data:…");
        assert_eq!(log("about:blank"), "about:blank");
    }

    #[test]
    fn cdp_steps_cover_mouse_wheel_type_and_keys() {
        let steps = vec![
            json!({ "click": [10, 20], "count": 2 }),
            json!({ "rightClick": [30, 40] }),
            json!({ "drag": [0, 0, 100, 50] }),
            json!({ "wheel": [50, 60], "deltaX": 0, "deltaY": -120, "modifiers": ["Control", "Shift"] }),
            json!({ "wheel": [50, 60, 10, 20] }),
            json!({ "type": "aế" }),
            json!({ "key": "Escape" }),
            json!({ "key": "k", "modifiers": ["Control"] }),
        ];
        let cmds: Vec<(&str, serde_json::Value)> = cdp_commands_for_steps(&steps)
            .into_iter()
            .map(|(m, p)| (m, serde_json::from_str(&p).unwrap()))
            .collect();

        // Double click: mouseMoved + 2 * (mousePressed + mouseReleased)
        assert_eq!(cmds[0].1["type"], "mouseMoved");
        assert_eq!(cmds[1].1["clickCount"], 1);
        assert_eq!(cmds[3].1["clickCount"], 2);
        assert_eq!(cmds[4].1["type"], "mouseReleased");
        assert_eq!(cmds[4].1["clickCount"], 2);

        // Right click
        assert_eq!(cmds[6].1["button"], "right");
        assert_eq!(cmds[6].1["buttons"], 2);
        assert_eq!(cmds[7].1["type"], "mouseReleased");

        // Drag: move + down + 10 moves + up = 13 commands (indices 8..21)
        assert_eq!(cmds[9].1["type"], "mousePressed");
        assert_eq!(cmds[19].1["type"], "mouseMoved");
        assert_eq!(cmds[19].1["x"], 100.0);
        assert_eq!(cmds[20].1["type"], "mouseReleased");

        // Wheel with modifiers (Control=2 | Shift=8 = 10)
        assert_eq!(cmds[22].1["type"], "mouseWheel");
        assert_eq!(cmds[22].1["deltaY"], -120.0);
        assert_eq!(cmds[22].1["modifiers"], 10);

        // 4-element wheel shorthand
        assert_eq!(cmds[24].1["type"], "mouseWheel");
        assert_eq!(cmds[24].1["deltaX"], 10.0);
        assert_eq!(cmds[24].1["deltaY"], 20.0);

        // Type ASCII + non-ASCII
        assert_eq!(cmds[25].0, "Input.dispatchKeyEvent");
        assert_eq!(cmds[25].1["type"], "keyDown");
        assert_eq!(cmds[25].1["text"], "a");
        assert_eq!(cmds[27].0, "Input.insertText");
        assert_eq!(cmds[27].1["text"], "ế");

        // Escape
        assert_eq!(cmds[28].1["type"], "rawKeyDown");
        assert_eq!(cmds[28].1["windowsVirtualKeyCode"], 27);

        // Ctrl+K uses rawKeyDown with no text
        assert_eq!(cmds[30].1["type"], "rawKeyDown");
        assert_eq!(cmds[30].1["code"], "KeyK");
        assert_eq!(cmds[30].1["modifiers"], 2);
        assert!(cmds[30].1.get("text").is_none());
    }
}
