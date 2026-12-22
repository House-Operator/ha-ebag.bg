/* The size of the price history popup. The person can drag its corner (mouse, or a pen) or use
 * the Bigger / Smaller button (a finger has no corner to drag). The size is kept in the browser
 * so the next history opens as large. Plain functions; storage failures are ignored. */

const KEY = "ebag.priceHistorySize";

export const MIN = { w: 280, h: 200 };
export const LARGE = { w: 680, h: 760 };

/* A size that is a pair of sensible numbers, kept inside the screen; otherwise null. */
export function cleanSize(size, screen = { w: 4000, h: 4000 }) {
  const w = Number(size?.w);
  const h = Number(size?.h);
  if (!Number.isFinite(w) || !Number.isFinite(h)) return null;
  return {
    w: Math.round(Math.min(Math.max(w, MIN.w), Math.max(MIN.w, screen.w - 16))),
    h: Math.round(Math.min(Math.max(h, MIN.h), Math.max(MIN.h, screen.h - 16))),
  };
}

/* The size the Bigger button gives: large, but never more than the screen. */
export function largeSize(screen) {
  return cleanSize(LARGE, screen);
}

/* True when the popup is as large as the Bigger button makes it (or larger). */
export function isLarge(size, screen) {
  const large = largeSize(screen);
  return Boolean(size) && size.w >= large.w && size.h >= large.h;
}

/* What the Bigger / Smaller button does next: the large size, or back to the default (null). */
export function toggled(size, screen) {
  return isLarge(size, screen) ? null : largeSize(screen);
}

export function readPriceSize(storage) {
  try {
    return cleanSize(JSON.parse((storage ?? globalThis.localStorage).getItem(KEY)));
  } catch {
    return null;
  }
}

export function writePriceSize(size, storage) {
  try {
    const store = storage ?? globalThis.localStorage;
    if (size) store.setItem(KEY, JSON.stringify(size));
    else store.removeItem(KEY);
  } catch {
    /* private mode or no storage: the size just is not kept */
  }
}
