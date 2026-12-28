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

// Inject synthetic default wrapper (with nested article + ref-only <svg>) and custom host.
const defaultHost = document.createElement('div');
defaultHost.id = 'e2e-chat-host-default';
defaultHost.setAttribute('style', '--mwp-primary-theme-color: #4e4bf5;');
const nestedArticle = document.createElement('div');
nestedArticle.setAttribute('role', 'article');
nestedArticle.setAttribute('style', '--chat-outgoing-message-bubble-background-color: #4e4bf5;');
const refSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
refSvg.setAttribute('style', '--x-color: var(--mwp-header-button-color);');
defaultHost.appendChild(nestedArticle);
defaultHost.appendChild(refSvg);

const customHost = document.createElement('div');
customHost.id = 'e2e-chat-host-custom';
customHost.setAttribute('style', '--mwp-primary-theme-color: #ff2e93; --mwp-header-background-color: #2b1a3d;');
const customArticle = document.createElement('div');
customArticle.setAttribute('role', 'article');
customArticle.setAttribute('style', '--chat-outgoing-message-bubble-background-color: #ff2e93;');
customHost.appendChild(customArticle);

const looseRefSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
looseRefSvg.setAttribute('style', '--x-color: var(--mwp-header-button-color);');

document.body.appendChild(defaultHost);
document.body.appendChild(customHost);
document.body.appendChild(looseRefSvg);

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
const nestedArticleKind = nestedArticle.getAttribute('data-fmess-chat-theme');
const refSvgKind = refSvg.getAttribute('data-fmess-chat-theme');
const looseRefSvgKind = looseRefSvg.getAttribute('data-fmess-chat-theme');
const customKind = customHost.getAttribute('data-fmess-chat-theme');
const customArticleKind = customArticle.getAttribute('data-fmess-chat-theme');

const defaultBubbleBg = getComputedStyle(defaultHost)
  .getPropertyValue('--chat-outgoing-message-bubble-background-color')
  .trim();
const nestedBubbleBg = getComputedStyle(nestedArticle)
  .getPropertyValue('--chat-outgoing-message-bubble-background-color')
  .trim();
const customLink = getComputedStyle(customHost).getPropertyValue('--blue-link').trim().toLowerCase();
const customArticleLink = getComputedStyle(customArticle).getPropertyValue('--blue-link').trim().toLowerCase();

// Reclassify defaultHost in place to a custom chat and verify no stale "default" leak.
defaultHost.setAttribute('style', '--mwp-primary-theme-color: #ff2e93; --mwp-header-background-color: #2b1a3d;');
for (let i = 0; i < 20; i += 1) {
  if (defaultHost.getAttribute('data-fmess-chat-theme') === 'custom') break;
  await sleep(50);
}
const reclassifiedKind = defaultHost.getAttribute('data-fmess-chat-theme');
const reclassifiedLink = getComputedStyle(nestedArticle).getPropertyValue('--blue-link').trim().toLowerCase();

defaultHost.remove();
customHost.remove();
looseRefSvg.remove();

assert(defaultKind === 'default', `expected defaultHost=default, got ${defaultKind}`);
assert(nestedArticleKind === null, `expected nested article unstamped, got ${nestedArticleKind}`);
assert(refSvgKind === null, `expected nested ref <svg> unstamped, got ${refSvgKind}`);
assert(looseRefSvgKind === null, `expected standalone ref <svg> unstamped, got ${looseRefSvgKind}`);
assert(customKind === 'custom', `expected customHost=custom, got ${customKind}`);
assert(customArticleKind === null, `expected custom nested article unstamped, got ${customArticleKind}`);
assert(defaultBubbleBg.length > 0, 'expected outgoing bubble background variable on default host');
assert(nestedBubbleBg === defaultBubbleBg, `expected nested article bubble bg ${defaultBubbleBg}, got ${nestedBubbleBg}`);
assert(customLink === '#0064d1' || customLink === '#5aa7ff', `expected protected custom chat link, got ${customLink}`);
assert(customArticleLink === customLink, `expected custom article link ${customLink}, got ${customArticleLink}`);
assert(reclassifiedKind === 'custom', `expected reclassified defaultHost=custom, got ${reclassifiedKind}`);
assert(reclassifiedLink === '#0064d1' || reclassifiedLink === '#5aa7ff', `expected protected link after reclassify, got ${reclassifiedLink}`);

return {
  hasStyle: true,
  defaultKind,
  customKind,
  nestedArticleKind,
  refSvgKind,
  reclassifiedKind,
  defaultBubbleBg,
  nestedBubbleBg,
  customLink,
};
