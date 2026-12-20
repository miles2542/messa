import type { Runtime } from '../runtime.ts';
import { ATTR_LIST_PANE, ATTR_RESIZING } from '../theme/contract.ts';

export interface ContextMenuDeps {
  onChatsPage: () => boolean;
}

export function installContextMenu(rt: Runtime, deps: ContextMenuDeps): void {
  const { win, doc } = rt;
  let activeContextTarget: Element | null = null;
  let isInvoking = false;
  let selectedBeforeRightClick = false;

  doc.addEventListener(
    'mousedown',
    (event) => {
      if (event.button === 2 || (event.button === 0 && event.ctrlKey)) {
        selectedBeforeRightClick = Boolean(win.getSelection()?.toString()?.trim());
      }
    },
    { capture: true, passive: true },
  );

  const isContextMenuOpen = (): boolean =>
    [...doc.querySelectorAll<HTMLElement>('[role="menu"]:not([data-fmess-ui="reactions"])')].some(
      (menu) => menu.offsetWidth > 0 || menu.getBoundingClientRect?.().width > 0,
    );

  const dismissContextMenu = (): void => {
    doc.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        code: 'Escape',
        keyCode: 27,
        which: 27,
        bubbles: true,
        cancelable: true,
      }),
    );
  };

  const threadMenuButton = (row: Element): HTMLElement | null =>
    row.querySelector<HTMLElement>('[role="button"][aria-haspopup="menu"]');

  const messageMoreButton = (row: Element): HTMLElement | null => {
    const buttons = [...row.querySelectorAll<HTMLElement>('[role="toolbar"] [role="button"]')];
    return (
      buttons.find((btn) => {
        if (btn.getAttribute('aria-haspopup') === 'menu') return true;
        const path = btn.querySelector('svg path')?.getAttribute('d') ?? '';
        return /^M456[,\s]410/i.test(path);
      }) ?? (buttons.length >= 2 ? (buttons.at(-1) ?? null) : null)
    );
  };

  const waitForMessageMoreButton = (row: Element, ms = 200): Promise<HTMLElement | null> =>
    new Promise((resolve) => {
      let btn = messageMoreButton(row);
      if (btn) return resolve(btn);
      row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true, view: win }));
      row.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false, cancelable: true, view: win }));
      const start = Date.now();
      const step = () => {
        btn = messageMoreButton(row);
        if (btn) return resolve(btn);
        if (Date.now() - start >= ms) return resolve(null);
        rt.setTimeout(step, 20);
      };
      rt.setTimeout(step, 20);
    });

  const invokeMenuButton = (btn: HTMLElement): void => {
    isInvoking = true;
    try {
      btn.click();
    } finally {
      isInvoking = false;
    }
  };

  doc.addEventListener(
    'contextmenu',
    (event) => {
      if (!deps.onChatsPage() || doc.documentElement.hasAttribute(ATTR_RESIZING)) return;
      if (!(event.target instanceof Element)) return;
      if (event.target.closest('input, textarea, [contenteditable="true"]')) return;
      if (selectedBeforeRightClick) return;

      const threadRow = event.target.closest(`[${ATTR_LIST_PANE}] [role="row"], [role="navigation"] [role="grid"] [role="row"]`);
      if (threadRow) {
        if (activeContextTarget === threadRow && isContextMenuOpen()) {
          activeContextTarget = null;
          dismissContextMenu();
          return;
        }
        const btn = threadMenuButton(threadRow);
        if (btn) {
          event.preventDefault();
          activeContextTarget = threadRow;
          invokeMenuButton(btn);
          return;
        }
      }

      if (event.target.closest('a[href], img, video, svg image')) return;
      const messageRow = event.target.closest('[role="main"] [data-scope="messages_table"], [role="main"] [data-message-id]');
      if (
        messageRow &&
        !event.target.closest(
          '[data-scope="date_break"], [data-fmess-ui="composer"], [data-fmess-ui="chat-header"], [data-fmess-ui="details"]',
        )
      ) {
        if (activeContextTarget === messageRow && isContextMenuOpen()) {
          activeContextTarget = null;
          dismissContextMenu();
          return;
        }
        event.preventDefault();
        win.getSelection()?.removeAllRanges();
        activeContextTarget = messageRow;
        waitForMessageMoreButton(messageRow).then((btn) => {
          if (btn) invokeMenuButton(btn);
          else if (activeContextTarget === messageRow) activeContextTarget = null;
        });
      }
    },
    true,
  );

  doc.addEventListener(
    'click',
    (event) => {
      if (!isInvoking && event.isTrusted !== false) activeContextTarget = null;
    },
    { capture: true, passive: true },
  );
  doc.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Escape') activeContextTarget = null;
    },
    { capture: true, passive: true },
  );
  win.addEventListener(
    'popstate',
    () => {
      activeContextTarget = null;
    },
    { passive: true },
  );
}
