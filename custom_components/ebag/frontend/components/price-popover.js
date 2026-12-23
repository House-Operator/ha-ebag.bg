/* The price history of a product, shown from its picture: hovering the picture with a mouse
 * shows a small popover next to it; clicking or tapping it, or pressing Enter on it, opens
 * the history in a dialog that stays until it is closed. Touch screens have no hover, so a
 * tap is how they get it. */

import { el } from "./dom.js";
import { cleanSize, isLarge, toggled } from "../lib/price-size.js";
import { priceChart } from "./price-chart.js";
import { spendBody, spendHint } from "./spend-chart.js";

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

/* Dragging the corner changes the size of the card without a new drawing; the size it ends at is
 * kept. Only while a pointer is held down on the card, so that content arriving (the chart
 * replacing "Loading") does not count as the person's choice. Browsers without
 * ResizeObserver (and the tests) just have the Bigger / Smaller button. */
function keepDraggedSize(app, card) {
  if (typeof ResizeObserver !== "function") return;
  let held = false;
  let first = true;
  card.addEventListener("pointerdown", () => {
    held = true;
    const release = () => {
      held = false;
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
    };
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
  });
  const watcher = new ResizeObserver(() => {
    if (first) {
      first = false;
      return;
    }
    if (!held) return;
    const size = cleanSize({ w: card.offsetWidth, h: card.offsetHeight }, { w: window.innerWidth, h: window.innerHeight });
    if (size) app._setPriceSize(size);
  });
  watcher.observe(card);
  app._priceWatcher?.disconnect();
  app._priceWatcher = watcher;
}

/* A card of the popup kind: a title, a hint and `content`. A pinned one has the Bigger /
 * Smaller and Close buttons, can be resized, and goes in a backdrop. It is what the price
 * history and the spending graph are shown in. */
function popupCard(app, { pinned, label, title, hint, content, close }) {
  const screen = { w: window.innerWidth, h: window.innerHeight };
  const size = cleanSize(app._priceSize, screen);
  const card = el("section", { class: `price-pop ${pinned ? "pinned" : "hover"}`, role: "dialog", aria: { label } },
    el("div", { class: "price-head" },
      el("h2", { textContent: title }),
      ...(pinned
        ? [
            app._button(isLarge(size, screen) ? "Smaller" : "Bigger", () => app._setPriceSize(toggled(size, screen), { render: true }), "price-size", true),
            app._button("Close", close, "", true),
          ]
        : [])
    ),
    el("div", { class: "hint", textContent: hint }),
    content
  );
  if (pinned) {
    const buttons = card.querySelectorAll(".price-head button");
    buttons[0].id = "ebag-price-size"; // so that the focus stays on it when it redraws
    buttons[1].id = "ebag-price-close";
  }
  if (size) {
    card.style.setProperty("--pop-w", `${size.w}px`);
    card.style.setProperty("--pop-h", `${size.h}px`);
    card.classList.add("sized");
  }
  keepDraggedSize(app, card);
  return { card, size };
}

function backdropOf(card, close) {
  const backdrop = el("div", { class: "price-backdrop" }, card);
  backdrop.addEventListener("pointerdown", (event) => {
    if (event.target === backdrop) close();
  });
  return backdrop;
}

/* The popover or dialog for the product whose history is open (or the spending graph), or null. */
export function pricePopover(app) {
  const state = app._prices;
  if (!state) {
    if (!app._spendOpen) return null;
    const close = () => app._closeSpend();
    const { card } = popupCard(app, {
      pinned: true,
      label: "Spending per month",
      title: "Spending per month",
      hint: spendHint(app._spend),
      content: spendBody(app),
      close,
    });
    return backdropOf(card, close);
  }
  const { card, size } = popupCard(app, {
    pinned: state.pinned,
    label: `Price history of ${state.name || state.productId}`,
    title: state.name || `Product ${state.productId}`,
    hint: "Prices paid in the orders of every account, and prices seen at eBag.",
    content: body(app, state),
    close: () => app._closePrices(),
  });
  if (state.pinned) return backdropOf(card, () => app._closePrices());
  // Beside the picture when there is room, otherwise on the other side; kept on the screen.
  const { rect } = state;
  const room = window.innerWidth;
  const width = size?.w ?? POPOVER_WIDTH;
  const height = size?.h ?? POPOVER_HEIGHT;
  const left = rect.right + width + 12 < room ? rect.right - 4 : Math.max(8, rect.left - width + 4);
  const top = Math.max(8, Math.min(rect.top, window.innerHeight - height));
  card.style.left = `${Math.min(left, Math.max(8, room - width - 8))}px`;
  card.style.top = `${top}px`;
  return card;
}
