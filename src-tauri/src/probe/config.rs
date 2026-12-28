// Debug builds only: probe env/CLI parsing, report persistence, path
// validation, logging redaction, and injected script builders.
// Accepts MESSA_* env vars:
//   MESSA_PROBE=<file.js>            async function body (may await, must return)
//   MESSA_PROBE_STEPS=<steps.json>   ordered multi-window steps JSON array
//   MESSA_PROBE_WINDOW=main|settings target window for single-script probe (default "main")
//   MESSA_PROBE_OUT=<report.json>    atomic structured JSON report; implies auto-exit
//   MESSA_PROBE_EXIT=0|1             explicitly toggle app.exit(code)
//   MESSA_PROBE_READY=chats|any|none|settings readiness gate (default "chats" in structured mode)
//   MESSA_PROBE_READY_WAIT=<seconds> readiness timeout (default 30)
//   MESSA_PROBE_DELAY=<seconds>      post-ready settle (1 in structured chats, 0 any/none/settings, 15 legacy)
//   MESSA_PROBE_WAIT=<seconds>       overall probe execution timeout (default 60)
//   MESSA_PROBE_MAX_RELOADS=<n>      cap on probe-requested reloads (default 3)
//   MESSA_PROBE_NO_FOCUS=0|1         do not focus target window; run off-screen & non-activating (default false)
//   MESSA_PROBE_PROFILE=<abs_dir>    isolated persistent profile for Env #2 live probes (skips prod single-instance mutex)
//   MESSA_PROBE_OBSERVE_PAINT=0|1    install document-start paint observer before inject.js
//   MESSA_PROBE_PERF_METRICS=0|1     capture WebView2 CDP Performance.getMetrics in report
//   MESSA_PROBE_RUN_ID=<id>          echoed in the structured report
//   MESSA_WINDOW_SIZE=<w>x<h>        resize main window first (window-state disabled in probe mode)
//   MESSA_SNAPSHOT=<file.png>        capture PNG via WebView2 before writing report
//   MESSA_SNAPSHOT_REDACT=0|1        enable redactMode before final snapshot and restore after
//   MESSA_PROXY=<http://host:port>   route webview traffic through proxy (webview.rs)
//   MESSA_NO_INJECT=0|1              skip inject.js and audio-idle.js (webview.rs)
//
// Exit codes when auto-exit is active:
//   0 = ok, 1 = error, 2 = collision, 3 = timeout, 4 = authentication-required

use std::{
    ffi::OsString,
    fs, io,
    path::{Path, PathBuf},
    sync::OnceLock,
};

#[cfg(any(windows, test))]
use std::path::Component;

use serde::{Deserialize, Serialize};
use tauri::Url;

pub const EXIT_OK: i32 = 0;
pub const EXIT_ERROR: i32 = 1;
pub const EXIT_COLLISION: i32 = 2;
pub const EXIT_TIMEOUT: i32 = 3;
pub const EXIT_AUTH_REQUIRED: i32 = 4;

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
    lookup(&format!("MESSA_{suffix}"))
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

static PROBE_PROFILE: OnceLock<Option<PathBuf>> = OnceLock::new();

pub(crate) fn parse_probe_profile_from_lookup<F>(lookup: F) -> Result<Option<PathBuf>, String>
where
    F: Fn(&str) -> Option<OsString>,
{
    let Some(raw) = lookup("MESSA_PROBE_PROFILE") else {
        return Ok(None);
    };
    let trimmed = raw.to_string_lossy().trim().to_owned();
    if trimmed.is_empty() {
        return Err("MESSA_PROBE_PROFILE must not be empty when set".into());
    }
    let forbidden = crate::test_env::forbidden_profile_roots(&lookup);
    let profile = crate::test_env::validate_profile(&trimmed, &forbidden)
        .map_err(|err| err.replace("MESSA_TEST_PROFILE", "MESSA_PROBE_PROFILE"))?;
    Ok(Some(profile))
}

/// Validates and caches `MESSA_PROBE_PROFILE` before Tauri plugins initialize.
/// Rejects relative paths, `..`, or paths inside the production profile.
pub fn init_probe_profile() -> Option<&'static PathBuf> {
    if let Some(cached) = PROBE_PROFILE.get() {
        return cached.as_ref();
    }
    let parsed = match parse_probe_profile_from_lookup(|k| std::env::var_os(k)) {
        Ok(Some(profile)) => {
            if let Err(err) = fs::create_dir_all(&profile) {
                eprintln!(
                    "[probe] could not create MESSA_PROBE_PROFILE {}: {err}",
                    profile.display()
                );
                std::process::exit(EXIT_COLLISION);
            }
            Some(profile)
        }
        Ok(None) => None,
        Err(err) => {
            eprintln!("[probe] {err}");
            std::process::exit(EXIT_COLLISION);
        }
    };
    let _ = PROBE_PROFILE.set(parsed);
    PROBE_PROFILE.get().and_then(Option::as_ref)
}

#[cfg(windows)]
pub fn probe_profile() -> Option<&'static PathBuf> {
    PROBE_PROFILE.get().and_then(Option::as_ref)
}

pub fn is_probe_mode() -> bool {
    env_string("PROBE").is_some() || env_string("PROBE_STEPS").is_some()
}

pub fn no_focus() -> bool {
    env_bool("PROBE_NO_FOCUS").unwrap_or(false)
}

/// True when running an automated probe in non-focusing background mode:
/// windows spawn off-screen, hidden from the taskbar, and non-activating so
/// they never flash over or steal input from the user's desktop.
pub fn is_background_window() -> bool {
    is_probe_mode() && no_focus()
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TargetWindow {
    Main,
    Settings,
}

impl TargetWindow {
    fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "main" => Some(Self::Main),
            "settings" => Some(Self::Settings),
            _ => None,
        }
    }

    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::Main => crate::MAIN_WINDOW,
            Self::Settings => crate::webview::SETTINGS_WINDOW,
        }
    }
}

fn default_target_window() -> TargetWindow {
    TargetWindow::Main
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ReadyMode {
    Legacy,
    Chats,
    Any,
    None,
    Settings,
}

impl ReadyMode {
    fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "chats" => Some(Self::Chats),
            "any" => Some(Self::Any),
            "none" => Some(Self::None),
            "settings" => Some(Self::Settings),
            "legacy" => Some(Self::Legacy),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeStep {
    #[serde(default = "default_target_window")]
    pub window: TargetWindow,
    pub script: PathBuf,
    pub ready: Option<ReadyMode>,
    #[serde(default)]
    pub wait_reload: bool,
}

pub(super) fn parse_probe_steps(raw: &str) -> Result<Vec<ProbeStep>, String> {
    let steps: Vec<ProbeStep> =
        serde_json::from_str(raw).map_err(|err| format!("invalid steps JSON: {err}"))?;
    if steps.is_empty() {
        return Err("steps array must not be empty".into());
    }
    Ok(steps)
}

#[derive(Debug, Clone)]
pub struct ProbeConfig {
    pub probe_path: Option<PathBuf>,
    pub steps_path: Option<PathBuf>,
    pub target_window: TargetWindow,
    pub out_path: Option<PathBuf>,
    pub exit_on_finish: bool,
    pub ready_mode: ReadyMode,
    pub ready_wait_secs: f64,
    pub delay_secs: f64,
    pub wait_secs: f64,
    pub max_reloads: usize,
    pub no_focus: bool,
    pub window_size: Option<(f64, f64)>,
    #[cfg_attr(not(windows), allow(dead_code))]
    pub snapshot_path: Option<PathBuf>,
    #[cfg_attr(not(windows), allow(dead_code))]
    pub snapshot_redact: bool,
    pub perf_metrics: bool,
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
        let probe_path = env_string_from("PROBE", lookup).map(PathBuf::from);
        let steps_path = env_string_from("PROBE_STEPS", lookup).map(PathBuf::from);
        if probe_path.is_none() && steps_path.is_none() {
            return None;
        }
        let target_window = env_string_from("PROBE_WINDOW", lookup)
            .and_then(|v| TargetWindow::parse(&v))
            .unwrap_or(TargetWindow::Main);
        let out_path = env_string_from("PROBE_OUT", lookup).map(PathBuf::from);
        let explicit_exit = env_bool_from("PROBE_EXIT", lookup);
        let exit_on_finish = explicit_exit.unwrap_or(out_path.is_some());
        let explicit_ready = env_string_from("PROBE_READY", lookup);
        let structured = out_path.is_some() || exit_on_finish;
        let ready_mode = match explicit_ready.as_deref() {
            Some(val) => ReadyMode::parse(val).unwrap_or(ReadyMode::Chats),
            None if target_window == TargetWindow::Settings && steps_path.is_none() => {
                ReadyMode::Settings
            }
            None if structured => ReadyMode::Chats,
            None => ReadyMode::Legacy,
        };
        let default_delay = match ready_mode {
            ReadyMode::Legacy => 15.0,
            ReadyMode::Chats => 1.0,
            ReadyMode::Any | ReadyMode::None | ReadyMode::Settings => 0.0,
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
        let snapshot_redact = env_bool_from("SNAPSHOT_REDACT", lookup).unwrap_or(false);
        let perf_metrics = env_bool_from("PROBE_PERF_METRICS", lookup).unwrap_or(false);
        let run_id = env_string_from("PROBE_RUN_ID", lookup);

        Some(Self {
            probe_path,
            steps_path,
            target_window,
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
            snapshot_redact,
            perf_metrics,
            run_id,
        })
    }

    #[cfg(windows)]
    pub(super) fn allowed_snapshot_dirs(&self) -> Vec<PathBuf> {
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
    pub perf_metrics: Option<serde_json::Value>,
}

pub(super) fn exit_code_for_status(status: &str) -> i32 {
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

/// A URL as it may be printed: query keys only (values can be tokens), no
/// fragment. Off Facebook only the host, as a path can say what was shared,
/// and only the scheme of mailto:, tel: or data: (an address, a number, a file).
pub fn loggable(url: &Url) -> String {
    let host = match (url.scheme(), url.host_str()) {
        ("about", _) => return url.as_str().to_owned(),
        ("http" | "https", Some(host)) => host,
        (scheme, _) => return format!("{scheme}:…"),
    };
    let on_facebook = [
        "facebook.com",
        "messenger.com",
        "fbcdn.net",
        "fbsbx.com",
        "facebook.net",
    ]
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
    } else if crate::test_env::is_active() {
        "blocked"
    } else if matches!(url.scheme(), "http" | "https" | "mailto" | "tel") {
        "opened externally"
    } else {
        "blocked"
    };
    eprintln!("[nav] {label} {verdict} {}", loggable(url));
}

#[cfg(any(windows, test))]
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

#[cfg(any(windows, test))]
pub(super) fn validate_snapshot_path(
    raw: &str,
    allowed_dirs: &[PathBuf],
) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("empty snapshot path".into());
    }
    let candidate = PathBuf::from(trimmed);
    if !candidate.is_absolute() {
        return Err("snapshot path must be absolute".into());
    }
    if candidate
        .components()
        .any(|c| matches!(c, Component::ParentDir))
    {
        return Err("snapshot path must not contain '..'".into());
    }
    let Some(parent) = candidate.parent() else {
        return Err("snapshot path has no parent directory".into());
    };
    let norm_parent = crate::test_env::normalize_path_for_compare(parent);
    let allowed = allowed_dirs.iter().any(|dir| {
        let norm_dir = crate::test_env::normalize_path_for_compare(dir);
        path_starts_with_ci(&norm_parent, &norm_dir)
    });
    if !allowed {
        return Err("snapshot path is outside allowed output directories".into());
    }
    Ok(candidate)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum CpuProfileRequest {
    Start { interval_us: u32 },
    Stop,
}

pub(super) const DEFAULT_CPU_PROFILE_INTERVAL_US: u32 = 1000;
const MIN_CPU_PROFILE_INTERVAL_US: u32 = 100;
const MAX_CPU_PROFILE_INTERVAL_US: u32 = 100_000;

pub(super) fn parse_cpu_profile_request(
    val: &serde_json::Value,
) -> Result<Option<CpuProfileRequest>, String> {
    if val.is_null() {
        return Ok(None);
    }
    let Some(obj) = val.as_object() else {
        return Err("cpuProfile request must be an object".into());
    };
    match obj.get("action").and_then(|v| v.as_str()) {
        Some("start") => {
            let raw = match obj.get("intervalUs") {
                None | Some(serde_json::Value::Null) => f64::from(DEFAULT_CPU_PROFILE_INTERVAL_US),
                Some(v) => v
                    .as_f64()
                    .filter(|n| n.is_finite() && *n > 0.0)
                    .ok_or_else(|| "cpuProfile intervalUs must be a positive number".to_owned())?,
            };
            let interval_us = (raw.round() as u64).clamp(
                u64::from(MIN_CPU_PROFILE_INTERVAL_US),
                u64::from(MAX_CPU_PROFILE_INTERVAL_US),
            ) as u32;
            Ok(Some(CpuProfileRequest::Start { interval_us }))
        }
        Some("stop") => Ok(Some(CpuProfileRequest::Stop)),
        _ => Err("cpuProfile action must be 'start' or 'stop'".into()),
    }
}

pub const PROBE_TEST_PRELUDE_JS: &str = r#"if (!window.__messaTest) {
  const __sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const __waitFor = async (fn, { timeout = 5000, interval = 50 } = {}) => {
    const deadline = Date.now() + timeout;
    while (true) {
      const value = await fn();
      if (value) return value;
      if (Date.now() >= deadline) throw new Error('waitFor timed out after ' + timeout + 'ms');
      await __sleep(Math.min(interval, Math.max(1, deadline - Date.now())));
    }
  };
  const __input = async (steps, { timeout = 10000 } = {}) => {
    const prev = window.__fmessInputDone || 0;
    window.__fmessInputError = null;
    window.__fmessInputRequest = steps;
    const deadline = Date.now() + timeout;
    while ((window.__fmessInputDone || 0) === prev) {
      if (Date.now() > deadline) throw new Error('CDP input timed out after ' + timeout + 'ms');
      await __sleep(30);
    }
    if (window.__fmessInputError) throw new Error(String(window.__fmessInputError));
  };
  const __withOpts = (base, opts) => {
    const step = Object.assign({}, base);
    if (opts && opts.modifiers !== undefined) step.modifiers = opts.modifiers;
    if (opts && opts.count !== undefined) step.count = opts.count;
    return __input([step], opts && opts.timeout ? { timeout: opts.timeout } : undefined);
  };
  const __perfMetrics = async (label, { timeout = 10000 } = {}) => {
    const prev = window.__messaPerfMetricsDone || 0;
    window.__messaPerfMetricsError = null;
    window.__messaPerfMetricsRequest = label || true;
    const deadline = Date.now() + timeout;
    while ((window.__messaPerfMetricsDone || 0) === prev) {
      if (Date.now() > deadline) throw new Error('Performance.getMetrics timed out after ' + timeout + 'ms');
      await __sleep(30);
    }
    if (window.__messaPerfMetricsError) throw new Error(String(window.__messaPerfMetricsError));
    return window.__messaPerfMetricsResult || {};
  };
  const __cpuProfileRequest = async (payload, label, timeout) => {
    const prev = window.__messaCpuProfileDone || 0;
    window.__messaCpuProfileError = null;
    window.__messaCpuProfileRequest = payload;
    const deadline = Date.now() + timeout;
    while ((window.__messaCpuProfileDone || 0) === prev) {
      if (Date.now() > deadline) throw new Error(label + ' timed out after ' + timeout + 'ms');
      await __sleep(30);
    }
    if (window.__messaCpuProfileError) throw new Error(String(window.__messaCpuProfileError));
    return window.__messaCpuProfileResult;
  };
  const __cpuProfileStart = (intervalUs = 1000, { timeout = 10000 } = {}) =>
    __cpuProfileRequest({ action: 'start', intervalUs }, 'Profiler.start', timeout);
  const __cpuProfileStop = ({ timeout = 15000 } = {}) =>
    __cpuProfileRequest({ action: 'stop' }, 'Profiler.stop', timeout);
  const __snapshot = async (path, { timeout = 15000 } = {}) => {
    window.__fmessSnapshotDone = null;
    window.__fmessSnapshotRequest = path;
    const deadline = Date.now() + timeout;
    while (!window.__fmessSnapshotDone) {
      if (Date.now() > deadline) throw new Error('snapshot timed out after ' + timeout + 'ms');
      await __sleep(40);
    }
    const res = window.__fmessSnapshotDone;
    if (!res.ok) throw new Error(String(res.error || 'snapshot failed'));
    return res;
  };
  const __fnv1a = (input) => {
    const s = String(input ?? '');
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i += 1) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  };
  const __rowTexts = (row) => {
    const texts = [];
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const isEmoji = node instanceof HTMLImageElement && node.alt && node.getBoundingClientRect().width <= 24;
      if (node.nodeType !== Node.TEXT_NODE && !isEmoji) continue;
      const text = isEmoji ? node.alt : node.textContent.trim();
      const box = (isEmoji ? node : node.parentElement)?.getBoundingClientRect();
      if (text && box) texts.push({ text, visible: box.width > 1 && box.height > 1 });
    }
    return texts;
  };
  const __isReadRow = async (row) => {
    if (!row || !(row instanceof Element)) return { read: false, reason: 'missing-row' };
    const texts = __rowTexts(row);
    const nameIdx = texts.findIndex((p) => p.visible);
    if (nameIdx < 0) return { read: false, reason: 'no-visible-text' };
    if (texts.slice(nameIdx + 1).some((p) => !p.visible)) {
      return { read: false, reason: 'hidden-unread-text' };
    }
    if (row.matches?.('[data-fmess-unread], [aria-label*="unread" i]') || row.querySelector?.('[data-fmess-unread], [aria-label*="unread" i]')) {
      return { read: false, reason: 'unread-marker' };
    }
    const spans = row.querySelectorAll('span');
    for (const el of spans) {
      if (el.childElementCount !== 0 || !el.textContent.trim()) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) continue;
      const w = parseInt(getComputedStyle(el).fontWeight, 10);
      if (Number.isFinite(w) && w >= 600) return { read: false, reason: 'bold-text' };
    }
    if (typeof window.require === 'function') {
      const href = row.getAttribute?.('href') || row.querySelector?.('a[href*="/t/"]')?.getAttribute('href') || '';
      const threadId = href.match(/\/t\/(\d+)/)?.[1];
      let hasMwp = false;
      try {
        window.require('Bootloader');
        hasMwp = true;
      } catch {}
      if (threadId && hasMwp) {
        try {
          await new Promise((resolve) => {
            const timer = setTimeout(resolve, 10000);
            try {
              window.require('Bootloader').loadModules(['ReQL', 'LSDatabaseSingleton', 'MWPIsThreadUnread'], () => {
                clearTimeout(timer);
                resolve();
              }, 'messa-test');
            } catch {
              clearTimeout(timer);
              resolve();
            }
          });
          const mod = window.require('MWPIsThreadUnread');
          if (typeof mod?.isThreadUnreadForViewer === 'function') {
            const ReQL = window.require('ReQL');
            const db = await window.require('LSDatabaseSingleton').LSDatabaseSingleton;
            const key = [Number(BigInt(threadId) >> 32n), Number(BigInt(threadId) & 0xffffffffn)];
            const thread = await ReQL.firstAsync(ReQL.fromTableAscending(db.tables.threads).getKeyRange(key));
            if (!thread) return { read: false, reason: 'thread-missing-in-db' };
            if (mod.isThreadUnreadForViewer(thread)) return { read: false, reason: 'mwp-unread' };
            return { read: true, reason: 'dom+mwp-read' };
          }
        } catch {
          return { read: false, reason: 'mwp-check-error' };
        }
      }
    }
    return { read: true, reason: 'dom-read' };
  };
  window.__messaTest = {
    sleep: __sleep,
    waitFor: __waitFor,
    input: __input,
    click: (x, y, opts) => __withOpts({ click: [x, y] }, opts),
    rightClick: (x, y, opts) => __withOpts({ rightClick: [x, y] }, opts),
    drag: (x1, y1, x2, y2, opts) => __withOpts({ drag: [x1, y1, x2, y2] }, opts),
    wheel: (x, y, dx, dy, opts) => __withOpts({ wheel: [x, y, dx, dy] }, opts),
    type: (text, opts) => __withOpts({ type: text }, opts),
    key: (name, opts) => __withOpts({ key: name }, opts),
    perfMetrics: __perfMetrics,
    cpuProfileStart: __cpuProfileStart,
    cpuProfileStop: __cpuProfileStop,
    snapshot: __snapshot,
    fnv1a: __fnv1a,
    isReadRow: __isReadRow,
  };
}"#;

pub(super) fn build_probe_start_js(script: &str) -> String {
    let encoded_script = serde_json::json!(script);
    format!(
        "window.__fmessProbe = undefined;\n\
         {PROBE_TEST_PRELUDE_JS}\n\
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
