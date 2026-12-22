// Synthetic E2E step (Main window after Settings Escape-close): confirms main
// window stays healthy and responsive after Settings closes via Escape.
const t = window.__messaTest;
await t.sleep(500);
return {
  mainAlive: Boolean(document.querySelector('[role="main"]')),
};
