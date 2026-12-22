/* The cart page: the lines of the cart, with quantity controls and swipe to remove. */

import { formatQuantity } from "../lib/format.js";
import { el } from "../components/dom.js";
import { swipeRow } from "../components/swipe-row.js";
import { trendLine } from "../components/trend.js";

export function cartCard(app) {
  const account = app._account;
  const card = el("div", { class: "card" }, el("h2", { textContent: `Cart (${account.items.length})` }));
  if (!account.items.length) card.append(el("div", { class: "hint", textContent: "The cart is empty." }));
  else card.append(el("div", { class: "hint", textContent: "Swipe a line to the left to remove all of it." }));
  for (const item of account.items) card.append(swipeRow(app, cartLine(app, item), () => app._remove(item)));
  if (account.items.length) {
    card.append(el("div", { class: "row" }, app._button("Clear cart", () => app._clear(), "danger")));
  }
  return card;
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
  return el("div", { class: "item" }, app._thumb(item.image_id), info);
}
