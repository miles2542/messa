# Messa

A Windows-focused unofficial desktop client for Messenger on the web (`https://www.facebook.com/messages/`), forked from [toanbku/fmess](https://github.com/toanbku/fmess) under the MIT License.

> Icons and visual branding assets are still a work in progress.

## Features

- **Pinned chats (opt-in).** Displays server-synced mobile pins and per-account local pins at the top of the chat list.
- **Just your chats.** Opens Messenger in a dedicated WebView2 window without the Facebook feed or top bar.
- **Block Typing & Redact mode.** Privacy controls toggled from Settings.
- **Themes & fonts.** Built-in Zalo, WhatsApp, and Teams themes, plus custom `.css` themes (supports both `/* fMess theme` and `/* Messa theme` headers) and local `.ttf`/`.otf` fonts.
- **Messenger settings in one place.** Syncs sounds, Do Not Disturb, dark mode, and active status alongside Messa's own settings.
- **Keyboard shortcuts & tray.** Unread badge on the taskbar, close-to-tray support, and quick navigation shortcuts (`Ctrl+K`, `Ctrl+N`, `Ctrl+1`–`9`, `Ctrl+,`).
- **Small footprint.** Uses the system WebView2 runtime instead of bundling Chromium.

## Keyboard shortcuts

On Windows and Linux, use `Ctrl` instead of `⌘`.

| Shortcut | Action |
|---|---|
| `Ctrl+K` | Search chats |
| `Ctrl+N` | New message |
| `Ctrl+1` … `Ctrl+9` | Open the 1st … 9th chat |
| `Ctrl+Shift+]` / `Ctrl+Shift+[`, `Ctrl+Tab` / `Ctrl+Shift+Tab` | Next / previous chat |
| `Ctrl+Shift+H` | Back to the chat list |
| `Ctrl++` / `Ctrl+-` / `Ctrl+0` | Zoom in / out / actual size |
| `Ctrl+,` | Settings |

## Privacy

Messa loads `facebook.com/messages` directly in the system webview. You sign in on Facebook's page; Messa never sees your password, has no server, and sends no analytics. The page only has access to the narrow Tauri command allowlist in `src-tauri/capabilities/messenger-web.json`.

## Build from source

You need Rust (stable), Node.js, and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your system.

```sh
cargo build --manifest-path src-tauri/Cargo.toml
```

For development with npm/Tauri CLI:

```sh
npm install
npm run tauri dev
```

Run tests:

```sh
cargo test --manifest-path src-tauri/Cargo.toml
```

## Themes

A theme is a single `.css` file added in **Settings › Theme › Add…**. Start from [`themes/starter/starter.css`](themes/starter/starter.css) or see [`themes/README.md`](themes/README.md).

## How it works

The main window loads `facebook.com/messages` directly. At build time, `src-tauri/build.rs` concatenates `src-tauri/src/inject/*.js` into one script injected before page scripts load. It styles the page through Facebook's CSS variables, adds shortcuts and settings, handles notifications and badges, and exposes optional theme hooks. Internal JS/CSS hook names (`window.__fmess*`, `data-fmess-*`, `fmess://close-window`) are retained for compatibility with existing themes and scripts.

## Credits

Forked from [fMess](https://github.com/toanbku/fmess) by [Toan Ho](https://github.com/toanbku).

Messa is not affiliated with, endorsed by, or sponsored by Meta Platforms, Inc. Messenger and Facebook are trademarks of Meta Platforms, Inc.

## License

[MIT](LICENSE)
