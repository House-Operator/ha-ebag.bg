import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DEFAULT_VIEW,
  filterCounts,
  isDefaultView,
  matchesQuery,
  visibleItems,
} from "../../custom_components/ebag/frontend/lib/cart-view.js";

const trend = (direction, diff) => ({ direction, diff_eur: diff });
const ITEMS = [
  { product_id: 414458, name: "Солети Златна Добруджа", name_en: "Salted sticks", barcodes: ["3800082900567"], available: true, line_total_eur: "0.46", price_trend: trend("higher", "0.04") },
  { product_id: 4618, name: "Гъби печурки", name_en: "Mushrooms", barcodes: [], available: true, line_total_eur: "2.00", price_trend: trend("lower", "-0.29") },
  { product_id: 77, name: "Хляб", name_en: null, barcodes: [], available: false, line_total_eur: "1.20", price_trend: null },
  { product_id: 9, name: "Мляко", name_en: "Milk", barcodes: ["3830000000011"], available: true, line_total_eur: null, price_trend: trend("same", "0.00") },
];
const ids = (items) => items.map((i) => i.product_id);
const show = (view) => ids(visibleItems(ITEMS, { ...DEFAULT_VIEW, ...view }));

test("the default view shows the cart as it is", () => {
  assert.deepEqual(show({}), [414458, 4618, 77, 9]);
  assert.ok(isDefaultView(DEFAULT_VIEW));
});

test("search finds by name, English name, product id and barcode, ignoring case", () => {
  assert.deepEqual(show({ query: "хляб" }), [77]);
  assert.deepEqual(show({ query: "MILK" }), [9]);
  assert.deepEqual(show({ query: "4618" }), [4618]);
  assert.deepEqual(show({ query: "3800082900567" }), [414458]);
});

test("every word of the search must be found, in any order", () => {
  assert.deepEqual(show({ query: "добруджа солети" }), [414458]);
  assert.deepEqual(show({ query: "солети хляб" }), []);
  assert.deepEqual(show({ query: "   " }), [414458, 4618, 77, 9]);
});

test("a line without an English name or barcodes can still be searched", () => {
  assert.ok(matchesQuery({ product_id: 1, name: "Хляб" }, "хляб"));
  assert.ok(!matchesQuery({ product_id: 1, name: "Хляб" }, "undefined"));
  assert.ok(!matchesQuery({ product_id: 1, name: "Хляб", name_en: null }, "null"));
});

test("filters pick unavailable, unmapped and price-changed lines", () => {
  assert.deepEqual(show({ filter: "unavailable" }), [77]);
  assert.deepEqual(show({ filter: "no_barcode" }), [4618, 77]);
  assert.deepEqual(show({ filter: "higher" }), [414458]);
  assert.deepEqual(show({ filter: "lower" }), [4618]);
  assert.deepEqual(show({ filter: "nonsense" }), [414458, 4618, 77, 9]);
});

test("filter and search combine", () => {
  assert.deepEqual(show({ filter: "no_barcode", query: "гъби" }), [4618]);
  assert.deepEqual(show({ filter: "unavailable", query: "гъби" }), []);
});

test("sorting by name uses Bulgarian order", () => {
  assert.deepEqual(show({ sort: "name" }), [4618, 9, 414458, 77]);
});

test("sorting by line total puts the highest first and lines without a total last", () => {
  assert.deepEqual(show({ sort: "total" }), [4618, 77, 414458, 9]);
});

test("sorting by price change puts the biggest rise first", () => {
  assert.deepEqual(show({ sort: "change" }).slice(0, 3), [414458, 9, 4618]);
  assert.equal(show({ sort: "change" }).at(-1), 77, "no history sorts last");
});

test("viewing never changes the cart", () => {
  const before = ids(ITEMS);
  show({ sort: "total", query: "а" });
  assert.deepEqual(ids(ITEMS), before);
});

test("counts say how many lines each filter would show", () => {
  assert.deepEqual(filterCounts(ITEMS), { all: 4, unavailable: 1, no_barcode: 2, higher: 1, lower: 1 });
});

test("a changed view is not the default one", () => {
  assert.ok(!isDefaultView({ ...DEFAULT_VIEW, query: "x" }));
  assert.ok(!isDefaultView({ ...DEFAULT_VIEW, sort: "name" }));
  assert.ok(!isDefaultView({ ...DEFAULT_VIEW, filter: "lower" }));
});
