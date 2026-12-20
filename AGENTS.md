# AGENTS.md — Messa

Messa is Miles's independent, Windows-first Tauri v2 + WebView2 desktop client wrapping `https://www.facebook.com/messages/` under isolated identity `io.github.miles2542.messa`. Forked from `toanbku/fmess` (`MIT`, see `LICENSE`).

## Identity & Ownership

- Remotes: `origin` is `miles2542/messa`; `upstream` is `toanbku/fmess` (read-only, push disabled). Do not mix work with sibling `fMess` checkouts or an installed `fmess.exe`.
- Platform scope: zero upstream PR obligations and zero macOS/WebKit parity obligation (Linux incidental; Windows WebView2 is the active target).
- **Agent-first ownership:** agents own engineering architecture, framework/language evolution (including upcoming macOS removal and TypeScript modularization), tooling, performance investigation, and end-to-end verification. Miles owns product direction, UX/design taste, privacy/account boundaries, release publication, and human-only checks agents cannot verify.

## Constraints & Conventions

- Keep `settings.json`, `probe-queue/`, single-instance mutex (`io.github.miles2542.messa-sim`), and WebView2 user-data profile scoped to `io.github.miles2542.messa`.
- Currently `src-tauri/src/inject/` is zero-bundler vanilla JS/CSS joined in filename order (`01-start.js`–`20-theme.js`); format touched Rust code with `cargo fmt` without introducing unrelated diffs.
- Never rely on localized aria labels or obfuscated Facebook CSS classes for styling; stamp semantic `data-fmess-ui` attributes in `09-marks.js` instead of unanchored `:has()` selectors.

## Two-Environment Verification Architecture

- **Env #1 — Controlled Synthetic WebView2 (default for all dev & E2E):** `tests/fixture/server.mjs` launched via `--test-url` + `--test-profile` (`AppDirectoriesOverride::Root`, exact-origin runtime capability, isolated native side effects, no lock contention). Run offline and in parallel; freely test sending, deleting, settings IPC, notifications, and error recovery here.
  - Full gate: `node tests/run-all.mjs` (auto-runs `cargo build` after `cargo test`, skip with `--no-build`; adds `--with-toast` for toast AUMID smoke, `--with-bench` for 1 live ON/OFF pair). Runs `cargo test`, `cargo build`, syntax checks, Node unit suites (`tests/*.mjs`), parallel E2E (`tests/e2e/run-e2e.mjs [--filter <substr>] [--list]`), and synthetic resilience (`tests/app/live-resilience.mjs`).
- **Env #2 — Live Authenticated Messenger (compatibility & real perf):** runs against real `messa.exe` via the priority+FIFO `probe-queue/` (exact `io.github.miles2542.messa-sim` mutex check so synthetic Env #1 runs never block live probes; safe orphan cleanup on dead holders).
  - Queue CLI: `node tests/app/probe-queue.mjs status | bump <ticketId-or-prefix> [priority=0]`.
  - Single probe / steps: `node tests/app/run-probe.mjs --probe <file.js> | --steps <steps.json> [--priority high|normal|low|0..9] [--label <text>] [--out <report.json>] [--ready chats|any|none|settings] [--delay <s>] [--wait <s>] [--window-size <w>x<h>] [--no-inject] [--observe-paint] [--perf-metrics] [--proxy <url>] [--snapshot <file.png>] [--redact]`.
  - Benchmark (holds one queue lease across alternating ON/OFF pairs + CDP `Performance.getMetrics` deltas): `node tests/app/bench.mjs [--runs 2] [--priority <...>] [--window-size 1280x800] [--out <file.json>] [--md <file.md>]`.
  - Memory sampler: `node tests/app/sample-memory.mjs --once | --interval <s> [--count <n>] [--out <file.jsonl>]` (`Win32_Process` filtered to `io.github.miles2542.messa`).
  - Live proxy-cut resilience: `node tests/app/live-resilience.mjs --live`.
- **Additional tools:**
  - Toast AUMID smoke check (copies `messa.exe` outside `target\debug`, tests per-run `io.github.miles2542.messa.toast-smoke-<runId>` HKCU key and deletes it): `node tests/app/toast-smoke.mjs`.
  - Zero-dep PNG pixel diff & stacked Before/After HTML report: `node tests/app/visual-diff.mjs --before <a.png> --after <b.png> [--diff-out <diff.png>] [--html-out <report.html>] [--threshold <0-255>]`.

### Live-Account Safeguards (Env #2)

- Never send messages (no `Enter` in composer, no Send/Like/Reaction clicks); always clear any typed draft (`Ctrl+A` + `Backspace`) and verify empty before exit.
- Never open unread chats; confirm read state via both DOM checks (`14-notifications.js`) and `MWPIsThreadUnread` when available.
- Never click call/video buttons or persist permanent settings/pin changes; test privacy modes in-memory via `window.__fmessApplySettings`.
- Never log contact names, message text, thread titles, or auth tokens; anonymize thread fingerprints/IDs. Always pass `--redact` for screenshots showing chats, search results, or avatars.

## Verification Bar per Change

- Every meaningful change must pass `node tests/run-all.mjs`.
- Add or update synthetic E2E coverage in `tests/e2e/specs/` for new behavior.
- Attach redacted visual evidence (or `tests/app/visual-diff.mjs` output) for UI/theme changes.
- Capture `tests/app/bench.mjs` deltas for perf-sensitive changes.
- Explicitly report any remaining live-only or human-only verification gaps.

## How It Works

- Injection pipeline: `src-tauri/build.rs` concatenates `src-tauri/src/inject/*.js` in filename order into `$OUT_DIR/inject.js` (one IIFE from `01-start.js` to `20-theme.js`). `webview.rs` injects runtime config (`__fmessSettings`, `__fmessTitleBarInset`, splash logo) and `audio-idle.js` before page scripts.
- Facebook module hooks: `03-facebook-modules.js` intercepts `window.__d` registrations for sounds, error screens, encrypted call transforms, and pinned-chat hydration (`17-pinned-chats.js`).
- Preferences, themes, fonts: local settings live in `settings.json` (`settings.rs`); Messenger prefs sync via Relay and `LSDatabaseSingleton` IndexedDB (`05-messenger-prefs.js`). `themes.rs` validates CSS via `cssparser`; `fonts.rs` discovers fonts via `fontdb`.
- Notifications, privacy & recovery: `14-notifications.js` + `18-notification-reply.js` pair with `notify.rs`/`badge.rs`; `04-privacy.js` handles Block Typing, Hide Avatars, and Redact Mode; `19-recover.js` + `recover.rs` handle wake/offline/stuck-chat recovery (restart suppressed in probe/synthetic modes).
- Debug probe & synthetic isolation (`src-tauri/src/probe.rs`, `src-tauri/src/test_env.rs`): debug builds only; injects shared `window.__messaTest` helpers (`sleep`, `waitFor`, `input`, `click`, `rightClick`, `drag`, `wheel`, `type`, `key`, `perfMetrics`, `snapshot`, `fnv1a`, `isReadRow`) and serves CDP input (`__fmessInputRequest`), PNG snapshots (`__fmessSnapshotRequest`), and CDP `Performance.getMetrics` (`__messaPerfMetricsRequest`).

## Where Code Lives

- `src-tauri/src/` — Rust backend (`main.rs`, `webview.rs`, `webview2.rs`, `settings.rs`, `themes.rs`, `fonts.rs`, `notify.rs`, `badge.rs`, `menu.rs`, `downloads.rs`, `links.rs`, `i18n.rs`, `icon.rs`, `about.rs`, `recover.rs`, `probe.rs`, `test_env.rs`, `audio-idle.js`).
- `src-tauri/src/inject/` — Numbered page-script parts (`01-start.js`–`20-theme.js`).
- `ui/` — Utility windows (`settings.html`, offline fallback `index.html`).
- `themes/` — Theme sources compiling into `src-tauri/themes/`.
- `tests/` — `run-all.mjs`, 8 unit suites (`*.mjs`), `fixture/` synthetic app & server, `e2e/` parallel WebView2 runner & specs, `app/` live & utility scripts.

## Build Gotchas

- `.gitattributes` enforces LF line endings on `src-tauri/permissions/autogenerated/*.toml` to eliminate Windows `tauri-build` CRLF churn.
- `MESSA_NO_INJECT=1` (`--no-inject`) skips both `inject.js` and `audio-idle.js`.
- In debug synthetic mode on Windows, `MESSA_PROXY` passes `--proxy-bypass-list=<-loopback>;ipc.localhost` so loopback fixture traffic hits the proxy while Tauri IPC stays direct.
- `cargo test` does not rebuild `src-tauri/target/debug/messa.exe`; `node tests/run-all.mjs` runs `cargo build` automatically (pass `--no-build` to skip when unchanged).

## Context Pointers

- Before adding, removing, or reordering files in `src-tauri/src/inject/`, read `src-tauri/src/inject/README.md`.
- Before modifying built-in themes (`teams`, `whatsapp`, `zalo`), read `themes/README.md`.
