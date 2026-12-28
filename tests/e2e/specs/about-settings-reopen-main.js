// Synthetic E2E step 3 (Main window): waits for hidden Settings to suspend,
// then reopens Settings via the About route.
const t = window.__messaTest;
await t.sleep(1400);
await window.__TAURI_INTERNALS__.invoke('menu_shortcut', { id: 'about' });
await t.sleep(250);
return { ok: true, reopened: true };
