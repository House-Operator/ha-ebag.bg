/* A row that is removed by dragging it to the left. */

import { SWIPE_MIN_PX, SWIPE_START_PX } from "../lib/constants.js";
import { el } from "./dom.js";

/* Wraps a line so dragging it to the left far enough removes it.
 *
 * Touch screens use touch events, which iOS handles reliably (it cancels pointer events
 * as soon as it decides to scroll, which ended every swipe there); the mouse uses pointer
 * events. Both feed the same three steps. `app._working` blocks it during a change. */
export function swipeRow(app, content, onRemove) {
  const background = el("div", { class: "swipe-bg", textContent: "Remove" });
  const front = el("div", { class: "swipe-fg" }, content);
  let startX = 0;
  let startY = 0;
  let offset = 0;
  let tracking = false;
  let axis = null;

  const begin = (target, x, y) => {
    if (app._working || target?.closest?.("input,button")) return false;
    tracking = true;
    axis = null;
    offset = 0;
    startX = x;
    startY = y;
    return true;
  };
  /* Follows the finger; returns true while the drag is a horizontal swipe. */
  const move = (x, y) => {
    if (!tracking) return false;
    const dx = x - startX;
    const dy = y - startY;
    if (axis === null && (Math.abs(dx) > SWIPE_START_PX || Math.abs(dy) > SWIPE_START_PX)) {
      axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
      if (axis === "x") front.classList.add("dragging");
      else tracking = false; // a vertical drag is the page scrolling
    }
    if (axis !== "x") return false;
    offset = Math.min(0, dx);
    front.style.transform = `translateX(${offset}px)`;
    return true;
  };
  const finish = () => {
    const swiped = axis === "x";
    tracking = false;
    axis = null;
    if (!swiped) return;
    front.classList.remove("dragging");
    if (offset < -Math.max(SWIPE_MIN_PX, front.offsetWidth * 0.35)) {
      front.style.transform = "translateX(-110%)";
      setTimeout(onRemove, 180);
    } else {
      front.style.transform = "";
    }
  };

  // Touch.
  front.addEventListener("touchstart", (ev) => {
    const touch = ev.touches[0];
    begin(ev.target, touch.clientX, touch.clientY);
  }, { passive: true });
  front.addEventListener("touchmove", (ev) => {
    const touch = ev.touches[0];
    // Stop the page from scrolling sideways or bouncing while the line is dragged.
    if (move(touch.clientX, touch.clientY) && ev.cancelable) ev.preventDefault();
  }, { passive: false });
  front.addEventListener("touchend", finish);
  front.addEventListener("touchcancel", finish);

  // Mouse (touch also sends pointer events; those are left to the touch handlers).
  front.addEventListener("pointerdown", (ev) => {
    if (ev.pointerType === "mouse") begin(ev.target, ev.clientX, ev.clientY);
  });
  front.addEventListener("pointermove", (ev) => {
    if (ev.pointerType === "mouse" && move(ev.clientX, ev.clientY)) front.setPointerCapture?.(ev.pointerId);
  });
  front.addEventListener("pointerup", (ev) => ev.pointerType === "mouse" && finish());
  front.addEventListener("pointercancel", (ev) => ev.pointerType === "mouse" && finish());
  return el("div", { class: "swipe" }, background, front);
}
