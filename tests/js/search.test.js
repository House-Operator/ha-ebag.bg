import assert from "node:assert/strict";
import { test } from "node:test";

import { MIN_QUERY, canSearch, cleanQuery, newFinder, resultMeta, searchStatus } from "../../custom_components/ebag/frontend/lib/search.js";

test("a query is tidied and needs two letters", () => {
  assert.equal(cleanQuery("  банани   зрели "), "банани зрели");
  assert.equal(cleanQuery(null), "");
  assert.equal(MIN_QUERY, 2);
  assert.equal(canSearch("б"), false);
  assert.equal(canSearch(" б "), false);
  assert.equal(canSearch("бан"), true);
});

const finder = (changes) => ({ ...newFinder(), query: "банани", ...changes });
const result = (changes = {}) => ({ query: "банани", items: [{}, {}], live_error: null, ...changes });

test("the status says what is happening and never claims more than it knows", () => {
  assert.equal(searchStatus(finder({ query: "б" })), "");
  assert.equal(searchStatus(finder()), "Searching…");
  assert.match(searchStatus(finder({ result: result(), loading: true })), /Searching eBag/);
  assert.equal(searchStatus(finder({ result: result() })), "2 products found.");
  assert.equal(searchStatus(finder({ result: result({ items: [{}] }) })), "1 product found.");
  assert.match(searchStatus(finder({ result: result({ items: [] }) })), /No product found for “банани”/);
  assert.match(searchStatus(finder({ result: result({ live_error: "down" }) })), /could not be reached/);
  assert.match(searchStatus(finder({ error: "boom", result: result() })), /The search failed: boom/);
});

test("a result lists only what is known about it", () => {
  const item = { product_id: 5, price_eur: "1.86", unit_weight_text: "1 кг", bought_before: true, orders: 3 };
  assert.equal(resultMeta(item), "5 · 1.86 EUR · 1 кг · bought 3 times");
  assert.equal(resultMeta({ ...item, orders: 1 }, 2), "5 · 1.86 EUR · 1 кг · bought once · in the cart: 2");
  assert.equal(resultMeta({ product_id: 6, price_eur: null, unit_weight_text: null, bought_before: false }), "6 · not bought before");
});

import { refusalHint, stockText } from "../../custom_components/ebag/frontend/lib/search.js";

test("a product that is not in stock says so, with the day it is expected when known", () => {
  assert.equal(stockText({ available: true }), "");
  assert.equal(stockText({ available: null }), "", "unknown is not said to be out of stock");
  assert.equal(stockText({ available: false }), "Not in stock right now.");
  assert.equal(stockText({ available: false, back_on: "2026-12-24" }), "Not in stock right now. Expected back on 2026-12-24.");
});

test("an HTTP 400 on adding is explained as a likely stock problem, other errors are not", () => {
  assert.match(refusalHint("eBag request failed: HTTP 400"), /not in stock/);
  assert.equal(refusalHint("eBag request failed: HTTP 503"), "");
  assert.equal(refusalHint(undefined), "");
});
