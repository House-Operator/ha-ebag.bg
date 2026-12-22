import assert from "node:assert/strict";
import { test } from "node:test";

import { findOrder, orderLabel, orderSummary, orderValue } from "../../custom_components/ebag/frontend/lib/orders.js";

const ORDERS = [
  { key: "2026-12-10|45.10", id: "718A1BAFC21FA921", date: "2026-12-10", total: "45.10", products: 12 },
  { key: "2026-11-01|3.58", id: null, date: "2026-11-01", total: "3.58", products: 1 },
];

test("an order is found by its number in any case, or by its key", () => {
  assert.equal(findOrder(ORDERS, " 718a1bafc21fa921 ").date, "2026-12-10");
  assert.equal(findOrder(ORDERS, "2026-11-01|3.58").date, "2026-11-01");
  assert.equal(findOrder(ORDERS, "718A1B"), null, "a part of a number is not an order");
  assert.equal(findOrder(ORDERS, ""), null);
});

test("an order is shown by its day, total and number, and typed by its number", () => {
  assert.equal(orderLabel(ORDERS[0]), "2026-12-10 · 45.10 EUR · 718A1BAFC21FA921");
  assert.equal(orderLabel(ORDERS[1]), "2026-11-01 · 3.58 EUR");
  assert.equal(orderValue(ORDERS[0]), "718A1BAFC21FA921");
  assert.equal(orderValue(ORDERS[1]), "2026-11-01|3.58", "without a number the key is used");
});

test("the summary says how many products of the order have a barcode", () => {
  assert.match(orderSummary({ order_found: true, all_total: 12, unmapped_total: 5 }, ORDERS[0]), /12 products, 7 with a barcode, 5 to map\./);
  assert.match(orderSummary({ order_found: true, all_total: 3, unmapped_total: 0 }, ORDERS[0]), /All mapped\./);
  assert.match(orderSummary({ order_found: false, all_total: 0, unmapped_total: 0 }, ORDERS[0]), /not known/);
  assert.equal(orderSummary(null, ORDERS[0]), "");
});
