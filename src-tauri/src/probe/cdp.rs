// Windows WebView2 CDP helpers: single-instance mutex preflight, input
// dispatch, Page.captureScreenshot, Performance.getMetrics, and Profiler.
// Pure JSON/command-building helpers are also compiled under `cfg(test)` so
// unit tests run on non-Windows targets.

#[cfg(windows)]
use std::{
    fs,
    path::{Path, PathBuf},
    sync::mpsc,
    time::{Duration, Instant},
};

#[cfg(windows)]
use tauri::Runtime;

#[cfg(windows)]
use super::{
    config::{
        env_string, validate_snapshot_path, write_report_atomic, ProbeReport, EXIT_COLLISION,
    },
    decode_eval_json,
};

#[cfg(windows)]
const SINGLE_INSTANCE_MUTEX: &str = "io.github.miles2542.messa-sim";

/// Returns a physical off-screen coordinate well to the right of the virtual
/// desktop (avoiding `-32000`, which Windows uses for minimized windows).
#[cfg(windows)]
pub fn offscreen_window_origin() -> (f64, f64) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetSystemMetrics, SM_CXVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
    };
    // SAFETY: GetSystemMetrics has no preconditions.
    let (vx, vw, vy) = unsafe {
        (
            GetSystemMetrics(SM_XVIRTUALSCREEN),
            GetSystemMetrics(SM_CXVIRTUALSCREEN),
            GetSystemMetrics(SM_YVIRTUALSCREEN),
        )
    };
    let x = if vw > 0 { vx + vw + 1600 } else { 16000 };
    (f64::from(x), f64::from(vy))
}

/// Moves a background probe window off-screen, marks it non-activating and
/// click-through (`WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TRANSPARENT`),
/// and reveals it with `SWP_SHOWWINDOW | SWP_NOACTIVATE` so WebView2 keeps
/// rendering full-size frames without flashing or stealing focus/clicks.
#[cfg(windows)]
pub fn apply_background_window<R: Runtime>(window: &tauri::WebviewWindow<R>) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE, SWP_FRAMECHANGED,
        SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW, WS_EX_NOACTIVATE,
        WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT,
    };

    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let raw_hwnd = hwnd.0;
    let (ox, oy) = offscreen_window_origin();
    // SAFETY: `raw_hwnd` is a live top-level Win32 HWND owned by this process.
    unsafe {
        let ex = GetWindowLongPtrW(raw_hwnd, GWL_EXSTYLE);
        let extra = (WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TRANSPARENT) as isize;
        SetWindowLongPtrW(raw_hwnd, GWL_EXSTYLE, ex | extra);
        SetWindowPos(
            raw_hwnd,
            std::ptr::null_mut(),
            ox as i32,
            oy as i32,
            0,
            0,
            SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_FRAMECHANGED,
        );
    }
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

    let name: Vec<u16> = format!("{SINGLE_INSTANCE_MUTEX}\0")
        .encode_utf16()
        .collect();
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
            error: Some(format!(
                "single-instance mutex {SINGLE_INSTANCE_MUTEX} is already held"
            )),
            reloads: 0,
            elapsed_ms: 0,
            ready_ms: None,
            probe_ms: None,
            snapshot_ms: None,
            page_errors: Vec::new(),
            snapshot_path: None,
            snapshot_saved: false,
            perf_metrics: None,
        };
        if let Some(out) = out_path.as_deref() {
            let _ = write_report_atomic(out, &report);
        }
        eprintln!("[probe] single-instance collision: {SINGLE_INSTANCE_MUTEX}");
        std::process::exit(EXIT_COLLISION);
    }
}

#[cfg(any(windows, test))]
pub(super) fn parse_cdp_perf_metrics(raw: &str) -> Result<serde_json::Value, String> {
    let parsed: serde_json::Value =
        serde_json::from_str(raw).map_err(|err| format!("invalid perf metrics JSON: {err}"))?;
    let Some(metrics) = parsed.get("metrics").and_then(|v| v.as_array()) else {
        return Err("CDP Performance.getMetrics response missing 'metrics' array".into());
    };
    let mut map = serde_json::Map::new();
    for entry in metrics {
        if let (Some(name), Some(value)) = (
            entry.get("name").and_then(|v| v.as_str()),
            entry.get("value"),
        ) {
            map.insert(name.to_owned(), value.clone());
        }
    }
    Ok(serde_json::Value::Object(map))
}

#[cfg(windows)]
pub(super) fn fetch_perf_metrics<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
    timeout: Duration,
) -> Result<serde_json::Value, String> {
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows_core::HSTRING;

    let (tx, rx) = mpsc::channel();
    let res = window.with_webview(move |webview| {
        // SAFETY: Tauri gives the live WebView2 controller on the UI thread.
        let Ok(core) = (unsafe { webview.controller().CoreWebView2() }) else {
            let _ = tx.send(Err("no CoreWebView2".into()));
            return;
        };
        let core_metrics = core.clone();
        let tx_metrics = tx.clone();
        let enable_handler =
            CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |err, _| {
                if let Err(err) = err {
                    let _ = tx_metrics.send(Err(format!("Performance.enable failed: {err}")));
                    return Ok(());
                }
                let tx_done = tx_metrics.clone();
                let metrics_handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                    move |err, result| {
                        if let Err(err) = err {
                            let _ =
                                tx_done.send(Err(format!("Performance.getMetrics failed: {err}")));
                            return Ok(());
                        }
                        let _ = tx_done.send(parse_cdp_perf_metrics(&result));
                        Ok(())
                    },
                ));
                let method = HSTRING::from("Performance.getMetrics");
                let params = HSTRING::from("{}");
                // SAFETY: COM call on the UI thread with valid HSTRINGs and handler.
                if let Err(err) = unsafe {
                    core_metrics.CallDevToolsProtocolMethod(&method, &params, &metrics_handler)
                } {
                    let _ = tx_metrics.send(Err(format!(
                        "Performance.getMetrics dispatch failed: {err}"
                    )));
                }
                Ok(())
            }));
        let method = HSTRING::from("Performance.enable");
        let params = HSTRING::from("{}");
        // SAFETY: COM call on the UI thread with valid HSTRINGs and handler.
        if let Err(err) =
            unsafe { core.CallDevToolsProtocolMethod(&method, &params, &enable_handler) }
        {
            let _ = tx.send(Err(format!("Performance.enable dispatch failed: {err}")));
        }
    });
    if let Err(err) = res {
        return Err(format!("with_webview failed: {err}"));
    }
    rx.recv_timeout(timeout)
        .map_err(|_| "Performance.getMetrics timed out".to_owned())?
}

/// Scrubs a V8 `CallFrame.url` so thread IDs, paths, query strings, and
/// fragments cannot leak through CPU profile JSON. Keeps `messa-inject.js` and
/// script basenames intact for attribution.
#[cfg(any(windows, test))]
pub(super) fn scrub_profile_url(raw: &str) -> String {
    if raw.is_empty() || !raw.contains("://") {
        return raw.to_owned();
    }
    let Ok(url) = tauri::Url::parse(raw) else {
        return raw
            .split_once("://")
            .map_or_else(|| "…".to_owned(), |(scheme, _)| format!("{scheme}:…"));
    };
    let scheme = url.scheme();
    if !matches!(scheme, "http" | "https") {
        return format!("{scheme}:…");
    }
    let Some(host) = url.host_str() else {
        return format!("{scheme}:…");
    };
    let port = url.port().map_or_else(String::new, |p| format!(":{p}"));
    let origin = format!("{scheme}://{host}{port}");
    if let Some(last) = url.path_segments().and_then(|mut s| s.next_back()) {
        let lower = last.to_ascii_lowercase();
        let is_asset = [".js", ".mjs", ".cjs", ".wasm", ".ts"]
            .iter()
            .any(|ext| lower.ends_with(ext));
        if is_asset && !last.is_empty() {
            return format!("{origin}/{last}");
        }
    }
    format!("{origin}/")
}

#[cfg(any(windows, test))]
pub(super) fn parse_cdp_cpu_profile(raw: &str) -> Result<serde_json::Value, String> {
    let mut parsed: serde_json::Value =
        serde_json::from_str(raw).map_err(|err| format!("invalid CPU profile JSON: {err}"))?;
    let Some(profile) = parsed.as_object_mut().and_then(|obj| obj.remove("profile")) else {
        return Err("CDP Profiler.stop response missing 'profile' object".into());
    };
    let mut profile = profile;
    let Some(nodes) = profile.get_mut("nodes").and_then(|v| v.as_array_mut()) else {
        return Err("CDP Profiler.stop profile missing 'nodes' array".into());
    };
    let mut stripped_ticks = 0usize;
    for node in nodes.iter_mut() {
        if let Some(obj) = node.as_object_mut() {
            if let Some(ticks) = obj.remove("positionTicks") {
                stripped_ticks += ticks.as_array().map_or(0, Vec::len);
            }
            if let Some(cf) = obj.get_mut("callFrame").and_then(|v| v.as_object_mut()) {
                if let Some(url_str) = cf.get("url").and_then(|u| u.as_str()) {
                    let scrubbed = scrub_profile_url(url_str);
                    cf.insert("url".into(), serde_json::Value::String(scrubbed));
                }
            }
        }
    }
    let node_count = nodes.len();
    let sample_count = profile
        .get("samples")
        .and_then(|v| v.as_array())
        .map_or(0, Vec::len);
    if raw.len() > 2_000_000 {
        eprintln!(
            "[probe] cpuProfile parsed: raw={}B nodes={node_count} samples={sample_count} strippedPositionTicks={stripped_ticks}",
            raw.len()
        );
    }
    Ok(profile)
}

#[cfg(windows)]
pub(super) fn cpu_profile_start<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
    interval_us: u32,
    timeout: Duration,
) -> Result<serde_json::Value, String> {
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows_core::HSTRING;

    let (tx, rx) = mpsc::channel();
    let res = window.with_webview(move |webview| {
        // SAFETY: Tauri gives the live WebView2 controller on the UI thread.
        let Ok(core) = (unsafe { webview.controller().CoreWebView2() }) else {
            let _ = tx.send(Err("no CoreWebView2".into()));
            return;
        };
        let core_interval = core.clone();
        let tx_interval = tx.clone();
        let enable_handler =
            CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |err, _| {
                if let Err(err) = err {
                    let _ = tx_interval.send(Err(format!("Profiler.enable failed: {err}")));
                    return Ok(());
                }
                let core_start = core_interval.clone();
                let tx_start = tx_interval.clone();
                let interval_handler =
                    CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |err, _| {
                        if let Err(err) = err {
                            let _ = tx_start
                                .send(Err(format!("Profiler.setSamplingInterval failed: {err}")));
                            return Ok(());
                        }
                        let tx_done = tx_start.clone();
                        let start_handler = CallDevToolsProtocolMethodCompletedHandler::create(
                            Box::new(move |err, _| {
                                if let Err(err) = err {
                                    let _ =
                                        tx_done.send(Err(format!("Profiler.start failed: {err}")));
                                    return Ok(());
                                }
                                let _ = tx_done.send(Ok(serde_json::json!({
                                    "started": true,
                                    "intervalUs": interval_us,
                                })));
                                Ok(())
                            }),
                        );
                        let method = HSTRING::from("Profiler.start");
                        let params = HSTRING::from("{}");
                        // SAFETY: COM call on the UI thread with valid HSTRINGs and handler.
                        if let Err(err) = unsafe {
                            core_start.CallDevToolsProtocolMethod(&method, &params, &start_handler)
                        } {
                            let _ = tx_start
                                .send(Err(format!("Profiler.start dispatch failed: {err}")));
                        }
                        Ok(())
                    }));
                let method = HSTRING::from("Profiler.setSamplingInterval");
                let params = HSTRING::from(format!(r#"{{"interval":{interval_us}}}"#));
                // SAFETY: COM call on the UI thread with valid HSTRINGs and handler.
                if let Err(err) = unsafe {
                    core_interval.CallDevToolsProtocolMethod(&method, &params, &interval_handler)
                } {
                    let _ = tx_interval.send(Err(format!(
                        "Profiler.setSamplingInterval dispatch failed: {err}"
                    )));
                }
                Ok(())
            }));
        let method = HSTRING::from("Profiler.enable");
        let params = HSTRING::from("{}");
        // SAFETY: COM call on the UI thread with valid HSTRINGs and handler.
        if let Err(err) =
            unsafe { core.CallDevToolsProtocolMethod(&method, &params, &enable_handler) }
        {
            let _ = tx.send(Err(format!("Profiler.enable dispatch failed: {err}")));
        }
    });
    if let Err(err) = res {
        return Err(format!("with_webview failed: {err}"));
    }
    rx.recv_timeout(timeout)
        .map_err(|_| "Profiler.start timed out".to_owned())?
}

#[cfg(windows)]
pub(super) fn cpu_profile_stop<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
    timeout: Duration,
) -> Result<serde_json::Value, String> {
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows_core::HSTRING;

    let (tx, rx) = mpsc::channel();
    let res = window.with_webview(move |webview| {
        // SAFETY: Tauri gives the live WebView2 controller on the UI thread.
        let Ok(core) = (unsafe { webview.controller().CoreWebView2() }) else {
            let _ = tx.send(Err("no CoreWebView2".into()));
            return;
        };
        let core_disable = core.clone();
        let tx_done = tx.clone();
        let stop_handler =
            CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |err, result| {
                let parsed = match err {
                    Err(err) => Err(format!("Profiler.stop failed: {err}")),
                    Ok(()) => parse_cdp_cpu_profile(&result),
                };
                let pending = std::sync::Arc::new(std::sync::Mutex::new(Some(parsed)));
                let pending_cb = std::sync::Arc::clone(&pending);
                let tx_finish = tx_done.clone();
                let disable_handler =
                    CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |err, _| {
                        if let Err(err) = err {
                            eprintln!("[probe] Profiler.disable failed: {err}");
                        }
                        if let Some(res) =
                            pending_cb.lock().unwrap_or_else(|e| e.into_inner()).take()
                        {
                            let _ = tx_finish.send(res);
                        }
                        Ok(())
                    }));
                let disable_method = HSTRING::from("Profiler.disable");
                let disable_params = HSTRING::from("{}");
                // SAFETY: COM call on the UI thread with valid HSTRINGs and handler.
                if let Err(err) = unsafe {
                    core_disable.CallDevToolsProtocolMethod(
                        &disable_method,
                        &disable_params,
                        &disable_handler,
                    )
                } {
                    eprintln!("[probe] Profiler.disable dispatch failed: {err}");
                    if let Some(res) = pending.lock().unwrap_or_else(|e| e.into_inner()).take() {
                        let _ = tx_done.send(res);
                    }
                }
                Ok(())
            }));
        let method = HSTRING::from("Profiler.stop");
        let params = HSTRING::from("{}");
        // SAFETY: COM call on the UI thread with valid HSTRINGs and handler.
        if let Err(err) =
            unsafe { core.CallDevToolsProtocolMethod(&method, &params, &stop_handler) }
        {
            let _ = tx.send(Err(format!("Profiler.stop dispatch failed: {err}")));
        }
    });
    if let Err(err) = res {
        return Err(format!("with_webview failed: {err}"));
    }
    rx.recv_timeout(timeout)
        .map_err(|_| "Profiler.stop timed out".to_owned())?
}

/// A probe can click, drag, scroll and type as a person does (Windows).
#[cfg(windows)]
pub(super) fn serve_input_request<R: Runtime>(window: &tauri::WebviewWindow<R>, deadline: Instant) {
    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return;
    }
    let (tx, rx) = mpsc::channel();
    let _ = window.eval_with_callback(
        "JSON.stringify(window.__fmessInputRequest ?? null)",
        move |result| {
            let _ = tx.send(result);
        },
    );
    let Ok(result) = rx.recv_timeout(remaining.min(Duration::from_secs(5))) else {
        return;
    };
    let Some(steps) = decode_eval_json::<Option<Vec<serde_json::Value>>>(&result).flatten() else {
        return;
    };
    let _ = window.eval("window.__fmessInputRequest = null;");
    dispatch_input(window, steps);
}

#[cfg(windows)]
pub(super) fn serve_snapshot_request<R: Runtime>(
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

#[cfg(windows)]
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
    let handler =
        CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |err, _result| {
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
    list.iter()
        .filter_map(|v| v.as_str())
        .fold(0, |mask, name| {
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
        "Control" | "ControlLeft" => ("Control".into(), "ControlLeft".into(), 17, None),
        "ControlRight" => ("Control".into(), "ControlRight".into(), 17, None),
        "Shift" | "ShiftLeft" => ("Shift".into(), "ShiftLeft".into(), 16, None),
        "ShiftRight" => ("Shift".into(), "ShiftRight".into(), 16, None),
        "BracketLeft" | "[" => ("[".into(), "BracketLeft".into(), 219, Some("[".into())),
        "BracketRight" | "]" => ("]".into(), "BracketRight".into(), 221, Some("]".into())),
        "Slash" | "/" => ("/".into(), "Slash".into(), 191, Some("/".into())),
        "?" => ("?".into(), "Slash".into(), 191, Some("?".into())),
        "Comma" | "," => (",".into(), "Comma".into(), 188, Some(",".into())),
        "Period" | "." => (".".into(), "Period".into(), 190, Some(".".into())),
        ">" => (">".into(), "Period".into(), 190, Some(">".into())),
        "Backquote" | "`" => ("`".into(), "Backquote".into(), 192, Some("`".into())),
        "~" => ("~".into(), "Backquote".into(), 192, Some("~".into())),
        "Equal" | "=" => ("=".into(), "Equal".into(), 187, Some("=".into())),
        "Minus" | "-" => ("-".into(), "Minus".into(), 189, Some("-".into())),
        "_" => ("_".into(), "Minus".into(), 189, Some("_".into())),
        "*" => ("*".into(), "Digit8".into(), 56, Some("*".into())),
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
                    return (
                        name.into(),
                        format!("Key{upper}"),
                        upper as i32,
                        Some(name.into()),
                    );
                }
                if c.is_ascii_digit() {
                    return (
                        name.into(),
                        format!("Digit{c}"),
                        c as i32,
                        Some(name.into()),
                    );
                }
                return (name.into(), String::new(), 0, Some(name.into()));
            }
            (name.into(), name.into(), 0, None)
        }
    }
}

#[cfg(any(windows, test))]
pub(super) fn cdp_commands_for_steps(
    steps: &[serde_json::Value],
) -> std::collections::VecDeque<(&'static str, String)> {
    use serde_json::json;

    let mut out = std::collections::VecDeque::new();
    let numbers = |value: &serde_json::Value| -> Vec<f64> {
        value
            .as_array()
            .map(|list| list.iter().filter_map(|n| n.as_f64()).collect())
            .unwrap_or_default()
    };
    let push_mouse = |out: &mut std::collections::VecDeque<(&'static str, String)>,
                      payload: serde_json::Value| {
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
            push_mouse(
                &mut out,
                json!({ "type": "mouseMoved", "x": x, "y": y, "modifiers": modifiers }),
            );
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
            push_mouse(
                &mut out,
                json!({ "type": "mouseMoved", "x": x, "y": y, "modifiers": modifiers }),
            );
            push_mouse(
                &mut out,
                json!({ "type": "mousePressed", "x": x, "y": y, "button": "right", "buttons": 2, "clickCount": 1, "modifiers": modifiers }),
            );
            push_mouse(
                &mut out,
                json!({ "type": "mouseReleased", "x": x, "y": y, "button": "right", "buttons": 0, "clickCount": 1, "modifiers": modifiers }),
            );
        } else if let [x1, y1, x2, y2] = numbers(&step["drag"])[..] {
            push_mouse(
                &mut out,
                json!({ "type": "mouseMoved", "x": x1, "y": y1, "modifiers": modifiers }),
            );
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
            push_mouse(
                &mut out,
                json!({ "type": "mouseMoved", "x": x, "y": y, "modifiers": modifiers }),
            );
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
                    out.push_back((
                        "Input.insertText",
                        json!({ "text": c.to_string() }).to_string(),
                    ));
                }
            }
        } else if let Some(name) = step["keyDown"].as_str() {
            let (key, code, vk, text) = cdp_key_spec(name);
            let mut down = json!({
                "type": if text.is_some() && (modifiers & 7) == 0 { "keyDown" } else { "rawKeyDown" },
                "key": key,
                "code": code,
                "windowsVirtualKeyCode": vk,
                "nativeVirtualKeyCode": vk,
                "modifiers": modifiers,
            });
            if let Some(t) = text.as_deref().filter(|_| (modifiers & 7) == 0) {
                down["text"] = json!(t);
                down["unmodifiedText"] = json!(t);
            }
            out.push_back(("Input.dispatchKeyEvent", down.to_string()));
        } else if let Some(name) = step["keyUp"].as_str() {
            let (key, code, vk, _text) = cdp_key_spec(name);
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
pub(super) fn snapshot<R: Runtime>(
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
        let handler =
            CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |err, result| {
                if let Err(err) = err {
                    finish_snapshot(
                        &done_page,
                        cb_path.clone(),
                        Err(format!("CDP error: {err}")),
                        cb_tx.clone(),
                    );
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
                            fs::create_dir_all(parent)
                                .map_err(|e| format!("create_dir_all failed: {e}"))?;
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
            finish_snapshot(
                &page,
                path,
                Err(format!("CDP dispatch failed: {err}")),
                done_tx,
            );
        }
    });
    if let Err(err) = res {
        // with_webview itself failed (e.g. window closed).
        let _ = err;
    }
}
