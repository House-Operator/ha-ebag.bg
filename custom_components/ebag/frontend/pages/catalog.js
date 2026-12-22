/* The products bought before, once each, to map to a barcode: search, filter, price history
 * and description, with "Scan code" or a typed barcode for each. */

import { el } from "../components/dom.js";
import { findOrder, orderLabel, orderSummary, orderValue } from "../lib/orders.js";
import {
  CATALOG_FILTERS,
  catalogSummary,
  emptyText,
  priceLines,
  productMeta,
} from "../lib/catalog.js";

function productRow(app, item) {
  const state = app._catalog;
  const draft = el("input", {
    id: `ebag-catalog-code-${item.product_id}`,
    placeholder: "Barcode",
    inputMode: "numeric",
    value: state.drafts.get(item.product_id) ?? "",
    oninput: (ev) => state.drafts.set(item.product_id, ev.target.value),
  });
  const map = async () => {
    const code = (state.drafts.get(item.product_id) ?? "").trim();
    if (!code) return app._setStatus("Type or scan the barcode of this product.", "error");
    return app._act(async () => {
      await app._map(code, item.product_id);
      state.drafts.delete(item.product_id);
    });
  };
  draft.addEventListener("keydown", (ev) => ev.key === "Enter" && map());

  const info = el("div", { class: "info" },
    el("div", { class: "name", textContent: item.name }),
    el("div", { class: "meta", textContent: productMeta(item) })
  );
  if (item.gone) {
    info.append(el("div", { class: "unavailable", textContent: "No longer on eBag. It cannot be added to the cart." }));
  }
  if (item.barcodes.length) {
    info.append(el("div", { class: "meta", textContent: `Barcode ${item.barcodes.join(", ")}` }));
  }
  const prices = priceLines(item);
  if (prices.length || item.description) {
    const more = el("details", { class: "more" }, el("summary", { textContent: "Prices and description" }));
    if (prices.length) more.append(el("div", { class: "meta", textContent: prices.join("\n"), style: "white-space: pre-line" }));
    if (item.description) more.append(el("div", { class: "desc", textContent: item.description }));
    info.append(more);
  }
  info.append(
    el("div", { class: "row" },
      draft,
      app._button("Map", map),
      Object.assign(app._button(item.gone ? "Not on eBag" : "Add to cart", () => app._addProduct(item.product_id), "", true), {
        disabled: Boolean(item.gone),
      }),
      app._button("Scan code", () => app._scanFor({ product_id: item.product_id, name: item.name }, "barcodes"))
    )
  );
  return el("div", { class: "item" }, app._thumb(item.image_id, { productId: item.product_id, name: item.name }), info);
}

/* Fills the list from what was loaded. Called again as results arrive, without rebuilding
 * the search box, so typing is not interrupted. */
function fill(app, list, note, more) {
  const { page, filter, query, loading, error } = app._catalog;
  note.textContent = error ? `Could not load the products: ${error}` : (loading && !page ? "Loading…" : "");
  note.hidden = !note.textContent;
  const items = page?.items ?? [];
  list.replaceChildren(...items.map((item) => productRow(app, item)));
  const empty = emptyText(page, filter, query);
  if (empty && !loading) list.append(el("div", { class: "hint", textContent: empty }));
  more.hidden = !page || page.items.length >= page.total;
  more.disabled = loading;
}

export function catalogCard(app) {
  const state = app._catalog;
  const history = app._overview.history;
  const summary = el("div", { class: "hint", role: "status" });
  const note = el("div", { class: "status", role: "status" });
  const list = el("div", { class: "catalog-list" });
  const more = app._button("Show more", () => app._catalogLoad({ more: true }), "", true);
  const chosen = () => findOrder(app._orderList.orders, state.orderText);
  const orderInfo = el("div", { class: "hint", role: "status" });
  const orderOptions = el("datalist", { id: "ebag-order-list" });
  const order = el("input", {
    id: "ebag-catalog-order",
    placeholder: "Order number (type or choose)",
    value: state.orderText,
    autocomplete: "off",
    spellcheck: false,
  });
  order.setAttribute("list", "ebag-order-list");
  order.addEventListener("input", () => app._chooseOrder(order.value));
  const filter = el("select", { id: "ebag-catalog-filter" },
    ...CATALOG_FILTERS.map((option) =>
      el("option", { value: option.value, textContent: option.label, selected: option.value === state.filter })
    )
  );
  filter.addEventListener("change", () => {
    state.filter = filter.value;
    app._catalogLoad();
  });
  state.paint = () => {
    const picked = chosen();
    summary.textContent = state.order && picked ? orderSummary(state.page, picked) : catalogSummary(state.page, history?.importing);
    if (filter.value !== state.filter) filter.value = state.filter;
    const { orders, unlinked } = app._orderList;
    orderOptions.replaceChildren(
      ...orders.map((o) => el("option", { value: orderValue(o), label: orderLabel(o) }))
    );
    orderInfo.textContent =
      state.orderText.trim() && !picked
        ? "No order with that number. Choose one from the list."
        : unlinked
          ? `${unlinked} older orders are still being read, so they are not in the list yet.`
          : "";
    orderInfo.hidden = !orderInfo.textContent;
    fill(app, list, note, more);
  };

  const search = el("input", {
    id: "ebag-catalog-search",
    type: "search",
    placeholder: "Search by name, product ID or barcode",
    value: state.query,
    autocomplete: "off",
  });
  search.addEventListener("input", () => {
    state.query = search.value;
    app._catalogLoad({ delay: 250 });
  });
  const card = el("section", { class: "card", aria: { label: "Products from your orders" } },
    el("h2", { textContent: "Products from your orders" }),
    summary,
    el("div", { class: "toolbar catalog-toolbar" },
      el("label", { class: "sr-only", htmlFor: "ebag-catalog-search", textContent: "Search the products" }),
      search,
      el("label", { class: "sr-only", htmlFor: "ebag-catalog-order", textContent: "Show the products of one order" }),
      order,
      orderOptions,
      el("label", { class: "sr-only", htmlFor: "ebag-catalog-filter", textContent: "Show" }),
      filter
    ),
    orderInfo,
    note,
    list,
    el("div", { class: "row" }, more)
  );
  state.paint();
  if (!state.page && !state.loading) app._catalogLoad();
  if (!app._orderList.loaded) app._ordersLoad();
  return card;
}
