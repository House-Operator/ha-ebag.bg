/* Searching, filtering and sorting the lines of the cart. Pure functions; the cart itself
 * is never changed, only the order and the selection of what is shown. */

export const SORTS = [
  { value: "cart", label: "As in the cart" },
  { value: "name", label: "Name A–Z" },
  { value: "total", label: "Line total, highest first" },
  { value: "change", label: "Price change, biggest rise first" },
];

export const FILTERS = [
  { value: "all", label: "All products" },
  { value: "unavailable", label: "Not available" },
  { value: "no_barcode", label: "No barcode" },
  { value: "higher", label: "Dearer than last time" },
  { value: "lower", label: "Cheaper than last time" },
];

export const DEFAULT_VIEW = Object.freeze({ query: "", sort: "cart", filter: "all" });

const fold = (text) => String(text ?? "").toLocaleLowerCase("bg").replace(/\s+/g, " ").trim();

/* Whether every word of the query is found in the name, the English name, the product id
 * or one of the barcodes. An empty query matches everything. */
export function matchesQuery(item, query) {
  const words = fold(query).split(" ").filter(Boolean);
  if (!words.length) return true;
  const haystack = fold([item.name, item.name_en, item.product_id, ...(item.barcodes ?? [])].join(" "));
  return words.every((word) => haystack.includes(word));
}

const FILTER_TESTS = {
  all: () => true,
  unavailable: (item) => item.available === false,
  no_barcode: (item) => !(item.barcodes ?? []).length,
  higher: (item) => item.price_trend?.direction === "higher",
  lower: (item) => item.price_trend?.direction === "lower",
};

export function matchesFilter(item, filter) {
  return (FILTER_TESTS[filter] ?? FILTER_TESTS.all)(item);
}

const number = (value, fallback) => {
  const n = Number(value);
  return value === null || value === undefined || !Number.isFinite(n) ? fallback : n;
};

const COMPARE = {
  cart: () => 0,
  name: (a, b) => fold(a.name).localeCompare(fold(b.name), "bg"),
  total: (a, b) => number(b.line_total_eur, -Infinity) - number(a.line_total_eur, -Infinity),
  change: (a, b) => number(b.price_trend?.diff_eur, -Infinity) - number(a.price_trend?.diff_eur, -Infinity),
};

/* The lines to show. Array.prototype.sort is stable, so equal lines keep the cart's order. */
export function visibleItems(items, view = DEFAULT_VIEW) {
  const compare = COMPARE[view.sort] ?? COMPARE.cart;
  return items
    .filter((item) => matchesFilter(item, view.filter) && matchesQuery(item, view.query))
    .sort(compare);
}

/* How many lines each filter would show, to put in the filter's labels. */
export function filterCounts(items) {
  return Object.fromEntries(FILTERS.map(({ value }) => [value, items.filter((i) => matchesFilter(i, value)).length]));
}

export function isDefaultView(view) {
  return !fold(view.query) && view.sort === DEFAULT_VIEW.sort && view.filter === DEFAULT_VIEW.filter;
}
