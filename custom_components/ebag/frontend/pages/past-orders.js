/* The orders of the past: what each product cost, what it costs today, and "reorder". */

import { el } from "../components/dom.js";
import { orderOption, paidText, reorderSummary, todayText, totalDirection, totalLines } from "../lib/order-view.js";

function lineRow(app, line, { withToday = true } = {}) {
  const today = withToday ? todayText(line) : null;
  const info = el("div", { class: "info" },
    el("div", { class: "name", textContent: line.name }),
    el("div", { class: "meta", textContent: [line.unit_weight_text, paidText(line)].filter(Boolean).join(" · ") })
  );
  if (today) {
    info.append(el("div", { class: today.direction === "unavailable" ? "unavailable" : `trend ${today.direction}`, textContent: today.text }));
  } else if (line.gone && withToday) {
    info.append(el("div", { class: "unavailable", textContent: "No longer on eBag" }));
  }
  return el("div", { class: `item${today && !today.buyable ? " cannot-buy" : ""}` },
    app._thumb(line.image_id, { productId: line.product_id, name: line.name }),
    info
  );
}

/* The products of an order, with the totals under them. */
function productList(app, detail) {
  const totals = totalLines(detail);
  const direction = totalDirection(detail);
  return el("div", {},
    el("div", { class: "past-lines" }, ...detail.lines.map((line) => lineRow(app, line))),
    el("div", { class: "past-totals", role: "status" },
      ...totals.map((text, index) =>
        el("div", { class: index === 2 && direction ? `trend ${direction}` : "meta", textContent: text })
      )
    )
  );
}

function resultBox(state) {
  const { result } = state;
  if (!result) return "";
  if (result.error) return el("div", { class: "status error", role: "alert", textContent: `Could not reorder: ${result.error}` });
  const summary = reorderSummary(result.results);
  return el("div", { class: `status ${summary.ok ? "ok" : ""}`, role: "status" },
    el("div", { textContent: summary.head }),
    ...summary.lines.map((text) => el("div", { class: "meta", textContent: text })),
    ...(result.refreshError ? [el("div", { class: "meta", textContent: `The cart could not be read again just now (${result.refreshError}); use Refresh.` })] : [])
  );
}

function reorderControls(app, key, entry) {
  const state = app._pastOrders;
  const detail = entry.detail;
  const count = detail.checked ? detail.buyable : detail.lines.length;
  const noun = count === 1 ? "product" : "products";
  const label = detail.checked ? `Reorder the ${count} available ${noun}` : `Reorder all ${count} ${noun}`;
  const check = app._button(
    entry.checking ? "Checking today's prices…" : detail.checked ? "Check the prices again" : "Check today's prices",
    () => app._loadOrder(key, { current: true }),
    detail.checked ? "" : "primary",
  );
  check.disabled = Boolean(entry.checking || state.reordering);
  if (state.confirming) {
    return el("div", { class: "row", role: "group", aria: { label: "Confirm the reorder" } },
      el("span", { class: "info", textContent: `Add ${count} ${noun} to the cart${detail.checked ? "" : " (those no longer sold are skipped)"}?` }),
      app._button("Add to the cart", () => app._reorder(key), "primary"),
      app._button("Cancel", () => { state.confirming = false; app._render(); }, "", true)
    );
  }
  const reorder = app._button(state.reordering ? "Adding…" : label, () => { state.confirming = true; app._render(); }, detail.checked ? "primary" : "");
  reorder.disabled = Boolean(state.reordering || entry.checking || (detail.checked && !count));
  return el("div", { class: "row" }, check, reorder);
}

/* The drop-down of past orders and the one chosen. */
export function pastOrdersCard(app) {
  const state = app._pastOrders;
  const orders = app._orderList.orders;
  const select = el("select", {
    id: "ebag-past-order",
    aria: { label: "Order" },
    onchange: (event) => app._selectPastOrder(event.target.value),
  },
    el("option", { value: "", textContent: orders.length ? "Choose an order…" : app._orderList.loaded ? "No order read yet" : "Loading orders…" }),
    ...orders.map((order) => el("option", { value: order.key, textContent: orderOption(order), selected: order.key === state.selected }))
  );
  select.value = state.selected;
  const card = el("section", { class: "card", aria: { label: "Past orders" } },
    el("h2", { textContent: "Order again" }),
    el("div", { class: "hint", textContent: "Choose an order to see what each product cost, what it costs today and whether it can still be bought, or to put its products in the cart again." }),
    select
  );
  if (app._orderList.unlinked) {
    card.append(el("div", { class: "hint", textContent: `${app._orderList.unlinked} orders are being read again for their prices; they appear here when done.` }));
  }
  const entry = state.selected ? app._orderEntry(state.selected) : null;
  if (!entry) return card;
  if (entry.status === "loading") card.append(el("div", { class: "hint", role: "status", textContent: "Loading the products…" }));
  if (entry.error) card.append(el("div", { class: "status error", role: "alert", textContent: entry.error }));
  if (entry.detail) {
    card.append(
      el("div", { class: "meta", textContent: [entry.detail.date, entry.detail.id].filter(Boolean).join(" · ") }),
      productList(app, entry.detail),
      reorderControls(app, state.selected, entry),
      resultBox(state)
    );
  }
  return card;
}

/* The products of the latest order, for the Overview's "Latest order" card. */
export function latestOrderProducts(app, key) {
  const entry = key ? app._orderEntry(key) : null;
  if (!entry) return "";
  if (entry.status === "loading") return el("div", { class: "hint", textContent: "Loading the products…" });
  if (!entry.detail) return el("div", { class: "hint", textContent: entry.error ?? "" });
  const lines = entry.detail.lines;
  return el("details", { class: "more", open: true },
    el("summary", { textContent: `${lines.length} ${lines.length === 1 ? "product" : "products"}` }),
    el("div", { class: "past-lines" }, ...lines.map((line) => lineRow(app, line, { withToday: false }))),
    app._button("Choose it to reorder", () => app._selectPastOrder(key), "", true)
  );
}
