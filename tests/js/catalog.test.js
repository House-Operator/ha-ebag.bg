import assert from "node:assert/strict";
import { test } from "node:test";

import {
  catalogSummary,
  emptyText,
  lastPaid,
  priceLines,
  productMeta,
} from "../../custom_components/ebag/frontend/lib/catalog.js";

const ITEM = {
  product_id: 4618,
  name: "Салата",
  unit_weight_text: "250 г",
  orders: 3,
  last_ordered: "2026-12-10",
  recent_prices: [
    { d: "2026-10-01", p: "1.59", s: "order" },
    { d: "2026-12-10", p: "1.79", s: "order" },
    { d: "2026-12-22", p: "1.89", s: "seen" },
  ],
};

test("prices are shown with two decimals, as the shop shows them", () => {
  const item = { ...ITEM, recent_prices: [{ d: "2026-12-10", p: "2.9923", s: "order" }, { d: "2026-12-11", p: "1.5", s: "seen" }] };
  assert.match(productMeta(item), /paid 2\.99 EUR$/);
  assert.deepEqual(priceLines(item), ["2026-12-10 · 2.99 EUR", "2026-12-11 · 1.50 EUR (seen in the cart)"]);
});

test("the last price is the last one paid in an order, not one seen in the cart", () => {
  assert.deepEqual(lastPaid(ITEM), { price: "1.79", day: "2026-12-10" });
  assert.equal(lastPaid({ recent_prices: [{ d: "2026-12-22", p: "1.89", s: "seen" }] }), null);
  assert.equal(lastPaid({}), null);
});

test("the product line says how often and when it was bought and what was paid", () => {
  assert.equal(productMeta(ITEM), "4618 · 250 г · bought 3 times · last on 2026-12-10 · paid 1.79 EUR");
  assert.equal(
    productMeta({ product_id: 5, orders: 1, recent_prices: [] }),
    "5 · bought once"
  );
});

test("prices are listed oldest first and say which ones were only seen", () => {
  assert.deepEqual(priceLines(ITEM), [
    "2026-10-01 · 1.59 EUR",
    "2026-12-10 · 1.79 EUR",
    "2026-12-22 · 1.89 EUR (seen in the cart)",
  ]);
});

test("the summary counts products, those without a barcode and unread descriptions", () => {
  assert.equal(catalogSummary(null), "Loading…");
  assert.equal(
    catalogSummary({ all_total: 100, unmapped_total: 90, details_done: 100 }),
    "100 products · 90 without a barcode"
  );
  assert.equal(
    catalogSummary({ all_total: 100, unmapped_total: 90, details_done: 40 }, true),
    "100 products · 90 without a barcode · descriptions read for 40 · still reading"
  );
  assert.match(catalogSummary({ all_total: 0 }, true), /Reading your orders/);
  assert.match(catalogSummary({ all_total: 0 }, false), /ebag\.import_orders/);
});

test("an empty list says why", () => {
  const empty = { items: [], all_total: 5 };
  assert.equal(emptyText({ items: [ITEM], all_total: 1 }, "all", ""), null);
  assert.equal(emptyText(empty, "all", "xyz"), "No product matches your search.");
  assert.equal(emptyText(empty, "unmapped", ""), "Every product you bought has a barcode.");
  assert.equal(emptyText(empty, "mapped", ""), "No product has a barcode yet.");
  assert.equal(emptyText(null, "all", ""), null);
});
