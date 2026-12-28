# The page script

Messa runs one bundled IIFE script in the Messenger page (and in call popups),
before the page's own scripts. Source modules live here in strict TypeScript
using erasable syntax so Node 24 can import individual modules directly in unit
tests while `scripts/build-inject.mjs` bundles `index.ts` via `esbuild` into
`$OUT_DIR/inject.js` (invoked by `src-tauri/build.rs`).

## Document-start invariants

- All imported modules must be **side-effect-free at module evaluation time**.
- `index.ts` runs the top-frame and double-install guard first, immediately
  captures bound native timers via `createRuntime()`, suppresses `SharedWorker`
  on Windows, installs debug hooks if enabled, and then installs features
  synchronously in the audited order.
- Module imports form a strict DAG with zero circular imports (verified by
  `scripts/build-inject.mjs`).

## Layout

| Path | Responsibility |
|---|---|
| `index.ts` | Guard, `boot()`, initialization ordering, and `window.__fmessApplySettings` |
| `runtime.ts` | Bound native timers, `withRoot`, `invoke`, locale/`say()`, `note()`, `int64`, `waitFor`, `within` |
| `globals.d.ts` | Typed ambient declarations for `window.__fmess*`, `__d`, `__TAURI_INTERNALS__`, `__messaTest` |
| `facebook/modules.ts` | Synchronous `window.__d` hook preserving `this`, return values, and factory `.length` |
| `facebook/telemetry.ts` | Fail-open telemetry/observer no-ops and `PerformanceResourceTiming` 50-entry buffer cap |
| `facebook/chrome-wasm.ts` | Dead-chrome React root stubs, deferred Media WASM worker prewarm, and idle FTS/media restore loop coordinator |
| `facebook/prefs.ts` | Messenger prefs sync, dark mode, and shared Web Audio `SoundController` |
| `facebook/account.ts` | Profile button, avatar variable, and account logout helper |
| `dom/activity.ts` | Passive user-activity tracker (`isIdle`, `waitUntilIdle`, interaction/switch timestamps) |
| `dom/queries.ts` | Shared semantic DOM queries (`chatLinks`, `findComposerTextbox`, `isVisible`, `onChatsPage`) |
| `dom/surfaces.ts` | Pane geometry snapshot (`main`/`list`/`log`/`details`) and unified marker scheduling |
| `dom/marks.ts` | Core `data-fmess-ui` markers (`composer`, `composer-bar`, `record-cancel`, `details`, `chat-header`, `info`, composer actions `voice-clip`/`attach`/`sticker`/`gif`/`emoji`, `reactions`, `search-card`, `search-scroller`, `tooltip-kbd`), stale composer/reply/edit cleanup, and search portal tracker |
| `theme/contract.ts` | Typed `UI_MARKS` / `THEME_CONTRACT` manifest, inferred union types, `markAttr`/`unmarkAttr`, debug-only `__fmessPerfStats` helpers, and attribute/ID/CSS-var constants |
| `theme/marks.ts` | Theme-only `data-fmess-ui` markers (reply block, edit panel, header call buttons, list menu, reaction picker `more-emojis`) |
| `theme/hooks.ts` | Theme-requested sidebar/window buttons, search box, and quick reactions |
| `theme/apply.ts` | Theme and font stylesheet install/teardown |
| `features/*.ts` | Self-contained feature installers (`splash`, `privacy`, `routes`, `layout`, `titlebar`, `panes`, `sidebar`, `accent`, `action-toast`, `contextmenu`, `selection`, `link-previews`, `scrollbars`, `viewer`, `mru-switcher`, `composer-focus`, `composer-format`, `shortcut-registry`, `shortcut-modal`, `shortcut-hints`, `shortcuts`, `notifications`, `chat-news`, `unread-badge`, `read-ahead`, `notification-reply`, `downloads`, `passkeys`, `recover`) |
| `features/pinned/` | Pinned chats feature (`session.ts`, `react-ui.ts`, `menu.ts`, `index.ts`) |

To typecheck or build the bundle manually:

```sh
pnpm run typecheck
pnpm run build:inject
```
