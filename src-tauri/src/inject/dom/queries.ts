import { ATTR_LIST_PANE, ATTR_SIDEBAR_COLLAPSED } from '../theme/contract.ts';

export const isVisible = (el: Element | null | undefined): el is Element => {
  if (!el) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
};

export const chatLinks = (doc: Document = document): HTMLAnchorElement[] => {
  const collapsed = doc.documentElement?.hasAttribute?.(ATTR_SIDEBAR_COLLAPSED) ?? false;
  return [...doc.querySelectorAll<HTMLAnchorElement>('[role="grid"] [role="row"] a[href*="/messages/"]')].filter(
    (el) => (collapsed && el.isConnected && Boolean(el.closest?.(`[${ATTR_LIST_PANE}]`))) || isVisible(el),
  );
};

export const findComposerTextbox = (doc: Document = document): HTMLElement | null => {
  const boxes = doc.querySelectorAll<HTMLElement>('[role="main"] [contenteditable="true"][role="textbox"]');
  for (const box of boxes) {
    if (!box.closest?.('[role="log"]')) return box;
  }
  return null;
};

export const fieldWithCursor = (doc: Document = document): Element | null =>
  doc.activeElement?.closest?.('input, textarea, [contenteditable="true"]') ?? null;

export const onChatsPage = (loc: Location = location): boolean =>
  /^\/(messages|messenger_media)(\/|$)/.test(loc.pathname);
