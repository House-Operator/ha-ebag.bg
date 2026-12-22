/* The results of a product search: what was bought before, then what eBag found, each with
 * one action. The caller owns the search box and calls `app._findLoad(name, text)`. The
 * action only ever starts a look-up or mapping: it never puts anything in the cart. */

import { canSearch, resultMeta, searchStatus, stockText } from "../lib/search.js";
import { el } from "./dom.js";

function resultRow(app, item, actionLabel, onPick, blockUnavailable) {
  const inCart = app._account?.items.find((line) => line.product_id === item.product_id)?.quantity ?? 0;
  const info = el("div", { class: "info" },
    el("div", { class: "name", textContent: item.name }),
    el("div", { class: "meta", textContent: resultMeta(item, inCart) })
  );
  if (item.gone) {
    info.append(el("div", { class: "unavailable", textContent: "No longer on eBag. It cannot be added." }));
  } else if (item.available === false) {
    info.append(el("div", { class: "unavailable", textContent: stockText(item) }));
  }
  // Out of stock only stops adding to the cart: a barcode can still be mapped to the product.
  const blocked = item.gone || (blockUnavailable && item.available === false);
  const button = app._button(item.gone ? "Not on eBag" : blocked ? "Not in stock" : actionLabel, () => onPick(item), "", true);
  button.disabled = Boolean(blocked);
  button.setAttribute("aria-label", `${actionLabel}: ${item.name}`);
  info.append(el("div", { class: "row" }, button));
  return el("div", { class: "item" }, app._thumb(item.image_id, { productId: item.product_id, name: item.name }), info);
}

/* `name` is which search this is ("cart" or "map"): each keeps its own text and results. */
export function productFinder(app, name, { title, actionLabel, onPick, blockUnavailable = false }) {
  const state = app._finder(name);
  const note = el("div", { class: "hint", role: "status" });
  const list = el("div", { class: "find-list" });
  const box = el("div", { class: "find", "data-find": name }, el("h3", { textContent: title }), note, list);
  state.paint = () => {
    const shown = canSearch(state.query);
    box.hidden = !shown;
    note.textContent = searchStatus(state);
    list.replaceChildren(
      ...(state.error || !shown ? [] : (state.result?.items ?? []).map((item) => resultRow(app, item, actionLabel, onPick, blockUnavailable)))
    );
  };
  state.paint();
  return box;
}
