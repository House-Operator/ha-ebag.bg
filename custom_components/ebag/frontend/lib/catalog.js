import { formatMoney } from "./format.js";

/* Text for the list of products bought before. Pure functions; nothing here is invented:
 * a missing figure is left out, not guessed. */

export const CATALOG_FILTERS = [
  { value: "unmapped", label: "Without a barcode" },
  { value: "all", label: "All products" },
  { value: "mapped", label: "With a barcode" },
];

export const PAGE_SIZE = 30;

/* The latest price the person paid for the product, from its recent prices. */
export function lastPaid(item) {
  const paid = (item.recent_prices ?? []).filter((point) => point.s === "order");
  if (!paid.length) return null;
  const latest = paid[paid.length - 1];
  return { price: latest.p, day: latest.d };
}

export function productMeta(item) {
  const times = item.orders === 1 ? "bought once" : `bought ${item.orders} times`;
  const paid = lastPaid(item);
  return [
    String(item.product_id),
    item.unit_weight_text,
    item.in_order ? `in this order: ${item.in_order}` : null,
    times,
    item.last_ordered ? `last on ${item.last_ordered}` : null,
    paid ? `paid ${formatMoney(paid.price)} EUR` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/* Prices over time, oldest first, as short lines such as "2026-11-01 · 1.79 EUR". */
export function priceLines(item) {
  return (item.recent_prices ?? []).map(
    (point) => `${point.d} · ${formatMoney(point.p)} EUR${point.s === "seen" ? " (seen in the cart)" : ""}`
  );
}

export function catalogSummary(page, importing = false) {
  if (!page) return "Loading…";
  if (!page.all_total) {
    return importing
      ? "Reading your orders… the products appear here as they are read."
      : "No products yet. Your delivered orders are read in the background, or run the action ebag.import_orders.";
  }
  const parts = [`${page.all_total} products`, `${page.unmapped_total} without a barcode`];
  if (page.details_done < page.all_total) parts.push(`descriptions read for ${page.details_done}`);
  if (importing) parts.push("still reading");
  return parts.join(" · ");
}

/* What to say when the list is empty. */
export function emptyText(page, filter, query) {
  if (!page || page.items.length) return null;
  if (query.trim()) return "No product matches your search.";
  if (filter === "unmapped" && page.all_total) return "Every product you bought has a barcode.";
  if (filter === "mapped") return "No product has a barcode yet.";
  return "No products to show.";
}
