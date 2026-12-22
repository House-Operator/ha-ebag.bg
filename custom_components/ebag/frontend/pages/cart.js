/* The cart page: the lines of the cart, with quantity controls and swipe to remove. */

import { DEFAULT_VIEW, FILTERS, SORTS, filterCounts, isDefaultView, visibleItems } from "../lib/cart-view.js";
import { formatQuantity } from "../lib/format.js";
import { el } from "../components/dom.js";
import { productFinder } from "../components/product-finder.js";
import { canSearch, cleanQuery } from "../lib/search.js";
import { swipeRow } from "../components/swipe-row.js";
import { trendLine } from "../components/trend.js";

/* The toolbar changes what is shown, never the cart. Search, sort and filter update the
 * list in place, so the search box keeps its focus while typing. */
export function cartCard(app) {
  const account = app._account;
  const view = app._cartUi;
  const items = account.items;
  const card = el("section", { class: "card", aria: { label: "Cart" } },
    el("h2", { textContent: `Cart (${items.length})` })
  );
  // Searching also looks for products to add, which is why the box is there with no lines.
  const finder = productFinder(app, "cart", {
    title: "Find a product to add",
    actionLabel: "Add",
    onPick: (item) => app._lookupProduct(item.product_id),
  });
  if (cleanQuery(view.query) !== app._finder("cart").query) app._findLoad("cart", view.query, 0);
  if (!items.length) {
    card.append(
      el("div", { class: "hint", textContent: "The cart is empty." }),
      el("div", { class: "row" },
        app._button("Scan a product", () => app._showView("scanner"), "primary", true),
        app._button("Add by product ID", () => app._showView("scanner"), "", true)
      ),
      searchOnly(app, view),
      finder
    );
    return card;
  }

  const list = el("div", { class: "cart-list" });
  const count = el("div", { class: "hint", role: "status" });
  const refresh = () => {
    const shown = visibleItems(items, view);
    count.textContent = isDefaultView(view)
      ? "Swipe a line to the left to remove all of it."
      : `Showing ${shown.length} of ${items.length} lines.`;
    list.replaceChildren(
      ...(shown.length
        ? shown.map((item) => swipeRow(app, cartLine(app, item), () => app._remove(item)))
        : [noMatch(app, view, refresh)])
    );
  };

  card.append(toolbar(app, items, view, refresh), count, list, finder);
  refresh();
  card.append(el("div", { class: "row" }, app._button("Clear cart", () => app._clear(), "danger")));
  return card;
}

function noMatch(app, view, refresh) {
  return el("div", { class: "empty" },
    el("div", {
      class: "hint",
      textContent: canSearch(view.query)
        ? "No product in the cart matches. Products you can add are listed below."
        : "No product in the cart matches.",
    }),
    app._button("Show everything", () => {
      Object.assign(view, DEFAULT_VIEW);
      app._render();
    }, "", true)
  );
}

/* The search box alone, for a cart with nothing in it. */
function searchOnly(app, view) {
  const search = el("input", {
    id: "ebag-cart-search",
    type: "search",
    placeholder: "Search for a product to add",
    value: view.query,
    autocomplete: "off",
  });
  search.addEventListener("input", () => {
    view.query = search.value;
    app._findLoad("cart", search.value);
  });
  return el("div", { class: "toolbar single" },
    el("label", { class: "sr-only", htmlFor: "ebag-cart-search", textContent: "Search for a product" }),
    search
  );
}

function toolbar(app, items, view, refresh) {
  const counts = filterCounts(items);
  const search = el("input", {
    id: "ebag-cart-search",
    type: "search",
    placeholder: "Search the cart and eBag by name, ID or barcode",
    value: view.query,
    autocomplete: "off",
  });
  search.addEventListener("input", () => {
    view.query = search.value;
    refresh();
    app._findLoad("cart", search.value);
  });
  const sort = el("select", { id: "ebag-cart-sort" },
    ...SORTS.map((option) => el("option", { value: option.value, textContent: option.label, selected: option.value === view.sort }))
  );
  sort.addEventListener("change", () => {
    view.sort = sort.value;
    refresh();
  });
  const filter = el("select", { id: "ebag-cart-filter" },
    ...FILTERS.map((option) =>
      el("option", {
        value: option.value,
        textContent: `${option.label} (${counts[option.value]})`,
        selected: option.value === view.filter,
      })
    )
  );
  filter.addEventListener("change", () => {
    view.filter = filter.value;
    refresh();
  });
  return el("div", { class: "toolbar" },
    el("label", { class: "sr-only", htmlFor: "ebag-cart-search", textContent: "Search the cart" }),
    search,
    el("label", { class: "sr-only", htmlFor: "ebag-cart-sort", textContent: "Sort by" }),
    sort,
    el("label", { class: "sr-only", htmlFor: "ebag-cart-filter", textContent: "Show" }),
    filter
  );
}

export function cartLine(app, item) {
  const shown = app._shownQuantity(item);
  const unit = item.unit_price_eur === null ? null : Number(item.unit_price_eur);
  const lineTotal = unit === null ? item.line_total_eur : (unit * shown).toFixed(2);
  const meta = [unit === null ? null : `${item.unit_price_eur} EUR each`, lineTotal ? `${lineTotal} EUR` : null, item.unit_weight_text]
    .filter(Boolean)
    .join(" · ");
  const info = el("div", { class: "info" },
    el("div", { class: "name", textContent: `${item.product_id} · ${item.name}` }),
    el("div", { class: "meta", textContent: meta }),
    el("div", { class: "meta", textContent: item.barcode ? `Barcode ${item.barcodes.join(", ")}` : "No barcode" })
  );
  const trend = trendLine(item.price_trend);
  if (trend) info.append(trend);
  if (!item.available) info.append(el("div", { class: "unavailable", textContent: "Not available" }));

  const quantity = el("input", {
    class: "qty",
    type: "text",
    inputMode: "decimal",
    value: formatQuantity(shown),
  });
  quantity.addEventListener("change", () => app._setQuantity(item, quantity.value));
  info.append(
    el(
      "div",
      { class: "row stepper" },
      app._button("−", () => app._bumpQuantity(item, -1), "", true),
      quantity,
      app._button("+", () => app._bumpQuantity(item, 1), "", true),
      app._button("Remove", () => app._remove(item), "danger"),
      app._button(item.barcode ? "Add code" : "Scan code", () => app._scanFor(item, "scanner"))
    )
  );
  return el("div", { class: "item" }, app._thumb(item.image_id, { productId: item.product_id, name: item.name }), info);
}
