// Synthetic E2E step 2 (Main window): waits for hidden Settings to suspend,
// then reopens Settings via the real open_settings IPC path.
const t = window.__messaTest;
await t.sleep(1400);
await window.__TAURI_INTERNALS__.invoke('open_settings');
await t.sleep(250);
return { ok: true, reopened: true };
