use std::{env, fs, path::Path, process::Command};

fn watch_tree(dir: &Path) {
    println!("cargo:rerun-if-changed={}", dir.display());
    let entries =
        fs::read_dir(dir).unwrap_or_else(|err| panic!("failed to read {}: {err}", dir.display()));
    let mut paths: Vec<_> = entries
        .map(|entry| {
            entry
                .unwrap_or_else(|err| panic!("failed to read entry in {}: {err}", dir.display()))
                .path()
        })
        .collect();
    paths.sort();
    for path in paths {
        if path.is_dir() {
            watch_tree(&path);
        } else {
            println!("cargo:rerun-if-changed={}", path.display());
        }
    }
}

fn main() {
    // Bundle src/inject/index.ts into $OUT_DIR/inject.js using esbuild via Node.
    println!("cargo:rerun-if-env-changed=MESSA_NODE");
    println!("cargo:rerun-if-env-changed=PROFILE");
    let inject_dir = Path::new("src/inject");
    watch_tree(inject_dir);
    for extra in [
        "../scripts/build-inject.mjs",
        "../tsconfig.json",
        "../package.json",
        "../pnpm-lock.yaml",
    ] {
        println!("cargo:rerun-if-changed={extra}");
    }

    let node_bin = env::var("MESSA_NODE").unwrap_or_else(|_| "node".to_string());
    let out = Path::new(&env::var("OUT_DIR").expect("set by Cargo")).join("inject.js");
    let manifest_dir =
        Path::new(&env::var("CARGO_MANIFEST_DIR").expect("set by Cargo")).to_path_buf();
    let script = manifest_dir
        .join("..")
        .join("scripts")
        .join("build-inject.mjs");

    let mut command = Command::new(&node_bin);
    command.arg(&script);
    if env::var("PROFILE").as_deref() == Ok("release") {
        command.arg("--minify");
    }
    let output = command.arg(&out).output().unwrap_or_else(|err| {
        panic!(
            "failed to launch `{node_bin}` to run {}: {err}",
            script.display()
        )
    });
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stdout = String::from_utf8_lossy(&output.stdout);
        panic!(
            "inject bundle build failed (status {}):\n{}{}",
            output.status, stderr, stdout
        );
    }

    // Declaring the app's commands turns on access control for them, which the
    // Messenger page needs before it may call them (see capabilities/).
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "notify",
            "clear_notifications",
            "set_unread_count",
            "get_settings",
            "update_settings",
            "show_account_menu",
            "menu_shortcut",
            "sync_messenger_prefs",
            "set_pane_widths",
            "set_sidebar_collapsed",
            "set_privacy_toggle",
            "set_quick_toggles",
            "set_dnd_resume",
            "set_shortcut_bindings",
            "get_pinned_chats",
            "set_pinned_chats",
            "set_messenger_pref",
            "open_messenger_preferences",
            "test_notification",
            "open_settings",
            "close_settings",
            "set_window_chrome",
            "list_themes",
            "add_theme",
            "remove_theme",
            "list_fonts",
            "add_font",
            "remove_font",
            "choose_app_icon",
            "reset_app_icon",
            "show_download",
            "restart_for_stuck_chats",
            "get_update_status",
            "check_for_updates",
            "install_update",
            "check_connection",
            "open_messages",
            "fetch_og_preview",
        ]),
    ))
    .expect("failed to run tauri-build");
}
