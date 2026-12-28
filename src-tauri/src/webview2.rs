//! Windows shows the chats with Microsoft's WebView2. Windows 10 and 11 come
//! with it, but some trimmed-down builds remove it, and Messa's installer only
//! adds it back while it runs. Without it no window can open, so Messa offers
//! Microsoft's installer instead of Tauri's error, whose link can't be clicked.

use windows_sys::Win32::UI::{
    Shell::ShellExecuteW,
    WindowsAndMessaging::{MessageBoxW, IDYES, MB_ICONWARNING, MB_YESNO, SW_SHOWNORMAL},
};

use crate::i18n::{self, pick};

/// Microsoft's WebView2 installer (the Evergreen bootstrapper, a small .exe).
const INSTALLER: &str = "https://go.microsoft.com/fwlink/p/?LinkId=2124703";

/// Whether WebView2 is there; when it isn't, the user was offered its installer.
pub fn check() -> bool {
    if tauri::webview_version().is_ok() {
        return true;
    }
    let wide = |text: &str| text.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
    // Settings can't be read yet, so this follows the system's language.
    let lang = i18n::system();
    let text = wide(pick(
        lang,
        "Messa shows Messenger with Microsoft WebView2. Windows 10 and 11 come with it, \
         but it is missing on this PC.\n\nDownload Microsoft's installer now? Run it, then open Messa again.",
        "Messa dùng Microsoft WebView2 để hiện Messenger. Windows 10 và 11 có sẵn WebView2, \
         nhưng máy này lại không có.\n\nTải bộ cài của Microsoft về ngay? Chạy bộ cài xong thì mở lại Messa.",
    ));
    let title = wide(pick(lang, "Messa needs WebView2", "Messa cần WebView2"));
    unsafe {
        let answer = MessageBoxW(
            std::ptr::null_mut(),
            text.as_ptr(),
            title.as_ptr(),
            MB_YESNO | MB_ICONWARNING,
        );
        if answer == IDYES {
            ShellExecuteW(
                std::ptr::null_mut(),
                wide("open").as_ptr(),
                wide(INSTALLER).as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            );
        }
    }
    false
}

#[derive(Debug, PartialEq, Eq)]
enum SuspendAction {
    Done,
    Retry,
    ReportFailure,
}

fn suspend_action(
    closed: u64,
    current: u64,
    can_retry: bool,
    result: &windows_core::Result<bool>,
) -> SuspendAction {
    use windows_core::HRESULT;
    use windows_sys::Win32::Foundation::{E_NOINTERFACE, E_NOTIMPL};

    if closed != current || matches!(result, Ok(true)) {
        return SuspendAction::Done;
    }
    if let Err(error) = result {
        let code = error.code();
        if code == HRESULT(E_NOINTERFACE) || code == HRESULT(E_NOTIMPL) {
            return SuspendAction::Done;
        }
    }
    if can_retry {
        SuspendAction::Retry
    } else {
        SuspendAction::ReportFailure
    }
}

/// Suspends the hidden Settings WebView2 until reopened, freeing its renderer
/// work without destroying and recreating the WebView2 instance.
pub(crate) fn suspend_closed_settings<R: tauri::Runtime>(
    window: &tauri::WebviewWindow<R>,
    closed: u64,
) {
    try_suspend_settings(window, closed, true);
}

fn try_suspend_settings<R: tauri::Runtime>(
    window: &tauri::WebviewWindow<R>,
    closed: u64,
    can_retry: bool,
) {
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::ICoreWebView2_3, TrySuspendCompletedHandler,
    };
    use windows_core::Interface;

    let target = window.clone();
    let result = window.with_webview(move |webview| {
        if closed != crate::webview::settings_generation() || target.is_visible().unwrap_or(true) {
            return;
        }
        let controller = webview.controller();
        // SAFETY: wry invokes this closure on the controller's UI thread.
        unsafe {
            if let Err(error) = controller.SetIsVisible(false) {
                eprintln!("could not hide closed Settings webview: {error}");
                return;
            }
            let _ = set_controller_memory_target(&controller, true);
            let finish = {
                let target = target.clone();
                move |result: windows_core::Result<bool>| match suspend_action(
                    closed,
                    crate::webview::settings_generation(),
                    can_retry,
                    &result,
                ) {
                    SuspendAction::Done => {}
                    SuspendAction::Retry => {
                        let retry_target = target.clone();
                        tauri::async_runtime::spawn(async move {
                            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
                            try_suspend_settings(&retry_target, closed, false);
                        });
                    }
                    SuspendAction::ReportFailure => {
                        eprintln!("WebView2 did not suspend Settings: {result:?}");
                    }
                }
            };
            let completed = finish.clone();
            let handler = TrySuspendCompletedHandler::create(Box::new(move |result, suspended| {
                completed(result.map(|()| suspended));
                Ok(())
            }));
            let suspended = controller
                .CoreWebView2()
                .and_then(|core| core.cast::<ICoreWebView2_3>())
                .and_then(|core| core.TrySuspend(&handler));
            if let Err(error) = suspended {
                finish(Err(error));
            }
        }
    });
    if let Err(error) = result {
        eprintln!("could not reach WebView2 to suspend Settings: {error}");
    }
}

/// Resumes a suspended Settings WebView2, restores normal memory usage, and
/// reveals the window inside one UI-thread turn so close events cannot
/// interleave between controller visibility and native window visibility.
pub(crate) fn show_settings<R: tauri::Runtime>(
    window: &tauri::WebviewWindow<R>,
    opened: u64,
    background_probe: bool,
    section: Option<&str>,
) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_3;
    use windows_core::Interface;

    let target = window.clone();
    let reopen_script = crate::webview::settings_reopen_script(section);
    let result = window.with_webview(move |webview| {
        if opened != crate::webview::settings_generation() {
            return;
        }
        let controller = webview.controller();
        // SAFETY: wry invokes this closure on the controller's UI thread.
        unsafe {
            if let Ok(core) = controller
                .CoreWebView2()
                .and_then(|core| core.cast::<ICoreWebView2_3>())
            {
                let _ = core.Resume();
            }
            let _ = set_controller_memory_target(&controller, false);
            if let Err(error) = controller.SetIsVisible(true) {
                eprintln!("could not show Settings webview again: {error}");
                return;
            }
        }
        #[cfg(debug_assertions)]
        if background_probe {
            crate::probe::apply_background_window(&target);
        } else {
            let _ = target.show();
            let _ = target.set_focus();
        }
        #[cfg(not(debug_assertions))]
        {
            let _ = background_probe;
            let _ = target.show();
            let _ = target.set_focus();
        }
        let _ = target.eval(&reopen_script);
    });
    if let Err(error) = result {
        eprintln!("could not reach WebView2 to resume Settings: {error}");
    }
}

/// Needs WebView2 1.0.2210 or newer; older runtimes keep the normal target.
///
/// # Safety
/// Call on the UI thread that owns `controller`.
unsafe fn set_controller_memory_target(
    controller: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller,
    low: bool,
) -> windows_core::Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    };
    use windows_core::Interface;

    let level = if low {
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
    } else {
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
    };
    // SAFETY: the caller is on the controller's UI thread.
    unsafe {
        controller
            .CoreWebView2()?
            .cast::<ICoreWebView2_19>()?
            .SetMemoryUsageTargetLevel(level)
    }
}

/// Denies camera and microphone permission requests from non-Facebook/Messenger
/// origins while leaving valid Messenger origins on WebView2's default prompt.
pub(crate) fn install_media_permission_guard_core(
    core: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2,
) {
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_PERMISSION_KIND, COREWEBVIEW2_PERMISSION_KIND_CAMERA,
            COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, COREWEBVIEW2_PERMISSION_STATE_DENY,
        },
        PermissionRequestedEventHandler,
    };
    use windows_core::PWSTR;

    let handler = PermissionRequestedEventHandler::create(Box::new(move |_sender, args| {
        let Some(args) = args else {
            return Ok(());
        };
        let mut kind = COREWEBVIEW2_PERMISSION_KIND(0);
        if unsafe { args.PermissionKind(&mut kind) }.is_err() {
            return Ok(());
        }
        if !matches!(
            kind,
            COREWEBVIEW2_PERMISSION_KIND_CAMERA | COREWEBVIEW2_PERMISSION_KIND_MICROPHONE
        ) {
            return Ok(());
        }
        let mut uri = PWSTR::null();
        let allowed = unsafe { args.Uri(&mut uri) }.is_ok()
            && !uri.is_null()
            && crate::webview::is_allowed_media_origin(&webview2_com::take_pwstr(uri));
        if !allowed {
            let _ = unsafe { args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY) };
        }
        Ok(())
    }));
    let mut token = 0i64;
    let _ = unsafe { core.add_PermissionRequested(&handler, &mut token) };
}

pub(crate) fn install_media_permission_guard<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    let _ = window.with_webview(|webview| unsafe {
        if let Ok(core) = webview.controller().CoreWebView2() {
            install_media_permission_guard_core(&core);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_suspend_retries_only_transient_failures_of_the_current_close_once() {
        use windows_core::{Error, HRESULT};
        use windows_sys::Win32::Foundation::{E_FAIL, E_NOINTERFACE, E_NOTIMPL};

        for result in [Ok(false), Err(Error::from_hresult(HRESULT(E_FAIL)))] {
            assert_eq!(suspend_action(1, 1, true, &result), SuspendAction::Retry);
            assert_eq!(
                suspend_action(1, 1, false, &result),
                SuspendAction::ReportFailure
            );
            assert_eq!(suspend_action(1, 2, true, &result), SuspendAction::Done);
        }
        for result in [
            Ok(true),
            Err(Error::from_hresult(HRESULT(E_NOINTERFACE))),
            Err(Error::from_hresult(HRESULT(E_NOTIMPL))),
        ] {
            assert_eq!(suspend_action(1, 1, true, &result), SuspendAction::Done);
        }
    }
}
