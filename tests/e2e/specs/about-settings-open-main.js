// Synthetic E2E step 1 (Main window): triggers the About menu route when
// Settings has never been opened yet.
const t = window.__messaTest;
await window.__TAURI_INTERNALS__.invoke('menu_shortcut', { id: 'about' });
await t.sleep(250);
return { ok: true };
