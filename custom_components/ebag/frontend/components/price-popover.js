/* The price history of a product, shown from its picture: hovering the picture with a mouse
 * shows a small popover next to it; clicking or tapping it, or pressing Enter on it, opens
 * the history in a dialog that stays until it is closed. Touch screens have no hover, so a
 * tap is how they get it. */

import { el } from "./dom.js";
import { priceChart } from "./price-chart.js";

const HOVER_DELAY_MS = 300;
const POPOVER_WIDTH = 340;
const POPOVER_HEIGHT = 420; // room to keep on screen; the popover scrolls if it is taller

/* Makes a product picture open its price history. `product` is {productId, name}. */
export function attachPriceHistory(app, box, product) {
  box.classList.add("has-prices");
  box.tabIndex = 0;
  box.setAttribute("role", "button");
  box.setAttribute("aria-haspopup", "dialog");
  box.setAttribute("aria-label", `Price history of ${product.name || product.productId}`);
  box.dataset.priceProduct = String(product.productId);
  let timer = null;
  box.addEventListener("pointerenter", (event) => {
    if (event.pointerType !== "mouse") return; // a finger has no hover: it taps
    clearTimeout(timer);
    timer = setTimeout(() => app._showPrices(product, { pinned: false, anchor: box }), HOVER_DELAY_MS);
  });
  box.addEventListener("pointerleave", () => clearTimeout(timer));
  box.addEventListener("click", () => {
    clearTimeout(timer);
    app._showPrices(product, { pinned: true, anchor: box });
  });
  box.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    app._showPrices(product, { pinned: true, anchor: box });
  });
  return box;
}

function body(app, state) {
  const entry = app._priceEntry(state.productId);
  if (!entry || entry.status === "loading") return el("div", { class: "hint", role: "status", textContent: "Loading the prices…" });
  if (entry.status === "error") {
    return el("div", {},
      el("div", { class: "status error", role: "alert", textContent: `The prices could not be loaded: ${entry.error}` }),
      app._button("Try again", () => app._loadPrices(state.productId, true), "", true)
    );
  }
  return priceChart(entry.points);
}

/* The popover or dialog for the product whose history is open, or null. */
export function pricePopover(app) {
  const state = app._prices;
  if (!state) return null;
  const card = el("section", {
    class: `price-pop ${state.pinned ? "pinned" : "hover"}`,
    role: "dialog",
    aria: { label: `Price history of ${state.name || state.productId}` },
  },
    el("div", { class: "price-head" },
      el("h2", { textContent: state.name || `Product ${state.productId}` }),
      ...(state.pinned ? [app._button("Close", () => app._closePrices(), "", true)] : [])
    ),
    el("div", { class: "hint", textContent: "Prices paid in the orders of every account, and prices seen at eBag." }),
    body(app, state)
  );
  const close = card.querySelector("button");
  if (close) close.id = "ebag-price-close";
  if (state.pinned) {
    const backdrop = el("div", { class: "price-backdrop" }, card);
    backdrop.addEventListener("pointerdown", (event) => {
      if (event.target === backdrop) app._closePrices();
    });
    return backdrop;
  }
  // Beside the picture when there is room, otherwise on the other side; kept on the screen.
  const { rect } = state;
  const room = window.innerWidth;
  const left = rect.right + POPOVER_WIDTH + 12 < room ? rect.right - 4 : Math.max(8, rect.left - POPOVER_WIDTH + 4);
  const top = Math.max(8, Math.min(rect.top, window.innerHeight - POPOVER_HEIGHT));
  card.style.left = `${Math.min(left, Math.max(8, room - POPOVER_WIDTH - 8))}px`;
  card.style.top = `${top}px`;
  return card;
}
