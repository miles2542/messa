import type { FMessSettings } from '../globals.ts';
import type { Runtime } from '../runtime.ts';
import { ATTR_CHATS, ATTR_UNCHECKED } from '../theme/contract.ts';

export interface SelectionHandle {
  setSpellCheck: (on: boolean) => void;
}

const FIELDS = 'input, textarea, [contenteditable="true"]';
const REPLY_LABEL = /(?:^|\s|\b)(?:reply|trả lời|répondre|responder|antworten|rispondi|ответить)|返信|답장|回复|回覆/i;

export function installSelection(rt: Runtime, settings: FMessSettings): SelectionHandle {
  const { win, doc } = rt;

  const selectStyle = doc.createElement('style');
  selectStyle.textContent = `
    html[${ATTR_CHATS}] body,
    html[${ATTR_CHATS}] body * { -webkit-user-select: none !important; user-select: none !important; }
    html[${ATTR_CHATS}] :is([role="main"], [role="dialog"]) [dir="auto"],
    html[${ATTR_CHATS}] :is([role="main"], [role="dialog"]) [dir="auto"] *,
    html[${ATTR_CHATS}] :is(input, textarea, [contenteditable="true"], [contenteditable="true"] *) {
      -webkit-user-select: text !important;
      user-select: text !important;
    }
  `;
  rt.withRoot((root) => root.append(selectStyle));

  doc.addEventListener(
    'keydown',
    (event) => {
      if (event.code !== 'KeyA' || !event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (!doc.documentElement.hasAttribute(ATTR_CHATS)) return;
      if (event.target instanceof Element && event.target.closest(FIELDS)) return;
      event.preventDefault();
    },
    true,
  );

  let spellCheck = settings.spellCheck !== false;
  const uncheck = (field: Element | null | undefined): void => {
    const htmlField = field as HTMLElement | null | undefined;
    if (!htmlField?.spellcheck) return;
    htmlField.spellcheck = false;
    htmlField.setAttribute(ATTR_UNCHECKED, '');
  };

  doc.addEventListener(
    'focusin',
    (event) => {
      if (!spellCheck && event.target instanceof Element) uncheck(event.target.closest(FIELDS));
    },
    true,
  );

  const setSpellCheck = (on: boolean): void => {
    spellCheck = on;
    if (!on) {
      uncheck(doc.activeElement?.closest?.(FIELDS));
      return;
    }
    for (const field of doc.querySelectorAll<HTMLElement>(`[${ATTR_UNCHECKED}]`)) {
      field.removeAttribute(ATTR_UNCHECKED);
      field.spellcheck = true;
    }
  };

  const repasted = new WeakSet<Event>();
  const onlyItsAddress = (data: DataTransfer): boolean => {
    const text = data.getData('text/plain').trim();
    const html = data.getData('text/html');
    if (!text && !html) return false;
    if (text && !/^(https?|blob|data):\S+$/.test(text)) return false;
    if (!html) return true;
    const body = new DOMParser().parseFromString(html, 'text/html').body;
    return !body.textContent?.trim() && body.querySelector('img') !== null;
  };

  doc.addEventListener(
    'paste',
    (event) => {
      const data = event.clipboardData;
      if (
        repasted.has(event) ||
        !data?.files.length ||
        !(event.target instanceof Element) ||
        !event.target.closest(FIELDS)
      ) {
        return;
      }
      if (![...data.files].every((file) => file.type.startsWith('image/')) || !onlyItsAddress(data)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const pictures = new DataTransfer();
      for (const file of data.files) pictures.items.add(file);
      const again = new ClipboardEvent('paste', { clipboardData: pictures, bubbles: true, cancelable: true });
      repasted.add(again);
      event.target.dispatchEvent(again);
    },
    true,
  );

  const isReactButton = (button: Element): boolean => {
    if (!(button instanceof Element) || button.getAttribute('role') !== 'button') return false;
    const paths = [...button.querySelectorAll('svg path')].map((p) => p.getAttribute('d') ?? '');
    if (paths.some((d) => /^M13\.5 10a1\.5|^M10 \.5a9\.5|^M111 203a9\.5/i.test(d))) return true;
    return /react|cảm xúc/i.test(button.getAttribute('aria-label') ?? '');
  };

  const isReplyButton = (button: Element): boolean => {
    if (!(button instanceof Element) || button.getAttribute('role') !== 'button') return false;
    if (button.getAttribute('aria-haspopup') === 'menu' || isReactButton(button)) return false;
    const paths = [...button.querySelectorAll('svg path')].map((p) => p.getAttribute('d') ?? '');
    return (
      paths.some((d) => /^M6\.497 1\.035|^m101 936\.5c/i.test(d)) ||
      REPLY_LABEL.test(button.getAttribute('aria-label') ?? '')
    );
  };

  const isMoreIconButton = (button: Element): boolean => {
    if (!(button instanceof Element) || button.getAttribute('role') !== 'button') return false;
    if (isReactButton(button) || isReplyButton(button)) return false;
    const paths = [...button.querySelectorAll('svg path')].map((p) => p.getAttribute('d') ?? '');
    return paths.some((d) => /^M8\.25 4a1\.75|^M456[,\s]410/i.test(d));
  };

  const toolbarButtons = (row: Element): HTMLElement[] => [
    ...row.querySelectorAll<HTMLElement>('[role="toolbar"] [role="button"]:not(.fmess-quick-reaction)'),
  ];

  const findReplyButton = (row: Element): HTMLElement | null => toolbarButtons(row).find(isReplyButton) ?? null;

  const findMoreButton = (row: Element): HTMLElement | null => {
    const buttons = toolbarButtons(row);
    if (buttons.length < 2) return null;
    return (
      buttons.find(isMoreIconButton) ??
      buttons.find((b) => b.getAttribute('aria-haspopup') === 'menu' && !isReactButton(b) && !isReplyButton(b)) ??
      null
    );
  };

  const isVisibleEl = (el: Element | null | undefined): boolean => {
    const r = el?.getBoundingClientRect?.();
    return Boolean(r && r.width > 0 && r.height > 0);
  };

  const findMenuReplyItem = (ignoredMenus: Set<Element>): HTMLElement | null => {
    for (const menu of doc.querySelectorAll('[role="menu"]:not([data-fmess-ui="reactions"])')) {
      if (ignoredMenus.has(menu) || !isVisibleEl(menu)) continue;
      for (const item of menu.querySelectorAll<HTMLElement>('[role="menuitem"]')) {
        if (!isVisibleEl(item)) continue;
        const label = `${item.getAttribute('aria-label') ?? ''} ${item.textContent ?? ''}`.trim();
        if (REPLY_LABEL.test(label)) return item;
      }
    }
    return null;
  };

  const hasNewVisibleMenu = (ignoredMenus: Set<Element>): boolean =>
    [...doc.querySelectorAll('[role="menu"]:not([data-fmess-ui="reactions"])')].some(
      (menu) => !ignoredMenus.has(menu) && isVisibleEl(menu) && Boolean(menu.querySelector('[role="menuitem"]')),
    );

  const waitForInRow = <T>(root: Node, check: () => T | undefined, ms = 400): Promise<T | undefined> =>
    new Promise((resolve) => {
      const immediate = check();
      if (immediate !== undefined) return resolve(immediate);
      let timer: ReturnType<typeof rt.setTimeout> | undefined;
      let observer: MutationObserver | null = null;
      if (typeof MutationObserver !== 'undefined') {
        observer = new MutationObserver(() => {
          const found = check();
          if (found !== undefined) {
            rt.clearTimeout(timer);
            observer?.disconnect();
            resolve(found);
          }
        });
        observer.observe(root, { childList: true, subtree: true });
      }
      timer = rt.setTimeout(() => {
        observer?.disconnect();
        resolve(check());
      }, ms);
    });

  const findMessageRow = (target: EventTarget | null): Element | null => {
    if (!(target instanceof Element) || !target.closest('[role="main"]')) return null;
    if (
      target.closest(
        '[data-fmess-ui="composer"], [data-fmess-ui="composer-bar"], [data-fmess-ui="details"], [data-fmess-ui="chat-header"], [role="navigation"]',
      )
    ) {
      return null;
    }
    const row = target.closest('[data-scope="messages_table"], [role="log"] [role="article"], [role="row"]');
    if (!row || row.matches('[data-scope="date_break"]') || row.querySelector('[data-scope="date_break"]')) return null;
    if (!row.matches('[data-message-id]') && !row.querySelector('[data-message-id]')) return null;
    return row;
  };

  const isContentTarget = (target: EventTarget | null): boolean =>
    target instanceof Element &&
    Boolean(
      target.closest(
        'a[href], button, [role="button"], [role="slider"], [role="progressbar"], img, [role="img"], video, audio, canvas, svg, blockquote, [role="toolbar"], [dir="auto"], [data-scope="date_break"], input, textarea, [contenteditable="true"]',
      ),
    );

  const isRowChrome = (el: Element, rect: DOMRect, row: Element, rowRect: DOMRect): boolean => {
    if (el.closest('[role="toolbar"]')) return true;
    const btn = el.closest('[role="button"], button');
    if (btn && btn !== row) {
      const btnRect = btn.getBoundingClientRect();
      if (btnRect.width > 0 && btnRect.height > 0) {
        if (rect.height > btnRect.height * 2 || rect.width > btnRect.width * 2) return true;
        if (btnRect.width <= 36 && btnRect.height <= 36 && rowRect.right - btnRect.right <= 32) return true;
      }
    }
    const tag = el.tagName?.toUpperCase?.() ?? '';
    if (tag === 'IMG' && rect.width <= 20 && rect.height <= 20 && !el.closest('[dir="auto"]')) return true;
    if (tag === 'SVG' && rect.width < 28 && rect.height < 28) return true;
    return false;
  };

  const isEmptySpaceClick = (row: Element, x: number, y: number): boolean => {
    const rowRect = row.getBoundingClientRect();
    if (y < rowRect.top || y > rowRect.bottom || x < rowRect.left || x > rowRect.right) return false;
    const interactive = row.querySelectorAll('[role="button"], [role="toolbar"], [role="slider"], [role="progressbar"]');
    for (const el of interactive) {
      const rect = el.getBoundingClientRect();
      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return false;
    }
    const messageTargets = (row.matches('[data-message-id]') ? [row] : []).concat([
      ...row.querySelectorAll(
        '[data-message-id], [dir="auto"], blockquote, img, [role="img"], video, audio, canvas, svg, [role="slider"], [role="progressbar"], a[href]',
      ),
    ]);
    const contentRects: DOMRect[] = [];
    for (const el of messageTargets) {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && rect.width < rowRect.width * 0.95 && !isRowChrome(el, rect, row, rowRect)) {
        contentRects.push(rect);
      }
    }
    if (!contentRects.length) return false;
    for (const rect of contentRects) {
      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return false;
    }
    let contentLeft = Infinity;
    let contentRight = -Infinity;
    for (const rect of contentRects) {
      if (rect.left < contentLeft) contentLeft = rect.left;
      if (rect.right > contentRight) contentRight = rect.right;
    }
    const rowMid = (rowRect.left + rowRect.right) / 2;
    const contentMid = (contentLeft + contentRight) / 2;
    return contentMid > rowMid ? x < contentLeft : x > contentRight;
  };

  let replyInFlight = false;
  const triggerReply = async (row: Element): Promise<boolean> => {
    if (replyInFlight) return false;
    replyInFlight = true;
    try {
      const focusComposer = () =>
        row.closest('[role="main"]')?.querySelector<HTMLElement>('[role="textbox"][contenteditable="true"]')?.focus();
      if (!toolbarButtons(row).length) {
        const target = row.querySelector('[data-message-id]') ?? row;
        if (typeof MouseEvent !== 'undefined') {
          target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true, view: win }));
          target.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false, cancelable: true, view: win }));
        } else {
          target.dispatchEvent(new Event('mouseover'));
        }
        await waitForInRow(row, () => (toolbarButtons(row).length > 0 ? true : undefined), 400);
      }
      const direct = findReplyButton(row);
      if (direct) {
        direct.click();
        focusComposer();
        return true;
      }
      const more = findMoreButton(row);
      if (!more) return false;
      const existingMenus = new Set(
        [...doc.querySelectorAll('[role="menu"]:not([data-fmess-ui="reactions"])')].filter(isVisibleEl),
      );
      more.click();
      const menuRoot = doc.body ?? doc.documentElement;
      const item = await waitForInRow<HTMLElement | null>(
        menuRoot,
        () => findMenuReplyItem(existingMenus) ?? (hasNewVisibleMenu(existingMenus) ? null : undefined),
        400,
      );
      if (item) {
        item.click();
        focusComposer();
        return true;
      }
      if (hasNewVisibleMenu(existingMenus)) {
        doc.dispatchEvent(
          typeof KeyboardEvent !== 'undefined'
            ? new KeyboardEvent('keydown', {
                key: 'Escape',
                code: 'Escape',
                keyCode: 27,
                which: 27,
                bubbles: true,
                cancelable: true,
              })
            : new Event('keydown'),
        );
      }
      return false;
    } finally {
      replyInFlight = false;
    }
  };

  doc.addEventListener(
    'dblclick',
    (event) => {
      if (!doc.documentElement.hasAttribute(ATTR_CHATS)) return;
      if (isContentTarget(event.target)) return;
      const row = findMessageRow(event.target);
      if (!row || !isEmptySpaceClick(row, event.clientX, event.clientY)) return;
      event.preventDefault();
      win.getSelection?.()?.removeAllRanges?.();
      triggerReply(row).catch(() => {});
    },
    true,
  );

  return { setSpellCheck };
}
