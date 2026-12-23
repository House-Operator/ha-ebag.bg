/* Keeps the page where the person scrolled it when the panel draws itself again.
 *
 * The panel is drawn again from scratch on every change (a price arriving, a picture, a
 * timer). While that happens the page is for a moment nothing but the style element, so the
 * browser, which keeps the scroll position inside what is there, moves whatever scrolls to
 * the top, and it stays there when the page is full again. So the positions are noted before
 * and put back after.
 */

/* The scroll position of every ancestor of `start` (through shadow roots up to the page), and
 * of the scrolling boxes of the panel itself, in order. Only those that are scrolled. */
export function saveScroll(start, root, innerSelector) {
  const outer = [];
  for (let node = start; node; node = node.parentNode ?? node.host ?? null) {
    if (node.nodeType === 1 && node.scrollTop > 0) outer.push([node, node.scrollTop]);
  }
  const page = start.ownerDocument?.scrollingElement;
  if (page && page.scrollTop > 0 && !outer.some(([node]) => node === page)) outer.push([page, page.scrollTop]);
  const inner = [...root.querySelectorAll(innerSelector)].map((node) => node.scrollTop);
  return { outer, inner };
}

/* Puts the positions back: the same ancestors, and the same scrolling boxes in the same order. */
export function restoreScroll(saved, root, innerSelector) {
  for (const [node, top] of saved.outer) node.scrollTop = top;
  const boxes = [...root.querySelectorAll(innerSelector)];
  saved.inner.forEach((top, index) => {
    if (top > 0 && boxes[index]) boxes[index].scrollTop = top;
  });
}
