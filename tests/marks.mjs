// The data-fmess-ui marks themes style (src-tauri/src/inject/dom/marks.ts) on a
// small fake of Messenger's chat.
// `node tests/marks.mjs`
import { createMarker } from '../src-tauri/src/inject/dom/marks.ts';
import { UI_MARKS } from '../src-tauri/src/inject/theme/contract.ts';
import { clearThemeMessageActions, markThemeMessageActions } from '../src-tauri/src/inject/theme/marks.ts';

const compound = (text) => {
  const tag = text.match(/^[a-z0-9]+/i)?.[0]?.toUpperCase() ?? null;
  const attrs = [...text.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)].map(([, name, value]) => [name, value]);
  return (el) =>
    (!tag || el.tagName === tag) &&
    attrs.every(([name, value]) => (value === undefined ? name in el.attrs : el.attrs[name] === value));
};

class El {
  constructor(tag, attrs = {}, children = []) {
    this.tagName = tag.toUpperCase();
    this.attrs = { ...attrs };
    this.children = [];
    this.parentElement = null;
    this.style = {
      props: {},
      setProperty(k, v) {
        this.props[k] = String(v);
      },
      removeProperty(k) {
        delete this.props[k];
      },
      getPropertyValue(k) {
        return this.props[k] ?? '';
      },
    };
    for (const child of children) this.append(child);
  }
  append(child) {
    child.remove();
    child.parentElement = this;
    this.children.push(child);
  }
  remove() {
    if (!this.parentElement) return;
    this.parentElement.children.splice(this.parentElement.children.indexOf(this), 1);
    this.parentElement = null;
  }
  getAttribute(name) {
    return name in this.attrs ? this.attrs[name] : null;
  }
  setAttribute(name, value) {
    this.attrs[name] = String(value);
  }
  removeAttribute(name) {
    delete this.attrs[name];
  }
  hasAttribute(name) {
    return name in this.attrs;
  }
  get firstElementChild() {
    return this.children[0] ?? null;
  }
  get lastElementChild() {
    return this.children.at(-1) ?? null;
  }
  get previousElementSibling() {
    const siblings = this.parentElement?.children ?? [];
    return siblings[siblings.indexOf(this) - 1] ?? null;
  }
  get nextElementSibling() {
    const siblings = this.parentElement?.children ?? [];
    const at = siblings.indexOf(this);
    return at < 0 ? null : (siblings[at + 1] ?? null);
  }
  get isConnected() {
    return true;
  }
  contains(other) {
    for (let el = other; el; el = el.parentElement) if (el === this) return true;
    return false;
  }
  *descendants() {
    for (const child of this.children) {
      yield child;
      yield* child.descendants();
    }
  }
  matches(selector) {
    if (selector.includes(',')) return selector.split(',').some((s) => this.matches(s));
    const trimmed = selector.trim();
    const parts = trimmed.split(/\s+(?![^[]*\])/).map(compound);
    if (!parts.at(-1)(this)) return false;
    let at = parts.length - 2;
    for (let el = this.parentElement; el && at >= 0; el = el.parentElement) if (parts[at](el)) at--;
    return at < 0;
  }
  querySelectorAll(selector) {
    return [...this.descendants()].filter((el) => el.matches(selector));
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  closest(selector) {
    for (let el = this; el; el = el.parentElement) if (el.matches(selector)) return el;
    return null;
  }
  getBoundingClientRect() {
    return { top: 0, width: 200 };
  }
}

class FakeMutationObserver {
  static instances = [];
  constructor(cb) {
    this.cb = cb;
    this.targets = [];
    this.disconnected = false;
    FakeMutationObserver.instances.push(this);
  }
  observe(target, opts) {
    this.targets.push({ target, opts });
    this.disconnected = false;
  }
  disconnect() {
    this.targets = [];
    this.disconnected = true;
  }
  fire(records) {
    this.cb(records, this);
  }
}

const div = (attrs, ...children) => new El('div', attrs, children);
const icon = (d) => new El('svg', {}, [new El('path', { d })]);
const button = (d, attrs = {}) => div({ role: 'button', ...attrs }, icon(d));
const textbox = () => div({ role: 'textbox', contenteditable: 'true' });

const THEME_SET = new Set(UI_MARKS.theme);
const CORE_SET = new Set(UI_MARKS.core);

function makeDoc(root) {
  return {
    body: root,
    documentElement: root,
    querySelectorAll: (sel) => (root ? root.querySelectorAll(sel) : []),
    querySelector: (sel) => (root ? root.querySelector(sel) : null),
    getElementById: (id) => (root ? root.querySelector(`[id="${id}"]`) : null),
    addEventListener: () => {},
  };
}

function makeMarker(opts = {}) {
  const doc = opts.doc ?? makeDoc(opts.root ?? null);
  return createMarker({
    doc,
    win: opts.win,
    ElementCtor: El,
    MutationObserverCtor: opts.MutationObserverCtor,
    requestAnimationFrameFn: opts.requestAnimationFrameFn ?? (() => 0),
    getComputedStyleFn: opts.getComputedStyleFn,
    themeActive: opts.themeActive ?? false,
    onSearchInputChange: opts.onSearchInputChange,
  });
}

function chat() {
  const info = button('M1', { 'aria-expanded': 'false' });
  const header = div({}, div({}, button('M2'), button('M3'), info));
  const log = div({ role: 'log' }, div({}, div({}, button('M4'))));
  const bottom = div({});
  const thread = div({}, header, div({}, div({ 'data-mw-file-dropzone': 'true' }, div({}, log), bottom)));
  const main = div({ role: 'main' }, div({}, new El('h3', { id: 'r1' }), div({ role: 'region', 'aria-labelledby': 'r1' }, thread)));
  return { main, log, header, bottom, info, outer: main.querySelector('[role="region"]') };
}

function composer() {
  const attach = button('M7 4.25a1.25 1.25 0 1 1-2.5 0');
  const emoji = button('M210.5,405 C209.121');
  const like = button('M16,9.1c');
  const box = textbox();
  const region = div(
    { role: 'region', 'aria-label': 'Thread composer' },
    div({}, new El('span', {}, [attach])),
    div({}, div({}, box), new El('span', {}, [emoji])),
    new El('span', {}, [like]),
  );
  return { region, attach, emoji, like, box };
}

function editBox() {
  const cancel = button('m98.095 917.155 7.75 7.75');
  const emoji = button('M458.25 1079.25a1.001 1.001 0 0 1 0-2');
  const done = button('m459.3 1078.26-3.718 4', { 'aria-disabled': 'true' });
  const box = textbox();
  const field = div({}, div({}, box), div({}, new El('span', {}, [div({}, emoji)])));
  const row = div({}, div({}, field), div({}, new El('span', {}, [div({}, done)])));
  const bar = div({}, div({}, new El('h3', {}, [new El('span')])), div({}, new El('span', {}, [cancel])));
  const panel = div({}, bar, div({}, row));
  return { panel, bar, box: panel.children[1], field, cancel, emoji, done };
}

const results = [];
const check = (name, ok, detail) => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(detail)}`}`);
const ui = (el) => el.getAttribute('data-fmess-ui');
const marked = (root, name) => root.querySelectorAll(`[data-fmess-ui="${name}"]`);

// 1. Unthemed mode: only core marks, zero themeMarkRuns.
{
  const win = { __fmessDebug: true };
  const c = chat();
  const normal = composer();
  const title = div({}, new El('h3', {}, [new El('span')]));
  const quote = div({}, new El('span', {}, [div({})]));
  const text = div({}, title, quote);
  const bar = div({}, text, button('M9'));
  c.bottom.append(div({}, bar, normal.region));
  const menu = div({ role: 'menu' }, div({ role: 'menuitemradio' }, new El('img', { alt: '👍' })), button('M5'));
  const details = div({});
  const root = div({}, c.main, menu, details);
  const marker = makeMarker({ root, win, themeActive: false });
  marker.markUi(c.main, null, c.log, details);

  check('unthemed: core marks are stamped', ui(normal.region) === 'composer' && ui(bar) === 'composer-bar' && ui(c.header) === 'chat-header' && ui(details) === 'details' && ui(menu) === 'reactions');
  const themeMarksFound = [...root.descendants()].map(ui).filter((v) => v && THEME_SET.has(v));
  check('unthemed: zero theme-only marks stamped', themeMarksFound.length === 0, themeMarksFound);
  check('unthemed: themeMarkRuns === 0', win.__fmessPerfStats?.themeMarkRuns === 0, win.__fmessPerfStats);

  // Recording cancel stays recognized as a core mark in unthemed mode.
  const cancel = button('M8 .5a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15zm2.78 4.72a.75.75 0 0 1 0 1.06');
  normal.region.append(div({}, cancel));
  marker.markUi(c.main, null, c.log, details);
  check('unthemed: record-cancel core mark is stamped', ui(cancel) === 'record-cancel', ui(cancel));

  // Transition false -> true invalidates cached markedInfo so header theme marks stamp on an already-open chat.
  marker.setThemeActive(true);
  marker.markUi(c.main, null, c.log, details);
  check(
    'false -> true: header theme marks stamp on already-open chat',
    ui(c.header) === 'chat-header' && marked(c.main, 'info').length === 1 && marked(c.main, 'audio-call').length === 1 && marked(c.main, 'video-call').length === 1,
    [marked(c.main, 'info').length, marked(c.main, 'audio-call').length, marked(c.main, 'video-call').length],
  );
  check('false -> true: composer and reaction theme marks stamp', ui(normal.attach) === 'attach' && marked(menu, 'more-emojis').length === 1);

  // Transition true -> false removes all theme-only marks and preserves core marks.
  marker.setThemeActive(false);
  const leftoverTheme = [...root.descendants()].map(ui).filter((v) => v && THEME_SET.has(v));
  const coreAfter = [...root.descendants()].map(ui).filter((v) => v && CORE_SET.has(v));
  check('true -> false: all theme-only marks removed', leftoverTheme.length === 0, leftoverTheme);
  check('true -> false: core marks preserved', ui(normal.region) === 'composer' && ui(bar) === 'composer-bar' && ui(c.header) === 'chat-header' && ui(details) === 'details' && ui(menu) === 'reactions' && ui(cancel) === 'record-cancel', coreAfter);
}

// 2. Themed mode: full composer / edit / reply / recording lifecycle.
{
  const c = chat();
  const root = div({}, c.main);
  const { markUi } = makeMarker({ root, themeActive: true });
  const normal = composer();
  c.bottom.append(div({}, normal.region));
  markUi(c.main, null, c.log, null);
  check('the message box is the composer', ui(normal.region) === 'composer' && marked(c.main, 'composer').length === 1, marked(c.main, 'composer').length);
  check('its buttons are marked', ui(normal.attach) === 'attach' && ui(normal.emoji) === 'emoji' && ui(normal.like) === 'like');
  check('the header is marked', ui(c.header) === 'chat-header' && marked(c.main, 'info').length === 1);

  normal.region.parentElement.remove();
  const edit = editBox();
  c.bottom.append(div({}, edit.panel));
  markUi(c.main, null, c.log, null);
  check('editing: the region around the whole chat is not the composer', ui(c.outer) === null && marked(c.main, 'composer').length === 0, ui(c.outer));
  check('editing: no button in the chat gets a message box mark', ['more-actions', 'send', 'like', 'emoji', 'attach'].every((name) => marked(c.main, name).length === 0));
  check('editing: the header keeps its marks', ui(c.header) === 'chat-header' && marked(c.main, 'info').length === 1);
  check(
    'editing: the edit box and its parts are marked',
    ui(edit.panel) === 'edit-composer' && ui(edit.bar) === 'edit-bar' && ui(edit.box) === 'edit-box' && ui(edit.field) === 'edit-field',
    [ui(edit.panel), ui(edit.bar), ui(edit.box), ui(edit.field)],
  );
  check('editing: cancel, emoji and ✓', ui(edit.cancel) === 'edit-cancel' && ui(edit.emoji) === 'edit-emoji' && ui(edit.done) === 'edit-done', [
    ui(edit.cancel),
    ui(edit.emoji),
    ui(edit.done),
  ]);

  edit.field.children[0].remove();
  const again = composer();
  c.bottom.append(div({}, again.region));
  markUi(c.main, null, c.log, null);
  check('after editing: the message box is the composer again', ui(again.region) === 'composer' && marked(c.main, 'composer').length === 1);
  check('after editing: no edit marks are left', [...c.main.descendants()].every((el) => !String(ui(el)).startsWith('edit-')));
  check('after editing: the edit box left in the chat loses its marks', ui(edit.panel) === null && ui(edit.done) === null);
}

{
  const r = chat();
  const root = div({}, r.main);
  const { markUi } = makeMarker({ root, themeActive: true });
  const box = composer();
  const title = div({}, new El('h3', {}, [new El('span')]));
  const quote = div({}, new El('span', {}, [div({})]));
  const text = div({}, title, quote);
  const bar = div({}, text, button('M9'));
  const holder = div({}, bar, box.region);
  r.bottom.append(holder);
  markUi(r.main, null, r.log, null);
  check('replying: the bar is the composer bar', ui(bar) === 'composer-bar' && ui(box.region) === 'composer');
  check('replying: its block, title and quote are marked', ui(text) === 'reply-text' && ui(title) === 'reply-title' && ui(quote) === 'reply-quote', [
    ui(text),
    ui(title),
    ui(quote),
  ]);
  bar.remove();
  r.main.append(div({}, bar));
  markUi(r.main, null, r.log, null);
  check('after replying: the old bar loses its marks', [bar, text, title, quote].every((el) => ui(el) === null), [ui(bar), ui(text), ui(title), ui(quote)]);
  check('after replying: the message box is still the composer', ui(box.region) === 'composer');
  const preview = div({}, div({}, div({}, new El('span'))));
  box.region.remove();
  holder.append(preview);
  holder.append(box.region);
  markUi(r.main, null, r.log, null);
  check('a link preview is the composer bar, with no reply marks', ui(preview) === 'composer-bar' && [...preview.descendants()].every((el) => ui(el) === null));
}

{
  const m = chat();
  const root = div({}, m.main);
  const { markUi } = makeMarker({ root, themeActive: true });
  const plus = button('M8 .5a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15zM8.001 4a.75.75 0 0 1 .75.75v2.5h2.499', { 'aria-haspopup': 'menu' });
  const emoji = button('M210.5,405 C209.121');
  const send = button('M16.6915026,12.4744748');
  const region = div(
    { role: 'region', 'aria-label': 'Thread composer' },
    div({}, new El('span', {}, [plus])),
    div({}, div({}, textbox()), new El('span', {}, [emoji])),
    new El('span', {}, [send]),
  );
  m.bottom.append(div({}, region));
  markUi(m.main, null, m.log, null);
  check('filled-circle + button is more-actions, not record-cancel', ui(plus) === 'more-actions' && marked(m.main, 'record-cancel').length === 0, ui(plus));

  const cancel = button('M8 .5a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15zm2.78 4.72a.75.75 0 0 1 0 1.06');
  const pause = button('M8 .5a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15zM5.75 5h.5a.75.75 0 0 1 .75.75');
  const recRegion = div(
    { role: 'region', 'aria-label': 'Thread composer' },
    div({}, new El('span', {}, [cancel]), new El('span', {}, [pause])),
    div({}, div({}, textbox())),
    new El('span', {}, [send]),
  );
  region.parentElement.remove();
  m.bottom.append(div({}, recRegion));
  markUi(m.main, null, m.log, null);
  check('voice-clip X is record-cancel and circle pause is record-play', ui(cancel) === 'record-cancel' && ui(pause) === 'record-play', [ui(cancel), ui(pause)]);
}

// 3. Composer MutationObserver: ignores typing inside [role="textbox"], reacts to icon swap and reply bar insert.
{
  FakeMutationObserver.instances.length = 0;
  const rafQueue = [];
  const win = { __fmessDebug: true };
  const c = chat();
  const box = composer();
  const holder = div({}, box.region);
  c.bottom.append(holder);
  const root = div({}, c.main);
  const marker = makeMarker({
    root,
    win,
    themeActive: true,
    MutationObserverCtor: FakeMutationObserver,
    requestAnimationFrameFn: (cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    },
  });

  marker.markUi(c.main, null, c.log, null);
  const composerObs = FakeMutationObserver.instances.find((o) =>
    o.targets.some((t) => t.target === box.region),
  );
  check('composer observer attached to composer', Boolean(composerObs));
  const runsAfterInit = win.__fmessPerfStats.themeMarkRuns;

  // Typing inside [role="textbox"] must NOT schedule a composer rescan.
  const textSpan = new El('span', {});
  box.box.append(textSpan);
  composerObs.fire([{ type: 'childList', target: box.box }]);
  composerObs.fire([{ type: 'childList', target: textSpan }]);
  check('typing inside textbox schedules 0 rAF rescans', rafQueue.length === 0, rafQueue.length);

  // Swapping the trailing SVG path d attribute from like -> send schedules 1 coalesced rAF and updates marks.
  const pathEl = box.like.querySelector('svg path');
  pathEl.setAttribute('d', 'M16.6915026,12.4744748');
  composerObs.fire([{ type: 'attributes', attributeName: 'd', target: pathEl }]);
  composerObs.fire([{ type: 'attributes', attributeName: 'd', target: pathEl }]);
  check('icon swap coalesces into 1 rAF', rafQueue.length === 1, rafQueue.length);
  while (rafQueue.length) rafQueue.shift()(16);
  check('icon swap updates like -> send', ui(box.like) === 'send' && win.__fmessPerfStats.themeMarkRuns === runsAfterInit + 1, [ui(box.like), win.__fmessPerfStats.themeMarkRuns, runsAfterInit]);

  // Inserting a reply bar as previousElementSibling triggers parent observer and marks reply.
  const title = div({}, new El('h3', {}, [new El('span')]));
  const quote = div({}, new El('span', {}, [div({})]));
  const text = div({}, title, quote);
  const bar = div({}, text, button('M9'));
  holder.children.unshift(bar);
  bar.parentElement = holder;
  composerObs.fire([{ type: 'childList', target: holder }]);
  while (rafQueue.length) rafQueue.shift()(32);
  check('reply bar insert triggers observer and marks reply', ui(bar) === 'composer-bar' && ui(text) === 'reply-text', [ui(bar), ui(text)]);
}

// 4. Debug perfStats behavior (off vs on, idempotent, markRemoves).
{
  const offWin = { __fmessDebug: false };
  const offChat = chat();
  offChat.bottom.append(div({}, composer().region));
  const offMarker = makeMarker({ root: div({}, offChat.main), win: offWin, themeActive: true });
  offMarker.markUi(offChat.main, null, offChat.log, null);
  check('debug off: __fmessPerfStats is not initialized', offWin.__fmessPerfStats === undefined, offWin.__fmessPerfStats);

  const onWin = { __fmessDebug: true };
  const onChat = chat();
  const onComp = composer();
  onChat.bottom.append(div({}, onComp.region));
  const onMarker = makeMarker({ root: div({}, onChat.main), win: onWin, themeActive: true });
  onMarker.markUi(onChat.main, null, onChat.log, null);
  const firstWrites = onWin.__fmessPerfStats?.markWrites ?? 0;
  onMarker.markUi(onChat.main, null, onChat.log, null);
  const stats = onWin.__fmessPerfStats;
  check(
    'debug on: __fmessPerfStats counts runs, writes, geometry and stays idempotent',
    Boolean(
      stats &&
        stats.coreMarkRuns === 2 &&
        stats.themeMarkRuns > 0 &&
        stats.markWrites === firstWrites &&
        firstWrites > 0 &&
        stats.markAttempts > stats.markWrites &&
        stats.geometryReads > 0,
    ),
    stats,
  );
  onMarker.setThemeActive(false);
  check('debug on: markRemoves increments when theme marks are cleared', (onWin.__fmessPerfStats?.markRemoves ?? 0) > 0, onWin.__fmessPerfStats);
}

// 5. List search wrapper/outer marks and message action toolbar marks.
{
  const searchInput = new El('input', { type: 'search' });
  const searchLabel = new El('label', {}, [searchInput]);
  const searchWrap = div({}, searchLabel);
  const d4 = div({}, searchWrap);
  const d3 = div({}, d4);
  const d2 = div({}, d3);
  const d1 = div({}, d2);
  const grid = div({ role: 'grid' });
  const list = div({ role: 'navigation' }, d1, grid);
  const main = div({ role: 'main' });
  const marker = makeMarker({ root: div({}, list, main), themeActive: true });
  marker.markUi(main, list, null, null);
  check('list search label stamped', searchLabel.getAttribute('data-fmess-list-search') === '');
  check('list search wrap stamped', searchWrap.getAttribute('data-fmess-list-search-wrap') === '');
  check(
    'list search outer stamped on 3rd and 4th div levels only',
    d3.getAttribute('data-fmess-list-search-outer') === '' &&
      d4.getAttribute('data-fmess-list-search-outer') === '' &&
      !d2.hasAttribute('data-fmess-list-search-outer'),
    [d2.attrs, d3.attrs, d4.attrs],
  );

  // Message hover toolbar: skips quick reactions, marks known actions, leaves unknown actions unmarked.
  const withClass = (el, cls) => {
    el.classList = { contains: (c) => c === cls };
    return el;
  };
  const qrBtn = withClass(button('M13.5 10a1.5'), 'fmess-quick-reaction');
  const qrGroup = withClass(div({ role: 'group' }, qrBtn), 'fmess-quick-reactions');
  const forwardBtn = button('M4.293 3.293');
  const forwardItem = div({}, new El('span', {}, [div({}, forwardBtn)]));
  const reactBtn = button('M13.5 10a1.5');
  const reactItem = div({}, new El('span', {}, [div({}, reactBtn)]));
  const replyBtn = button('M6.497 1.035C', { 'aria-expanded': 'true' });
  const replyItem = div({}, new El('span', {}, [div({}, replyBtn)]));
  const moreBtn = button('M8.25 4a1.75');
  const moreItem = div({}, new El('span', {}, [div({}, moreBtn)]));
  const group = div({ role: 'presentation' }, qrGroup, forwardItem, reactItem, replyItem, moreItem);
  const toolbar = div({ role: 'toolbar' }, div({ role: 'presentation' }, group));
  const res = markThemeMessageActions(toolbar);
  check('action-group marked', res.group === group && ui(group) === 'action-group', ui(group));
  check('hasOpenMenu detects aria-expanded="true"', res.hasOpenMenu === true, res.hasOpenMenu);
  check('react/reply/more items and buttons marked',
    ui(reactItem) === 'action-item-react' &&
      ui(reactBtn) === 'action-react' &&
      ui(replyItem) === 'action-item-reply' &&
      ui(replyBtn) === 'action-reply' &&
      ui(moreItem) === 'action-item-more' &&
      ui(moreBtn) === 'action-more',
    [ui(reactItem), ui(reactBtn), ui(replyItem), ui(replyBtn), ui(moreItem), ui(moreBtn)],
  );
  check('unknown forward action and quick reactions left unmarked',
    !ui(forwardItem) && !ui(forwardBtn) && !ui(qrGroup) && !ui(qrBtn),
    [ui(forwardItem), ui(forwardBtn), ui(qrGroup), ui(qrBtn)],
  );
  // Replacing a known icon with an unknown icon clears stale marks.
  reactBtn.querySelector('svg path').setAttribute('d', 'M1 2 3 4');
  markThemeMessageActions(toolbar);
  check('replaced action icon clears stale marks', !ui(reactItem) && !ui(reactBtn), [ui(reactItem), ui(reactBtn)]);
  clearThemeMessageActions(toolbar);
  check('clearThemeMessageActions removes action marks', !ui(group) && !ui(replyItem) && !ui(moreBtn));
}

// 6. Composer & edit layout wrapper marks (WhatsApp/Zalo :has() replacements).
{
  const c = chat();
  const root = div({}, c.main);
  const attach = button('M7 4.25a1.25 1.25 0 1 1-2.5 0');
  const sticker = button('M8.305 1h-.61c-1.368');
  const gif = button('M7.695 1h.61c1.367');
  const voice = button('M8 .5A3.5 3.5 0 0 0 4.5 4');
  const attachWrap = div({}, new El('span', {}, [attach]));
  const stickerWrap = div({}, new El('span', {}, [sticker]));
  const gifWrap = div({}, new El('span', {}, [gif]));
  const voiceWrap = div({}, new El('span', {}, [voice]));
  const tools = div({}, voiceWrap, attachWrap, stickerWrap, gifWrap);
  const field = div({}, div({}, textbox()));
  const like = button('M16,9.1c');
  const likeSpan = new El('span', {}, [like]);
  const region = div({ role: 'region', 'aria-label': 'Thread composer' }, tools, field, likeSpan);
  const holder = div({}, region);
  c.bottom.append(holder);

  const marker = makeMarker({ root, themeActive: true });
  marker.markUi(c.main, null, c.log, null);
  check(
    'composer wrapper marks stamped on exact elements',
    ui(tools) === 'composer-tools' &&
      ui(field) === 'composer-field' &&
      ui(attachWrap) === 'composer-attach-wrap' &&
      ui(stickerWrap) === 'composer-sticker-wrap' &&
      ui(gifWrap) === 'composer-gif-wrap' &&
      ui(voiceWrap) === 'composer-voice-wrap' &&
      ui(likeSpan) === 'composer-like-wrap' &&
      holder.hasAttribute('data-fmess-composer-parent') &&
      !holder.hasAttribute('data-fmess-has-composer-bar'),
    [ui(tools), ui(field), ui(attachWrap), ui(stickerWrap), ui(gifWrap), ui(voiceWrap), ui(likeSpan), holder.attrs],
  );

  // Adding a composer-bar toggles data-fmess-has-composer-bar.
  const bar = div({}, div({}, new El('h3', {}, [new El('span')])), button('M9'));
  holder.children.unshift(bar);
  bar.parentElement = holder;
  marker.markUi(c.main, null, c.log, null);
  check('composer-bar sets data-fmess-has-composer-bar on parent', holder.hasAttribute('data-fmess-has-composer-bar'), holder.attrs);

  // Swapping like -> send clears composer-like-wrap while keeping composer-tools/field.
  like.querySelector('svg path').setAttribute('d', 'M16.6915026,12.4744748');
  marker.markUi(c.main, null, c.log, null);
  check('swapping like -> send clears composer-like-wrap', ui(like) === 'send' && ui(likeSpan) === null && ui(tools) === 'composer-tools', [ui(like), ui(likeSpan), ui(tools)]);

  // Deactivating theme clears all theme-only wrapper marks.
  marker.setThemeActive(false);
  check(
    'setThemeActive(false) removes composer wrapper marks',
    [tools, field, attachWrap, stickerWrap, gifWrap, voiceWrap, likeSpan].every((el) => ui(el) === null),
    [tools, field, attachWrap, stickerWrap, gifWrap, voiceWrap, likeSpan].map(ui),
  );

  // Edit mode stamps edit-cancel-wrap, edit-field-wrap, edit-emoji-wrap and clears composer-parent attrs.
  marker.setThemeActive(true);
  holder.remove();
  const edit = editBox();
  c.bottom.append(div({}, edit.panel));
  marker.markUi(c.main, null, c.log, null);
  const editCancelWrap = edit.bar.children[1];
  const editFieldWrap = edit.field.parentElement;
  const editEmojiWrap = edit.field.children[1];
  check(
    'edit mode stamps wrapper marks and clears composer-parent attrs',
    ui(editCancelWrap) === 'edit-cancel-wrap' &&
      ui(editFieldWrap) === 'edit-field-wrap' &&
      ui(editEmojiWrap) === 'edit-emoji-wrap' &&
      !holder.hasAttribute('data-fmess-composer-parent') &&
      !holder.hasAttribute('data-fmess-has-composer-bar'),
    [ui(editCancelWrap), ui(editFieldWrap), ui(editEmojiWrap), holder.attrs],
  );
  // Leaving edit mode clears edit wrapper marks.
  edit.field.children[0].remove();
  marker.markUi(c.main, null, c.log, null);
  check(
    'leaving edit mode clears edit wrapper marks',
    ui(editCancelWrap) === null && ui(editFieldWrap) === null && ui(editEmojiWrap) === null,
  );

  // More-actions button stamps composer-more-wrap.
  const plus = button('M8 .5a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15zM8.001 4a.75.75 0 0 1 .75.75v2.5h2.499');
  const plusWrap = div({}, new El('span', {}, [plus]));
  const plusRegion = div({ role: 'region', 'aria-label': 'Thread composer' }, div({}, plusWrap), div({}, textbox()));
  c.bottom.append(div({}, plusRegion));
  marker.markUi(c.main, null, c.log, null);
  check('more-actions stamps composer-more-wrap', ui(plus) === 'more-actions' && ui(plusWrap) === 'composer-more-wrap', [ui(plus), ui(plusWrap)]);
}

console.log(results.join('\n'));
if (results.some((line) => line.startsWith('FAIL'))) process.exit(1);
