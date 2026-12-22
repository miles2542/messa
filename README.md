<p align="center">
  <img src="branding/icon-1024.svg" width="96" alt="Messa">
</p>

<h1 align="center">Messa</h1>

<p align="center">
  A snappy, lightweight Windows app for Messenger with a few useful extras.<br>
  <a href="README.vi.md">Tiếng Việt</a>
</p>

Messa wraps `https://www.facebook.com/messages/` in a dedicated Windows WebView2 window built with Tauri v2, forked from [toanbku/fmess](https://github.com/toanbku/fmess) under the MIT License.

## Features

- **Focused chat window.** Opens Messenger directly without the Facebook News Feed, Reels, or top navigation chrome.
- **Pinned chats.** Surfaces server-synced mobile pins and per-account local pins at the top of your chat list.
- **Privacy controls.** Toggle Block Typing, Hide Avatars, and Redact Mode directly from Settings.
- **Themes & custom fonts.** Built-in Zalo, WhatsApp, and Teams themes (with matching badged app icons), custom `.css` themes (supporting both `/* Messa theme` and `/* fMess theme` headers), and local `.ttf`/`.otf` fonts.
- **Unified Messenger preferences.** Syncs notification sounds, Do Not Disturb, dark mode, and Active Status alongside Messa's own settings.
- **Keyboard-first navigation & tray.** Taskbar unread badge, close-to-tray support, and fast shortcuts across chats and settings.
- **Small footprint.** Uses Windows's built-in WebView2 runtime instead of bundling Chromium.

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl+K` | Search chats |
| `Ctrl+N` | New message |
| `Ctrl+1` … `Ctrl+9` | Open the 1st … 9th chat |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Switch recent chats (most recently used) |
| `Ctrl+Shift+]` / `Ctrl+Shift+[` | Next / previous chat in list |
| `Ctrl+Shift+H` | Back to the chat list |
| `Ctrl++` / `Ctrl+-` / `Ctrl+0` | Zoom in / out / actual size |
| `Ctrl+,` | Settings |

## Privacy

Messa loads `facebook.com/messages` directly in the system WebView2 runtime. You sign in on Facebook's own page; Messa never sees your password, runs no backend server, and sends no analytics. The webview only has access to the narrow Tauri command allowlist in `src-tauri/capabilities/messenger-web.json`.

## Build from source

Requires Windows 10/11, Rust (stable), Node.js, pnpm, and the [Tauri v2 prerequisites](https://v2.tauri.app/start/prerequisites/).

```sh
pnpm install
pnpm tauri dev
```

Build and run the full automated test suite:

```sh
node tests/run-all.mjs
```

## Themes

A theme is a single `.css` file added in **Settings › Theme › Add…**. Start from [`themes/starter/starter.css`](themes/starter/starter.css) or read [`themes/README.md`](themes/README.md).

## How it works

The main window loads `facebook.com/messages` directly. At build time, `src-tauri/build.rs` runs `scripts/build-inject.mjs` (`esbuild`) to bundle the TypeScript modules under `src-tauri/src/inject/` into a single script injected before page scripts load. It styles the page through Facebook's CSS variables, adds keyboard shortcuts, pinned chats, and settings sync, handles native notifications and badges, and exposes optional theme hooks. Legacy internal hook names (`window.__fmess*`, `data-fmess-*`, `--fmess-*`) are kept intact for compatibility with existing themes and scripts.

## Credits

Forked from [fMess](https://github.com/toanbku/fmess) by [Toan Ho](https://github.com/toanbku).

Messa is not affiliated with, endorsed by, or sponsored by Meta Platforms, Inc. Messenger and Facebook are trademarks of Meta Platforms, Inc.

## License

[MIT](LICENSE)
