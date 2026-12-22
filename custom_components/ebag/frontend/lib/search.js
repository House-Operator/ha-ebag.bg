/* Text and rules for finding products to add. Pure functions; a missing figure is left
 * out, not guessed. */

export const MIN_QUERY = 2; // eBag's search starts at two letters
export const SEARCH_DELAY_MS = 250; // wait for more typing before asking

/* What was typed, with the spaces tidied. */
export function cleanQuery(text) {
  return String(text ?? "").replace(/\s+/g, " ").trim();
}

export function canSearch(text) {
  return cleanQuery(text).length >= MIN_QUERY;
}

export function newFinder() {
  return { query: "", result: null, loading: false, liveDone: false, error: null, ticket: 0, timer: null, paint: null };
}

/* The line under the search box, or "" when there is nothing to say. */
export function searchStatus(state) {
  if (!canSearch(state.query)) return "";
  if (state.error) return `The search failed: ${state.error}`;
  const result = state.result;
  if (!result) return "Searching…";
  if (state.loading) return "Showing what you bought before. Searching eBag…";
  if (result.live_error) {
    return "eBag's search could not be reached, so only the products you bought before are shown.";
  }
  if (!result.items.length) return `No product found for “${result.query}”.`;
  return result.items.length === 1 ? "1 product found." : `${result.items.length} products found.`;
}

/* The small print of one result. `inCart` is the quantity in the cart now (0 when none). */
export function resultMeta(item, inCart = 0) {
  return [
    String(item.product_id),
    item.price_eur ? `${item.price_eur} EUR` : null,
    item.unit_weight_text,
    item.bought_before ? (item.orders === 1 ? "bought once" : `bought ${item.orders} times`) : "not bought before",
    inCart ? `in the cart: ${inCart}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/* "Not in stock" with the day it is expected, when eBag says one. */
export function stockText(item) {
  if (item.available !== false) return "";
  return item.back_on ? `Not in stock right now. Expected back on ${item.back_on}.` : "Not in stock right now.";
}

/* What an HTTP 400 on adding most likely means: eBag refuses a product that is out of stock. */
export function refusalHint(message) {
  return /HTTP 400/.test(String(message ?? ""))
    ? "eBag refused to add it. That usually means the product is not in stock right now; check its page on eBag."
    : "";
}
