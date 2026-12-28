// Debug builds only: orchestrates live/synthetic probes across windows.
// See `config.rs` for environment variables and exit codes.

#[cfg(any(windows, test))]
mod cdp;
mod config;

use std::{
    fs,
    sync::{mpsc, Arc, Mutex},
    thread,
    time::{Duration, Instant},
};

#[cfg(windows)]
use std::path::PathBuf;

use tauri::{AppHandle, LogicalSize, Manager, Runtime};

#[cfg(windows)]
pub use cdp::{apply_background_window, offscreen_window_origin, preflight_single_instance};
#[cfg(windows)]
pub use config::probe_profile;
use config::{build_probe_start_js, exit_code_for_status, parse_probe_steps};
pub use config::{
    init_probe_profile, is_background_window, is_probe_mode, log_navigation, loggable, no_inject,
    observe_paint, proxy_url, write_report_atomic, ProbeConfig, ProbeReport, ReadyMode,
    TargetWindow, PAINT_OBSERVER_SCRIPT,
};

const MAX_PAGE_ERRORS: usize = 200;

#[cfg(not(windows))]
pub fn preflight_single_instance() {}

#[cfg(not(windows))]
pub fn offscreen_window_origin() -> (f64, f64) {
    (16000.0, 0.0)
}

#[cfg(not(windows))]
pub fn apply_background_window<R: Runtime>(_window: &tauri::WebviewWindow<R>) {}

#[cfg(not(windows))]
fn fetch_perf_metrics<R: Runtime>(
    _window: &tauri::WebviewWindow<R>,
    _timeout: Duration,
) -> Result<serde_json::Value, String> {
    Err("Performance.getMetrics is only supported on Windows WebView2".into())
}

#[cfg(not(windows))]
fn cpu_profile_start<R: Runtime>(
    _window: &tauri::WebviewWindow<R>,
    _interval_us: u32,
    _timeout: Duration,
) -> Result<serde_json::Value, String> {
    Err("Profiler.start is only supported on Windows WebView2".into())
}

#[cfg(not(windows))]
fn cpu_profile_stop<R: Runtime>(
    _window: &tauri::WebviewWindow<R>,
    _timeout: Duration,
) -> Result<serde_json::Value, String> {
    Err("Profiler.stop is only supported on Windows WebView2".into())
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
pub(super) fn decode_eval_json<T: serde::de::DeserializeOwned>(raw: &str) -> Option<T> {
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
        Some(ProbeEnvelope::Err(format!(
            "unexpected probe envelope: {val}"
        )))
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
    let raw = rx
        .recv_timeout(remaining.min(Duration::from_secs(5)))
        .ok()?;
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
                    ReadyMode::Any | ReadyMode::Settings => {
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

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct SettingsReadyState {
    ready_state: String,
    version: String,
    error: String,
    has_controls: bool,
}

fn is_settings_ready(state: &SettingsReadyState) -> bool {
    state.ready_state == "complete"
        && !state.version.trim().is_empty()
        && (state.error.trim().is_empty() || state.has_controls)
}

fn wait_for_settings_window<R: Runtime>(
    app: &AppHandle<R>,
    deadline: Instant,
) -> Result<tauri::WebviewWindow<R>, String> {
    if app
        .get_webview_window(crate::webview::SETTINGS_WINDOW)
        .is_none()
    {
        crate::webview::open_settings_window(app);
    }
    let js = "JSON.stringify({ readyState: document.readyState || '', version: (document.getElementById('version')?.textContent || '').trim(), error: (document.getElementById('error')?.textContent || '').trim(), hasControls: document.querySelectorAll('input[data-key], select[data-key]').length > 0 })";
    loop {
        if Instant::now() >= deadline {
            return Err("settings window did not become ready before timeout".into());
        }
        if let Some(win) = app.get_webview_window(crate::webview::SETTINGS_WINDOW) {
            if let Some(state) =
                eval_json_with_deadline::<R, SettingsReadyState>(&win, js, deadline)
            {
                if is_settings_ready(&state) {
                    return Ok(win);
                }
            }
        }
        sleep_clamped(Duration::from_millis(150), deadline);
    }
}

fn serve_perf_metrics_request<R: Runtime>(window: &tauri::WebviewWindow<R>, deadline: Instant) {
    #[cfg(windows)]
    use cdp::fetch_perf_metrics;

    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return;
    }
    let (tx, rx) = mpsc::channel();
    let _ = window.eval_with_callback(
        "JSON.stringify(window.__messaPerfMetricsRequest ?? null)",
        move |result| {
            let _ = tx.send(result);
        },
    );
    let Ok(result) = rx.recv_timeout(remaining.min(Duration::from_secs(5))) else {
        return;
    };
    let req = decode_eval_json::<serde_json::Value>(&result);
    if matches!(req, None | Some(serde_json::Value::Null)) {
        return;
    }
    let _ = window.eval("window.__messaPerfMetricsRequest = null;");
    match fetch_perf_metrics(window, remaining.min(Duration::from_secs(5))) {
        Ok(metrics) => {
            let _ = window.eval(format!(
                "window.__messaPerfMetricsResult = {metrics}; window.__messaPerfMetricsError = null; window.__messaPerfMetricsDone = (window.__messaPerfMetricsDone || 0) + 1;"
            ));
        }
        Err(err) => {
            let err_json = serde_json::json!(err);
            let _ = window.eval(format!(
                "window.__messaPerfMetricsResult = null; window.__messaPerfMetricsError = {err_json}; window.__messaPerfMetricsDone = (window.__messaPerfMetricsDone || 0) + 1;"
            ));
        }
    }
}

fn serve_cpu_profile_request<R: Runtime>(window: &tauri::WebviewWindow<R>, deadline: Instant) {
    #[cfg(windows)]
    use cdp::{cpu_profile_start, cpu_profile_stop};

    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return;
    }
    let (tx, rx) = mpsc::channel();
    let _ = window.eval_with_callback(
        "JSON.stringify(window.__messaCpuProfileRequest ?? null)",
        move |result| {
            let _ = tx.send(result);
        },
    );
    let Ok(result) = rx.recv_timeout(remaining.min(Duration::from_secs(5))) else {
        return;
    };
    let Some(raw_req) = decode_eval_json::<serde_json::Value>(&result) else {
        return;
    };
    if raw_req.is_null() {
        return;
    }
    let _ = window.eval("window.__messaCpuProfileRequest = null;");
    let timeout = remaining.min(Duration::from_secs(30));
    let started = Instant::now();
    let outcome = match config::parse_cpu_profile_request(&raw_req) {
        Ok(Some(config::CpuProfileRequest::Start { interval_us })) => {
            cpu_profile_start(window, interval_us, timeout)
        }
        Ok(Some(config::CpuProfileRequest::Stop)) => cpu_profile_stop(window, timeout),
        Ok(None) => return,
        Err(err) => Err(err),
    };
    match outcome {
        Ok(payload) => {
            let payload_json = payload.to_string();
            let payload_bytes = payload_json.len();
            let js = format!(
                "window.__messaCpuProfileResult = {payload_json}; window.__messaCpuProfileError = null; window.__messaCpuProfileDone = (window.__messaCpuProfileDone || 0) + 1;"
            );
            if let Err(err) = window.eval(js) {
                let err_msg = format!("eval cpuProfile result failed: {err}");
                eprintln!(
                    "[probe] {err_msg} (after {} ms, {payload_bytes} bytes)",
                    started.elapsed().as_millis()
                );
                let err_json = serde_json::json!(err_msg);
                let _ = window.eval(format!(
                    "window.__messaCpuProfileResult = null; window.__messaCpuProfileError = {err_json}; window.__messaCpuProfileDone = (window.__messaCpuProfileDone || 0) + 1;"
                ));
            } else if started.elapsed() > Duration::from_secs(2) || payload_bytes > 2_000_000 {
                eprintln!(
                    "[probe] cpuProfile ok in {} ms ({payload_bytes} bytes)",
                    started.elapsed().as_millis()
                );
            }
        }
        Err(err) => {
            eprintln!(
                "[probe] cpuProfile error in {} ms: {err}",
                started.elapsed().as_millis()
            );
            let err_json = serde_json::json!(err);
            let _ = window.eval(format!(
                "window.__messaCpuProfileResult = null; window.__messaCpuProfileError = {err_json}; window.__messaCpuProfileDone = (window.__messaCpuProfileDone || 0) + 1;"
            ));
        }
    }
}

enum StepOutcome {
    Ok {
        value: serde_json::Value,
        probe_ms: u64,
    },
    Err {
        phase: &'static str,
        status: &'static str,
        value: Option<serde_json::Value>,
        error: String,
        probe_ms: u64,
    },
}

fn execute_script_on_window<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
    script: &str,
    ready_mode: ReadyMode,
    cfg: &ProbeConfig,
    #[cfg(windows)] allowed_dirs: &[PathBuf],
    overall_deadline: Instant,
    reloads: &mut usize,
) -> StepOutcome {
    let probe_start = Instant::now();
    let start_js = build_probe_start_js(script);
    let _ = window.eval(&start_js);

    loop {
        if Instant::now() >= overall_deadline {
            return StepOutcome::Err {
                phase: "probe",
                status: "timeout",
                value: None,
                error: format!("no result after {} s", cfg.wait_secs),
                probe_ms: probe_start.elapsed().as_millis() as u64,
            };
        }

        sleep_clamped(Duration::from_millis(250), overall_deadline);

        #[cfg(windows)]
        cdp::serve_snapshot_request(window, allowed_dirs, overall_deadline);
        #[cfg(windows)]
        cdp::serve_input_request(window, overall_deadline);
        serve_perf_metrics_request(window, overall_deadline);
        serve_cpu_profile_request(window, overall_deadline);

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
                return StepOutcome::Err {
                    phase: "probe",
                    status: "error",
                    value: None,
                    error: err,
                    probe_ms: probe_start.elapsed().as_millis() as u64,
                };
            }
            ProbeEnvelope::Ok(value) => match classify_probe_action(&value) {
                ProbeAction::Done => {
                    return StepOutcome::Ok {
                        value,
                        probe_ms: probe_start.elapsed().as_millis() as u64,
                    };
                }
                ProbeAction::Retry { delay_ms } => {
                    eprintln!("[probe] retry in {delay_ms} ms");
                    let _ = window.eval("window.__fmessProbe = undefined;");
                    sleep_clamped(Duration::from_millis(delay_ms), overall_deadline);
                    let _ = window.eval(&start_js);
                }
                ProbeAction::Reload { legacy } => {
                    if *reloads >= cfg.max_reloads {
                        return StepOutcome::Err {
                            phase: "reload",
                            status: "error",
                            value: Some(value),
                            error: format!("exceeded max reloads ({})", cfg.max_reloads),
                            probe_ms: probe_start.elapsed().as_millis() as u64,
                        };
                    }
                    *reloads += 1;
                    eprintln!(
                        "[probe] reload {}/{} (legacy={legacy})",
                        *reloads, cfg.max_reloads
                    );
                    let old_origin: Option<f64> = eval_json_with_deadline(
                        window,
                        "JSON.stringify(performance.timeOrigin)",
                        overall_deadline,
                    );
                    if legacy {
                        let _ = window.eval(
                            "window.__fmessProbe = undefined; window.__fmessProbeOldPage = true;",
                        );
                    } else {
                        let _ = window.eval("window.__fmessProbe = undefined; window.__fmessProbeOldPage = true; location.reload();");
                    }
                    let reload_deadline = overall_deadline
                        .min(Instant::now() + Duration::from_secs_f64(cfg.ready_wait_secs));
                    match wait_for_ready(window, ready_mode, reload_deadline, old_origin, true) {
                        ReadyOutcome::Ready(_) => {
                            if cfg.delay_secs > 0.0 {
                                sleep_clamped(
                                    Duration::from_secs_f64(cfg.delay_secs),
                                    overall_deadline,
                                );
                            }
                            let _ = window.eval(&start_js);
                        }
                        ReadyOutcome::AuthRequired => {
                            return StepOutcome::Err {
                                phase: "reload",
                                status: "authentication-required",
                                value: None,
                                error: "login form detected after reload".into(),
                                probe_ms: probe_start.elapsed().as_millis() as u64,
                            };
                        }
                        ReadyOutcome::Timeout => {
                            return StepOutcome::Err {
                                phase: "reload",
                                status: "timeout",
                                value: None,
                                error: "page did not become ready after reload".into(),
                                probe_ms: probe_start.elapsed().as_millis() as u64,
                            };
                        }
                    }
                }
            },
        }
    }
}

pub fn run<R: Runtime>(app: AppHandle<R>) {
    let error_log: ErrorLog = Arc::new(Mutex::new(Vec::new()));
    watch_page_errors(app.clone(), Arc::clone(&error_log));

    let Some(cfg) = ProbeConfig::from_env() else {
        return;
    };
    #[cfg(windows)]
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
            #[cfg(windows)]
            let (snapshot_path_out, snapshot_saved, snapshot_ms) = {
                let mut snapshot_path_out: Option<String> = None;
                let mut snapshot_saved = false;
                let mut snapshot_ms: Option<u64> = None;
                if let (Some(win), Some(snap_path)) = (window, cfg.snapshot_path.as_deref()) {
                    let snap_start = Instant::now();
                    if cfg.snapshot_redact {
                        let _ = win.eval(
                            "window.__fmessApplySettings?.({ ...(window.__fmessSettings || {}), redactMode: true });",
                        );
                        thread::sleep(Duration::from_millis(150));
                    }
                    let path_str = snap_path.to_string_lossy().into_owned();
                    snapshot_path_out = Some(path_str.clone());
                    let (tx, rx) = mpsc::channel();
                    cdp::snapshot(win, path_str, Some(tx));
                    match rx.recv_timeout(Duration::from_secs(10)) {
                        Ok(Ok(_)) => snapshot_saved = true,
                        Ok(Err(err)) => eprintln!("[snapshot] failed before exit: {err}"),
                        Err(_) => eprintln!("[snapshot] timed out before exit"),
                    }
                    if cfg.snapshot_redact {
                        let _ = win.eval(
                            "window.__fmessApplySettings?.({ ...(window.__fmessSettings || {}), redactMode: false });",
                        );
                    }
                    snapshot_ms = Some(snap_start.elapsed().as_millis() as u64);
                }
                (snapshot_path_out, snapshot_saved, snapshot_ms)
            };
            #[cfg(not(windows))]
            let (snapshot_path_out, snapshot_saved, snapshot_ms): (
                Option<String>,
                bool,
                Option<u64>,
            ) = (None, false, None);

            #[cfg(windows)]
            use cdp::fetch_perf_metrics;
            let perf_metrics = if cfg.perf_metrics {
                window.and_then(
                    |win| match fetch_perf_metrics(win, Duration::from_secs(5)) {
                        Ok(metrics) => Some(metrics),
                        Err(err) => {
                            eprintln!("[probe] perfMetrics failed: {err}");
                            None
                        }
                    },
                )
            } else {
                None
            };

            if let Some(win) = window {
                drain_window_errors(win, win.label(), &error_log, Duration::from_secs(2));
            }
            let page_errors = error_log.lock().unwrap_or_else(|e| e.into_inner()).clone();
            let elapsed_ms = started_at.elapsed().as_millis() as u64;

            if status == "ok" {
                eprintln!(
                    "[probe] ok {}",
                    result.as_ref().map_or("null".into(), |v| v.to_string())
                );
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
                perf_metrics,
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

        if let Some(steps_path) = cfg.steps_path.as_deref() {
            let raw = match fs::read_to_string(steps_path) {
                Ok(raw) => raw,
                Err(err) => {
                    finish(
                        "error",
                        "steps",
                        None,
                        Some(format!("cannot read {}: {err}", steps_path.display())),
                        reloads,
                        ready_ms,
                        probe_ms,
                        None,
                    );
                    return;
                }
            };
            let steps = match parse_probe_steps(&raw) {
                Ok(steps) => steps,
                Err(err) => {
                    finish(
                        "error",
                        "steps",
                        None,
                        Some(err),
                        reloads,
                        ready_ms,
                        probe_ms,
                        None,
                    );
                    return;
                }
            };
            let overall_deadline = Instant::now() + Duration::from_secs_f64(cfg.wait_secs);
            let mut step_results = Vec::with_capacity(steps.len());
            let mut total_probe_ms = 0u64;
            let mut last_win: Option<tauri::WebviewWindow<R>> = None;

            for (idx, step) in steps.iter().enumerate() {
                let script = match fs::read_to_string(&step.script) {
                    Ok(s) => s,
                    Err(err) => {
                        finish(
                            "error",
                            "steps",
                            Some(serde_json::json!({ "steps": step_results })),
                            Some(format!(
                                "step {idx}: cannot read {}: {err}",
                                step.script.display()
                            )),
                            reloads,
                            ready_ms,
                            Some(total_probe_ms),
                            last_win.as_ref(),
                        );
                        return;
                    }
                };
                let step_ready_deadline = overall_deadline
                    .min(Instant::now() + Duration::from_secs_f64(cfg.ready_wait_secs));
                let step_ready_mode = step.ready.unwrap_or(match step.window {
                    TargetWindow::Settings => ReadyMode::Settings,
                    TargetWindow::Main => cfg.ready_mode,
                });
                let win = match step.window {
                    TargetWindow::Settings => {
                        match wait_for_settings_window(&app, step_ready_deadline) {
                            Ok(w) => w,
                            Err(err) => {
                                finish(
                                    "timeout",
                                    "ready",
                                    Some(serde_json::json!({ "steps": step_results })),
                                    Some(format!("step {idx}: {err}")),
                                    reloads,
                                    ready_ms,
                                    Some(total_probe_ms),
                                    last_win.as_ref(),
                                );
                                return;
                            }
                        }
                    }
                    TargetWindow::Main => {
                        let Some(main_win) = app.get_webview_window(crate::MAIN_WINDOW) else {
                            finish(
                                "error",
                                "steps",
                                Some(serde_json::json!({ "steps": step_results })),
                                Some("main window unavailable".into()),
                                reloads,
                                ready_ms,
                                Some(total_probe_ms),
                                last_win.as_ref(),
                            );
                            return;
                        };
                        match wait_for_ready(
                            &main_win,
                            step_ready_mode,
                            step_ready_deadline,
                            None,
                            false,
                        ) {
                            ReadyOutcome::Ready(_) => main_win,
                            ReadyOutcome::AuthRequired => {
                                finish(
                                    "authentication-required",
                                    "ready",
                                    Some(serde_json::json!({ "steps": step_results })),
                                    Some(format!("step {idx}: login form detected")),
                                    reloads,
                                    ready_ms,
                                    Some(total_probe_ms),
                                    Some(&main_win),
                                );
                                return;
                            }
                            ReadyOutcome::Timeout => {
                                finish(
                                    "timeout",
                                    "ready",
                                    Some(serde_json::json!({ "steps": step_results })),
                                    Some(format!(
                                        "step {idx}: main window did not reach {step_ready_mode:?}"
                                    )),
                                    reloads,
                                    ready_ms,
                                    Some(total_probe_ms),
                                    Some(&main_win),
                                );
                                return;
                            }
                        }
                    }
                };
                if idx == 0 {
                    if let Some((width, height)) = cfg.window_size {
                        let _ = win.set_size(LogicalSize::new(width, height));
                        if cfg.no_focus {
                            apply_background_window(&win);
                        }
                        thread::sleep(Duration::from_millis(500));
                    }
                    if !cfg.no_focus {
                        let _ = win.set_focus();
                        thread::sleep(Duration::from_millis(300));
                    }
                    ready_ms = Some(started_at.elapsed().as_millis() as u64);
                }
                let pre_reload_origin = if step.wait_reload {
                    app.get_webview_window(crate::MAIN_WINDOW)
                        .and_then(|main_win| {
                            eval_json_with_deadline::<R, f64>(
                                &main_win,
                                "JSON.stringify(performance.timeOrigin)",
                                overall_deadline,
                            )
                        })
                } else {
                    None
                };

                match execute_script_on_window(
                    &win,
                    &script,
                    step_ready_mode,
                    &cfg,
                    #[cfg(windows)]
                    &allowed_dirs,
                    overall_deadline,
                    &mut reloads,
                ) {
                    StepOutcome::Ok {
                        value,
                        probe_ms: step_ms,
                    } => {
                        total_probe_ms += step_ms;
                        step_results.push(serde_json::json!({
                            "index": idx,
                            "window": step.window.as_str(),
                            "script": step.script.to_string_lossy(),
                            "status": "ok",
                            "result": value,
                            "probeMs": step_ms,
                        }));
                    }
                    StepOutcome::Err {
                        phase,
                        status,
                        value,
                        error,
                        probe_ms: step_ms,
                    } => {
                        total_probe_ms += step_ms;
                        step_results.push(serde_json::json!({
                            "index": idx,
                            "window": step.window.as_str(),
                            "script": step.script.to_string_lossy(),
                            "status": status,
                            "result": value,
                            "error": error,
                            "probeMs": step_ms,
                        }));
                        finish(
                            status,
                            phase,
                            Some(serde_json::json!({ "steps": step_results })),
                            Some(format!("step {idx}: {error}")),
                            reloads,
                            ready_ms,
                            Some(total_probe_ms),
                            Some(&win),
                        );
                        return;
                    }
                }

                if step.wait_reload {
                    let Some(main_win) = app.get_webview_window(crate::MAIN_WINDOW) else {
                        finish(
                            "error",
                            "wait-reload",
                            Some(serde_json::json!({ "steps": step_results })),
                            Some("main window unavailable while waiting for reload".into()),
                            reloads,
                            ready_ms,
                            Some(total_probe_ms),
                            Some(&win),
                        );
                        return;
                    };
                    let reload_deadline = overall_deadline
                        .min(Instant::now() + Duration::from_secs_f64(cfg.ready_wait_secs));
                    let reload_mode = match cfg.ready_mode {
                        ReadyMode::Settings => ReadyMode::Any,
                        other => other,
                    };
                    match wait_for_ready(
                        &main_win,
                        reload_mode,
                        reload_deadline,
                        pre_reload_origin,
                        true,
                    ) {
                        ReadyOutcome::Ready(_) => {}
                        ReadyOutcome::AuthRequired => {
                            finish(
                                "authentication-required",
                                "wait-reload",
                                Some(serde_json::json!({ "steps": step_results })),
                                Some(format!("step {idx}: login form detected after reload")),
                                reloads,
                                ready_ms,
                                Some(total_probe_ms),
                                Some(&main_win),
                            );
                            return;
                        }
                        ReadyOutcome::Timeout => {
                            finish(
                                "timeout",
                                "wait-reload",
                                Some(serde_json::json!({ "steps": step_results })),
                                Some(format!(
                                    "step {idx}: main window did not reload before timeout"
                                )),
                                reloads,
                                ready_ms,
                                Some(total_probe_ms),
                                Some(&main_win),
                            );
                            return;
                        }
                    }
                }

                last_win = Some(win);
            }

            let final_win = app.get_webview_window(crate::MAIN_WINDOW).or(last_win);
            finish(
                "ok",
                "steps",
                Some(serde_json::json!({ "steps": step_results })),
                None,
                reloads,
                ready_ms,
                Some(total_probe_ms),
                final_win.as_ref(),
            );
            return;
        }

        let Some(probe_path) = cfg.probe_path.as_deref() else {
            finish(
                "error",
                "script",
                None,
                Some("missing probe path".into()),
                reloads,
                ready_ms,
                probe_ms,
                None,
            );
            return;
        };

        let script = match fs::read_to_string(probe_path) {
            Ok(script) => script,
            Err(err) => {
                finish(
                    "error",
                    "script",
                    None,
                    Some(format!("cannot read {}: {err}", probe_path.display())),
                    reloads,
                    ready_ms,
                    probe_ms,
                    None,
                );
                return;
            }
        };

        let ready_deadline = started_at + Duration::from_secs_f64(cfg.ready_wait_secs);
        let window = match cfg.target_window {
            TargetWindow::Settings => match wait_for_settings_window(&app, ready_deadline) {
                Ok(win) => win,
                Err(err) => {
                    ready_ms = Some(started_at.elapsed().as_millis() as u64);
                    finish(
                        "timeout",
                        "ready",
                        None,
                        Some(err),
                        reloads,
                        ready_ms,
                        probe_ms,
                        None,
                    );
                    return;
                }
            },
            TargetWindow::Main => {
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
                match wait_for_ready(&window, cfg.ready_mode, ready_deadline, None, false) {
                    ReadyOutcome::Ready(_) => window,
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
                            Some(format!(
                                "page did not reach {:?} ready state within {} s",
                                cfg.ready_mode, cfg.ready_wait_secs
                            )),
                            reloads,
                            ready_ms,
                            probe_ms,
                            Some(&window),
                        );
                        return;
                    }
                }
            }
        };

        if cfg.delay_secs > 0.0 {
            thread::sleep(Duration::from_secs_f64(cfg.delay_secs));
        }

        if let Some((width, height)) = cfg.window_size {
            let _ = window.set_size(LogicalSize::new(width, height));
            if cfg.no_focus {
                apply_background_window(&window);
            }
            thread::sleep(Duration::from_millis(500));
        }
        // Focused unless PROBE_NO_FOCUS=1 (so background probes never steal focus).
        if !cfg.no_focus {
            let _ = window.set_focus();
            thread::sleep(Duration::from_millis(300));
        }
        ready_ms = Some(started_at.elapsed().as_millis() as u64);

        let overall_deadline = Instant::now() + Duration::from_secs_f64(cfg.wait_secs);
        match execute_script_on_window(
            &window,
            &script,
            cfg.ready_mode,
            &cfg,
            #[cfg(windows)]
            &allowed_dirs,
            overall_deadline,
            &mut reloads,
        ) {
            StepOutcome::Ok {
                value,
                probe_ms: elapsed,
            } => {
                probe_ms = Some(elapsed);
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
            }
            StepOutcome::Err {
                phase,
                status,
                value,
                error,
                probe_ms: elapsed,
            } => {
                probe_ms = Some(elapsed);
                finish(
                    status,
                    phase,
                    value,
                    Some(error),
                    reloads,
                    ready_ms,
                    probe_ms,
                    Some(&window),
                );
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::cdp::{cdp_commands_for_steps, parse_cdp_cpu_profile, parse_cdp_perf_metrics};
    use super::config::{
        build_probe_start_js, env_bool_from, loggable, parse_bool, parse_cpu_profile_request,
        parse_probe_steps, validate_snapshot_path, write_report_atomic, CpuProfileRequest,
        ProbeConfig, ProbeReport, ReadyMode, TargetWindow, DEFAULT_CPU_PROFILE_INTERVAL_US,
    };
    use super::{
        classify_probe_action, is_settings_ready, parse_probe_envelope, ProbeAction, ProbeEnvelope,
        SettingsReadyState,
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

        // Legacy FMESS_* keys are ignored.
        let m = lookup_map(&[("FMESS_NO_INJECT", "1")]);
        assert_eq!(env_bool_from("NO_INJECT", |k| m.get(k).cloned()), None);

        let m = lookup_map(&[("FMESS_NO_INJECT", "1"), ("MESSA_NO_INJECT", "0")]);
        assert_eq!(
            env_bool_from("NO_INJECT", |k| m.get(k).cloned()),
            Some(false)
        );

        let m = lookup_map(&[("FMESS_PROBE", "p.js")]);
        assert!(ProbeConfig::from_lookup(|k| m.get(k).cloned()).is_none());

        // Legacy mode defaults when MESSA_PROBE is set without output.
        let m = lookup_map(&[("MESSA_PROBE", "p.js")]);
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
        assert_eq!(
            classify_probe_action(&json!("again")),
            ProbeAction::Reload { legacy: true }
        );
        assert_eq!(
            classify_probe_action(&json!({ "__messaProbeAction": "reload" })),
            ProbeAction::Reload { legacy: false }
        );
        assert_eq!(
            classify_probe_action(&json!({ "__messaProbeAction": "retry", "delayMs": 250 })),
            ProbeAction::Retry { delay_ms: 250 }
        );
        assert_eq!(
            classify_probe_action(&json!({ "ok": true })),
            ProbeAction::Done
        );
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
            perf_metrics: Some(json!({ "Nodes": 42 })),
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
        assert!(
            validate_snapshot_path(&nested.to_string_lossy(), std::slice::from_ref(&base)).is_ok()
        );
        let trav = format!("{}\\..\\evil.png", base.display());
        assert!(validate_snapshot_path(&trav, std::slice::from_ref(&base)).is_err());
        let outside = PathBuf::from(if cfg!(windows) {
            r"C:\Windows\Temp\x.png"
        } else {
            "/etc/x.png"
        });
        assert!(
            validate_snapshot_path(&outside.to_string_lossy(), std::slice::from_ref(&base))
                .is_err()
        );
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn logged_urls_keep_no_private_parts() {
        assert_eq!(
            log("https://www.facebook.com/messages/t/123/?token=abc&x=1#frag"),
            "https://www.facebook.com/messages/t/123/?token,x"
        );
        assert_eq!(
            log("https://example.com/private/path?q=secret"),
            "https://example.com/…"
        );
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

    #[test]
    fn settings_window_steps_and_perf_metrics_parsing() {
        // Settings window single-script probe defaults to ReadyMode::Settings and delay 0.
        let m = lookup_map(&[
            ("MESSA_PROBE", "p.js"),
            ("MESSA_PROBE_WINDOW", "settings"),
            ("MESSA_PROBE_OUT", "out.json"),
            ("MESSA_PROBE_PERF_METRICS", "1"),
            ("MESSA_SNAPSHOT_REDACT", "1"),
        ]);
        let cfg = ProbeConfig::from_lookup(|k| m.get(k).cloned()).unwrap();
        assert_eq!(cfg.target_window, TargetWindow::Settings);
        assert_eq!(cfg.ready_mode, ReadyMode::Settings);
        assert_eq!(cfg.delay_secs, 0.0);
        assert!(cfg.perf_metrics);
        assert!(cfg.snapshot_redact);

        // Steps-only config activates probe mode without MESSA_PROBE.
        let m_steps = lookup_map(&[("MESSA_PROBE_STEPS", "steps.json")]);
        let cfg_steps = ProbeConfig::from_lookup(|k| m_steps.get(k).cloned()).unwrap();
        assert!(cfg_steps.probe_path.is_none());
        assert_eq!(cfg_steps.steps_path, Some(PathBuf::from("steps.json")));

        // Steps JSON parsing.
        let steps = parse_probe_steps(
            r#"[
                { "window": "settings", "script": "C:/a.js", "waitReload": true },
                { "script": "C:/b.js", "ready": "any" }
            ]"#,
        )
        .unwrap();
        assert_eq!(steps.len(), 2);
        assert_eq!(steps[0].window, TargetWindow::Settings);
        assert!(steps[0].wait_reload);
        assert_eq!(steps[1].window, TargetWindow::Main);
        assert_eq!(steps[1].ready, Some(ReadyMode::Any));
        assert!(!steps[1].wait_reload);
        assert!(parse_probe_steps("[]").is_err());
        assert!(parse_probe_steps("{}").is_err());

        // Settings readiness predicate.
        assert!(is_settings_ready(&SettingsReadyState {
            ready_state: "complete".into(),
            version: "Messa 0.1.39.".into(),
            error: "".into(),
            has_controls: true,
        }));
        assert!(!is_settings_ready(&SettingsReadyState {
            ready_state: "complete".into(),
            version: "".into(),
            error: "".into(),
            has_controls: true,
        }));
        assert!(!is_settings_ready(&SettingsReadyState {
            ready_state: "complete".into(),
            version: "Messa 0.1.39.".into(),
            error: "boom".into(),
            has_controls: false,
        }));
        assert!(is_settings_ready(&SettingsReadyState {
            ready_state: "complete".into(),
            version: "Messa 0.1.39.".into(),
            error: "minor warning".into(),
            has_controls: true,
        }));

        // CDP Performance.getMetrics transform.
        let metrics = parse_cdp_perf_metrics(
            r#"{"metrics":[{"name":"Nodes","value":123},{"name":"JSHeapUsedSize","value":4567.5}]}"#,
        )
        .unwrap();
        assert_eq!(metrics["Nodes"], json!(123));
        assert_eq!(metrics["JSHeapUsedSize"], json!(4567.5));
        assert!(parse_cdp_perf_metrics(r#"{"other":[]}"#).is_err());
    }

    #[test]
    fn cpu_profile_request_and_response_helpers() {
        assert_eq!(parse_cpu_profile_request(&json!(null)).unwrap(), None);
        assert_eq!(
            parse_cpu_profile_request(&json!({ "action": "start" })).unwrap(),
            Some(CpuProfileRequest::Start {
                interval_us: DEFAULT_CPU_PROFILE_INTERVAL_US,
            })
        );
        assert_eq!(
            parse_cpu_profile_request(&json!({ "action": "start", "intervalUs": 500 })).unwrap(),
            Some(CpuProfileRequest::Start { interval_us: 500 })
        );
        assert_eq!(
            parse_cpu_profile_request(&json!({ "action": "start", "intervalUs": 1 })).unwrap(),
            Some(CpuProfileRequest::Start { interval_us: 100 })
        );
        assert_eq!(
            parse_cpu_profile_request(&json!({ "action": "start", "intervalUs": 999_999 }))
                .unwrap(),
            Some(CpuProfileRequest::Start {
                interval_us: 100_000,
            })
        );
        assert_eq!(
            parse_cpu_profile_request(&json!({ "action": "stop" })).unwrap(),
            Some(CpuProfileRequest::Stop)
        );
        assert!(parse_cpu_profile_request(&json!("start")).is_err());
        assert!(parse_cpu_profile_request(&json!({ "action": "pause" })).is_err());
        assert!(
            parse_cpu_profile_request(&json!({ "action": "start", "intervalUs": -5 })).is_err()
        );

        let profile = parse_cdp_cpu_profile(
            r#"{
              "profile": {
                "nodes": [
                  { "id": 1, "callFrame": { "functionName": "(root)", "url": "", "lineNumber": -1 }, "positionTicks": [{ "line": 1, "ticks": 3 }] },
                  { "id": 2, "callFrame": { "functionName": "sync", "url": "messa-inject.js", "lineNumber": 42 } },
                  { "id": 3, "callFrame": { "functionName": "render", "url": "https://static.xx.fbcdn.net/rsrc.php/v4/yA/r/AbCd123.js?token=secret", "lineNumber": 10 } },
                  { "id": 4, "callFrame": { "functionName": "inline", "url": "https://www.facebook.com/messages/t/987654321012345/?foo=bar#frag", "lineNumber": 0 } },
                  { "id": 5, "callFrame": { "functionName": "ext", "url": "chrome-extension://abcdef/script.js", "lineNumber": 1 } }
                ],
                "samples": [2, 3],
                "timeDeltas": [500, 500],
                "startTime": 1000,
                "endTime": 2000
              }
            }"#,
        )
        .unwrap();
        assert_eq!(profile["nodes"][0]["callFrame"]["url"], "");
        assert!(profile["nodes"][0].get("positionTicks").is_none());
        assert_eq!(profile["nodes"][1]["callFrame"]["url"], "messa-inject.js");
        assert_eq!(
            profile["nodes"][2]["callFrame"]["url"],
            "https://static.xx.fbcdn.net/AbCd123.js"
        );
        assert_eq!(
            profile["nodes"][3]["callFrame"]["url"],
            "https://www.facebook.com/"
        );
        assert_eq!(
            profile["nodes"][4]["callFrame"]["url"],
            "chrome-extension:…"
        );
        assert_eq!(profile["samples"], json!([2, 3]));
        assert!(parse_cdp_cpu_profile(r#"{"profile":{"samples":[]}}"#).is_err());
        assert!(parse_cdp_cpu_profile(r#"{"other":1}"#).is_err());
    }

    #[test]
    fn probe_prelude_wrapper_contains_helpers_and_checks_syntax() {
        let js = build_probe_start_js("return window.__messaTest.fnv1a('hello');");
        for needle in [
            "window.__messaTest",
            "sleep:",
            "waitFor:",
            "input:",
            "click:",
            "rightClick:",
            "drag:",
            "wheel:",
            "type:",
            "key:",
            "perfMetrics:",
            "cpuProfileStart:",
            "cpuProfileStop:",
            "snapshot:",
            "fnv1a:",
            "isReadRow:",
        ] {
            assert!(js.contains(needle), "missing {needle} in probe prelude");
        }
        let tmp =
            std::env::temp_dir().join(format!("messa-prelude-check-{}.js", std::process::id()));
        fs::write(&tmp, &js).unwrap();
        let status = std::process::Command::new("node")
            .arg("--check")
            .arg(&tmp)
            .status();
        let _ = fs::remove_file(&tmp);
        if let Ok(st) = status {
            assert!(
                st.success(),
                "node --check failed on build_probe_start_js output"
            );
        }
    }

    #[test]
    fn probe_profile_validation_isolates_from_production() {
        use super::config::parse_probe_profile_from_lookup;

        let local_root = std::env::temp_dir().join("messa-local-appdata-test");
        let prod_dir = local_root.join("io.github.miles2542.messa");
        let probe_dir = local_root.join("io.github.miles2542.messa-probe");

        let lookup_with = |val: Option<&str>| {
            let local = local_root.as_os_str().to_os_string();
            let owned = val.map(OsString::from);
            move |key: &str| match key {
                "LOCALAPPDATA" => Some(local.clone()),
                "MESSA_PROBE_PROFILE" => owned.clone(),
                _ => None,
            }
        };

        assert_eq!(
            parse_probe_profile_from_lookup(lookup_with(None)).unwrap(),
            None
        );
        assert!(parse_probe_profile_from_lookup(lookup_with(Some(""))).is_err());
        assert!(parse_probe_profile_from_lookup(lookup_with(Some("relative/path"))).is_err());
        assert!(
            parse_probe_profile_from_lookup(lookup_with(Some(&prod_dir.to_string_lossy())))
                .is_err()
        );
        let ok = parse_probe_profile_from_lookup(lookup_with(Some(&probe_dir.to_string_lossy())))
            .unwrap();
        assert_eq!(ok, Some(probe_dir));
    }
}
