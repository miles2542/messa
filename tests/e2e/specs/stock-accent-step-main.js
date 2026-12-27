const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

// Wait for live settings patch to inject <style id="fmess-accent"> on main window.
let styleEl = null;
for (let i = 0; i < 40; i += 1) {
  styleEl = document.getElementById('fmess-accent');
  if (styleEl && styleEl.textContent.includes('--accent:')) break;
  await sleep(100);
}
assert(styleEl, '#fmess-accent style tag was not injected into main window');

// Inject synthetic default and custom chat hosts to verify MutationObserver classification.
const defaultHost = document.createElement('div');
defaultHost.id = 'e2e-chat-host-default';
defaultHost.setAttribute('style', '--mwp-primary-theme-color: #4e4bf5;');
const customHost = document.createElement('div');
customHost.id = 'e2e-chat-host-custom';
customHost.setAttribute('style', '--mwp-primary-theme-color: #ff2e93; --mwp-header-background-color: #2b1a3d;');
document.body.appendChild(defaultHost);
document.body.appendChild(customHost);

for (let i = 0; i < 20; i += 1) {
  if (
    defaultHost.getAttribute('data-fmess-chat-theme') === 'default' &&
    customHost.getAttribute('data-fmess-chat-theme') === 'custom'
  ) {
    break;
  }
  await sleep(50);
}

const defaultKind = defaultHost.getAttribute('data-fmess-chat-theme');
const customKind = customHost.getAttribute('data-fmess-chat-theme');
const defaultBubbleBg = getComputedStyle(defaultHost)
  .getPropertyValue('--chat-outgoing-message-bubble-background-color')
  .trim();
const customLink = getComputedStyle(customHost).getPropertyValue('--blue-link').trim().toLowerCase();

defaultHost.remove();
customHost.remove();

assert(defaultKind === 'default', `expected defaultHost=default, got ${defaultKind}`);
assert(customKind === 'custom', `expected customHost=custom, got ${customKind}`);
assert(defaultBubbleBg.length > 0, 'expected outgoing bubble background variable on default host');
assert(customLink === '#0064d1' || customLink === '#5aa7ff', `expected protected custom chat link, got ${customLink}`);

return {
  hasStyle: true,
  defaultKind,
  customKind,
  defaultBubbleBg,
  customLink,
};
