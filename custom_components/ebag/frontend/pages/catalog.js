/* The products bought before, once each, to map to a barcode: search, filter, price history
 * and description, with "Scan code" or a typed barcode for each. */

import { el } from "../components/dom.js";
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
  state.paint = () => {
    summary.textContent = catalogSummary(state.page, history?.importing);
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
  const filter = el("select", { id: "ebag-catalog-filter" },
    ...CATALOG_FILTERS.map((option) =>
      el("option", { value: option.value, textContent: option.label, selected: option.value === state.filter })
    )
  );
  filter.addEventListener("change", () => {
    state.filter = filter.value;
    app._catalogLoad();
  });

  const card = el("section", { class: "card", aria: { label: "Products from your orders" } },
    el("h2", { textContent: "Products from your orders" }),
    summary,
    el("div", { class: "toolbar catalog-toolbar" },
      el("label", { class: "sr-only", htmlFor: "ebag-catalog-search", textContent: "Search the products" }),
      search,
      el("label", { class: "sr-only", htmlFor: "ebag-catalog-filter", textContent: "Show" }),
      filter
    ),
    note,
    list,
    el("div", { class: "row" }, more)
  );
  state.paint();
  if (!state.page && !state.loading) app._catalogLoad();
  return card;
}
