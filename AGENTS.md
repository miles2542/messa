# AGENTS.md — Messa

Messa is Miles's independent, Windows-first Tauri v2 + WebView2 desktop client wrapping `https://www.facebook.com/messages/` under isolated identity `io.github.miles2542.messa`. Forked from `toanbku/fmess` (`MIT`, see `LICENSE`), built for Miles and friends (eventually public).

Remotes: `origin` is `miles2542/messa`; `upstream` is `toanbku/fmess` (read-only, push disabled). Never mix work with sibling `fMess` checkouts or an installed `fmess.exe`.

## Product Direction, Taste & Priorities

- Unrestrained, UX-first: no obligation to stay faithful to stock Messenger. Reshaping the UI is welcome whenever it improves daily usability or customization. Design for deeply customizable, cleanly swappable UI parts without over-engineering an on-the-fly agent-generated frontend.
- Top priorities: real and perceived performance (loading speed, smooth interactions, pre-caching/prefetching, snappy typing feel) and high-craft UX — zero half-assed work.
- Keyboard-only navigation is a priority focus area; close mouse-only dead ends instead of introducing new ones.
- Voice and video calls are used frequently and must not regress. Active improvements to calls, media/clipboard, and laptop sleep/wake are secondary for now.
- Defaults and settings: enable safe, high-value improvements ON by default (opt-out) and provide a toggle to turn them off; omit a toggle only when virtually every user would agree. The inherited fMess Settings page is slated for a full redesign.
- Localization: English (`en`) is first-class and Vietnamese (`vi`) is supported. Keep the i18n architecture extensible for more locales later without investing in them now.
- Voice and posture: authentic and high-craft — neither stiff corporate OSS theater nor gratuitously quirky personal hacks.

## Account Safety & Distribution Boundary

- Deep client-side and passive-payload interventions are encouraged when safe and high-impact (e.g., reading Facebook's bit 14 from received server payloads for cross-device pinned chats).
- Hard line: never risk account suspension or ban. Keep `main` safely inside the distributable boundary (client-side DOM, IndexedDB, passive payload work) so Messa can ship Windows installers and auto-updates from `miles2542/messa`.
- Flag any grey-area or ToS-sensitive feature (e.g., Hush/Morphe-style privacy patches or direct private mutations) to Miles before implementing — it affects whether Messa can distribute public binaries or go public.

## Platform, Themes & Code Architecture

- Windows WebView2 is the sole supported target. Delete macOS/WebKit code aggressively. Keep Linux compiling best-effort only when it costs nothing and does not complicate agent-legible, error-minimizing Windows architecture — drop Linux code whenever it gets in the way.
- Built-in themes (`teams`, `whatsapp`, `zalo`) remain first-class (must keep working), though secondary in priority. Architecturally decouple theme contracts from core features so routine PRs stay cheap to verify without breaking themes.
- Keep production `settings.json`, single-instance mutex (`io.github.miles2542.messa-sim`), and WebView2 user-data profile scoped to `io.github.miles2542.messa`. Live Env 2 probes default to the isolated `%LOCALAPPDATA%\io.github.miles2542.messa-probe` profile and `probe-queue/` so they never collide with or mutate the user's running release `messa.exe`.
- Currently `src-tauri/src/inject/` is strict TypeScript ES modules bundled by `scripts/build-inject.mjs` (`esbuild`) into a single IIFE `$OUT_DIR/inject.js`; format touched Rust code with `cargo fmt` without introducing unrelated diffs.
- Never rely on localized aria labels or obfuscated Facebook CSS classes for styling; stamp semantic `data-fmess-ui` attributes in `src-tauri/src/inject/dom/marks.ts` (core) and `src-tauri/src/inject/theme/marks.ts` (theme-only), declared in `src-tauri/src/inject/theme/contract.ts`, instead of unanchored `:has()` selectors.

## Ownership, Checkpoints & PR Workflow

- Agents own internal architecture, refactors, framework/language evolution (macOS removal, TypeScript modularization), performance investigation, tooling, and end-to-end verification.
- Check in with Miles before anything that materially affects the user: UI/design changes, defaults/preferences, UX flows, grey-area/ToS-sensitive behavior, removing user-facing features, or major scope expansions.
- Flag separate refactors, tech debt, or performance passes to Miles (or the parent orchestrator) as standalone work instead of bundling them into the current change.
- Worktrees by default: keep the main checkout clean on `main` and create an isolated worktree for each feature or fix via `node scripts/new-worktree.mjs <branch> [--base <ref>] [--path <dir>]` (creates the branch/worktree off `origin/main`, links local untracked directories such as `.agents/` when present, and runs `pnpm install --frozen-lockfile`).
- PR-first workflow on `miles2542/messa`: do not commit directly to `main`. Work on feature branches with atomic commits and open a PR against `main` carrying verification evidence so PRs preserve "why" history. Wait for Miles's green-light to merge, except for clearly minor, non-user-facing fixes whose automated verification covers everything and needs no human confirmation.

## Two-Environment Verification Architecture

- **Env 1 — Controlled Synthetic WebView2 (default for all dev & E2E):** `tests/fixture/server.mjs` launched via `--test-url` + `--test-profile` (`AppDirectoriesOverride::Root`, exact-origin runtime capability, isolated native side effects, no lock contention). Run offline and in parallel; freely test sending, deleting, settings IPC, notifications, and error recovery here.
  - Full gate: `node tests/run-all.mjs` (auto-runs `cargo build` after `cargo test`, skip with `--no-build`; adds `--lint` for `cargo fmt --check` + `cargo clippy -D warnings`, `--unit-only` for fast TS/syntax/Node unit checks, `--with-toast` for toast AUMID smoke, `--with-bench` for 1 live ON/OFF pair). Runs typecheck, `cargo test`, `cargo build`, syntax checks, Node unit suites (`tests/*.mjs`), parallel E2E (`tests/e2e/run-e2e.mjs [--filter <substr>] [--list]`), and synthetic resilience (`tests/app/live-resilience.mjs`).
- **Env 2 — Live Authenticated Messenger (compatibility & real perf):** runs against real `messa.exe` using the isolated persistent `%LOCALAPPDATA%\io.github.miles2542.messa-probe` profile and priority+FIFO `probe-queue/` (coexists safely while the user's release `messa.exe` stays open; safe orphan cleanup on dead holders). By default, both Env 1 and Env 2 probes spawn off-screen, taskbar-hidden, and non-activating (`MESSA_PROBE_NO_FOCUS=1`); pass `--focus` to bring a probe window on-screen.
  - One-time probe profile sign-in: `pnpm probe:login` (or `node tests/app/run-probe.mjs --login`).
  - Queue CLI: `node tests/app/probe-queue.mjs status | bump <ticketId-or-prefix> [priority=0]`.
  - Single probe / steps: `node tests/app/run-probe.mjs --probe <file.js> | --steps <steps.json> [--probe-profile <dir> | --use-live-profile] [--focus] [--priority high|normal|low|0..9] [--label <text>] [--out <report.json>] [--ready chats|any|none|settings] [--delay <s>] [--wait <s>] [--window-size <w>x<h>] [--no-inject] [--observe-paint] [--perf-metrics] [--proxy <url>] [--snapshot <file.png>] [--redact]`.
  - Benchmark (holds one queue lease across alternating ON/OFF pairs + CDP `Performance.getMetrics` deltas): `node tests/app/bench.mjs [--runs 2] [--priority <...>] [--window-size 1280x800] [--out <file.json>] [--md <file.md>]`.
  - Memory sampler: `node tests/app/sample-memory.mjs --once | --interval <s> [--count <n>] [--out <file.jsonl>]` (`Win32_Process` filtered to `io.github.miles2542.messa`).
  - Live proxy-cut resilience: `node tests/app/live-resilience.mjs --live`.
- **Additional tools:**
  - Toast AUMID smoke check (copies `messa.exe` outside `target\debug`, tests per-run `io.github.miles2542.messa.toast-smoke-<runId>` HKCU key and deletes it): `node tests/app/toast-smoke.mjs`.
  - Zero-dep PNG pixel diff & stacked Before/After HTML report: `node tests/app/visual-diff.mjs --before <a.png> --after <b.png> [--diff-out <diff.png>] [--html-out <report.html>] [--threshold <0-255>]`.

### Parity & Test Routing

- **Env 1 parity boundary:** Runs the real debug `messa.exe`, WebView2, Tauri IPC, and unmodified `inject.js` + themes, but against a local `127.0.0.1` vanilla-DOM/mock-Lightspeed lookalike (`tests/fixture/app.js`) with stubbed OS side effects (notifications captured to stderr unless `MESSA_TEST_AUMID` is set, in-memory autostart, profile-local downloads without Explorer reveal, suppressed external links/popups, and no `single_instance`, `window_state`, updater, or stuck-chat restart). It does **not** run Messenger's renderer, React build, virtualization, or real module boot timing (e.g., `CurrentUserInitialData` is registered synchronously via `window.__d` in the fixture, while live Messenger loads it via `window.requireLazy`).
- **Env 2 parity boundary:** Runs real authenticated `facebook.com/messages/` (real DOM, message rendering, Relay/Lightspeed/IndexedDB, and real perf), but still differs from installed release `messa.exe`: debug Rust binary, isolated `messa-probe` profile (skips single-instance mutex), `window_state` filtered out, background updater and stuck-chat restart suppressed, and off-screen non-activating windows by default (`--focus` overrides).
- **Test in Env 1:** Destructive/mutating flows banned on live accounts (sending/deleting messages, unread-to-read transitions, reply/edit/recording lifecycles, notification capture, offline/error recovery), Messa-owned state & IPC (`settings.json` persistence, Settings <-> Main IPC, shortcuts, MRU, sidebar collapse, pinned-chat ordering), zero-CSP checks, and fast parallel regression coverage. Extend `tests/fixture/app.js` lazily per feature when mutation/regression coverage needs it — do not chase full Messenger parity.
- **Must verify in Env 2:** Real DOM selectors, `data-fmess-ui` marks, theme visuals/specificity, message rendering/scrolling/lightbox layout, Facebook module hooks (`window.__d` / `requireLazy` timing, `LSDatabaseSingleton`, bit-14 server pins, `MWPIsThreadUnread`, dark-mode/prefs sync), real perf/memory deltas (`bench.mjs`), and redacted PR screenshots (`--redact`).
- **Manual / release-build spot checks (outside both Env 1 and default Env 2):** Single-instance handoff, `window_state` restore, background auto-updater, stuck-chat auto-restart, live voice/video calls, and real OS focus/toast-click flows.

### Live-Account Safeguards (Env 2)

- Never send messages (no `Enter` in composer, no Send/Like/Reaction clicks); always clear any typed draft (`Ctrl+A` + `Backspace`) and verify empty before exit.
- Never open unread chats; confirm read state via `window.__messaTest.isReadRow(row)` (combines DOM checks and `MWPIsThreadUnread`).
- Never click call/video buttons or persist permanent settings/pin changes; test privacy modes in-memory via `window.__fmessApplySettings`.
- Never log contact names, message text, thread titles, or auth tokens; anonymize thread fingerprints/IDs. Always pass `--redact` for screenshots showing chats, search results, or avatars.

## Verification Bar per Change

- Every meaningful change must pass `node tests/run-all.mjs`.
- Add or update synthetic E2E coverage in `tests/e2e/specs/` for new behavior.
- Live authenticated Messenger (Env 2) verification is mandatory on every PR (following the read-only safeguards above).
- Push autonomous verification as far as possible (disposable probes, Win32/OS window checks, real end-to-end flows rather than partial mocks) and cross-check every explicit requirement across backend and frontend before opening a PR so avoidable misses are caught before merge. When a recurring verification gap can be closed by improving the test or probe infrastructure, add that capability or propose it to Miles rather than repeatedly deferring it.
- Treat `.github/pull_request_template.md` as a flexible default, not a rigid stamp: include or adapt a **Before / After / Delta** table when it clarifies impact (omit for small/non-comparative changes), group redacted real-environment screenshots (`--redact` or `tests/app/visual-diff.mjs`, never synthetic fixture screenshots) cleanly in Markdown tables or multi-row grids instead of stacking one image per line, and write PR bodies, comments, and tests strictly for the final state without conversational meta-notes.
- Capture `tests/app/bench.mjs` deltas for perf-sensitive changes.
- Note any remaining unverified paths under `Not verified yet` (omit the section if everything is verified, and skip obvious routine release steps).

## How It Works

- Injection pipeline: `src-tauri/build.rs` runs `scripts/build-inject.mjs` (`esbuild`) to bundle `src-tauri/src/inject/index.ts` and its ES module DAG into `$OUT_DIR/inject.js`. `webview.rs` injects runtime config (`__fmessSettings`, splash logo) and `audio-idle.js` before page scripts.
- Facebook module hooks: `src-tauri/src/inject/facebook/modules.ts` intercepts `window.__d` and `window.requireLazy` registrations for sounds, error screens, encrypted call transforms, `CurrentUserInitialData`, and pinned-chat hydration (`features/pinned/`).
- Preferences, themes, fonts: local settings live in `settings.json` (`settings.rs`); Messenger prefs sync via Relay and `LSDatabaseSingleton` IndexedDB (`facebook/prefs.ts`). `themes.rs` validates CSS via `cssparser`; `tests/theme-contract.mjs` validates built-in and starter themes against `theme/contract.ts` via `css-tree`; `fonts.rs` discovers fonts via `fontdb`.
- Notifications, privacy & recovery: `features/notifications.ts` + `features/notification-reply.ts` pair with `notify.rs`/`badge.rs`; `features/privacy.ts` handles Block Typing, Hide Avatars, and Redact Mode; `features/recover.ts` + `recover.rs` handle wake/offline/stuck-chat recovery (restart suppressed in probe/synthetic modes).
- Debug probe & synthetic isolation (`src-tauri/src/probe/{mod,config,cdp}.rs`, `src-tauri/src/test_env.rs`): debug builds only; injects shared `window.__messaTest` helpers (`sleep`, `waitFor`, `input`, `click`, `rightClick`, `drag`, `wheel`, `type`, `key`, `perfMetrics`, `snapshot`, `fnv1a`, `isReadRow`) and serves CDP input (`__fmessInputRequest`), PNG snapshots (`__fmessSnapshotRequest`), and CDP `Performance.getMetrics` (`__messaPerfMetricsRequest`).

## Where Code Lives

- `src-tauri/src/` — Rust backend (`main.rs`, `webview.rs`, `webview2.rs`, `settings.rs`, `themes.rs`, `fonts.rs`, `notify.rs`, `badge.rs`, `menu.rs`, `downloads.rs`, `links.rs`, `i18n.rs`, `icon.rs`, `about.rs`, `recover.rs`, `probe/{mod,config,cdp}.rs`, `test_env.rs`, `audio-idle.js`).
- `src-tauri/src/inject/` — Strict TypeScript page-script modules (`index.ts`, `dom/`, `facebook/`, `theme/`, `features/`).
- `scripts/` — Build and workflow scripts (`build-inject.mjs`, `new-worktree.mjs`).
- `ui/` — Utility windows (`settings.html`, offline fallback `index.html`).
- `themes/` — Theme sources compiling into `src-tauri/themes/`.
- `tests/` — `run-all.mjs`, unit suites (`tests/*.mjs`), `fixture/` synthetic app & server, `e2e/` parallel WebView2 runner & specs, `app/` live & utility scripts.

## Build Gotchas

- `.gitattributes` enforces LF line endings on `src-tauri/permissions/autogenerated/*.toml` to eliminate Windows `tauri-build` CRLF churn.
- `MESSA_NO_INJECT=1` (`--no-inject`) skips both `inject.js` and `audio-idle.js`.
- In debug synthetic mode on Windows, `MESSA_PROXY` passes `--proxy-bypass-list=<-loopback>;ipc.localhost` so loopback fixture traffic hits the proxy while Tauri IPC stays direct.
- `cargo test` does not rebuild `src-tauri/target/debug/messa.exe`; `node tests/run-all.mjs` runs `cargo build` automatically (pass `--no-build` to skip when unchanged).

## Context Pointers

- Before adding, removing, or reordering files in `src-tauri/src/inject/`, read `src-tauri/src/inject/README.md`.
- Before modifying built-in themes (`teams`, `whatsapp`, `zalo`), read `themes/README.md`.
