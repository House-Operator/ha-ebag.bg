import assert from "node:assert/strict";
import { test } from "node:test";

import {
  changeWords,
  orderOption,
  paidText,
  reorderSummary,
  todayText,
  totalDirection,
  totalLines,
} from "../../custom_components/ebag/frontend/lib/order-view.js";

const LINE = { product_id: 4618, name: "Салата", quantity: "2.000", paid_unit_eur: "1.7900", paid_total_eur: "3.58" };

test("an order in the list says its day, total, number and how many products", () => {
  assert.match(orderOption({ date: "2026-12-19", total: "72.05", id: "718A1BAFC21FA921", products: 12 }), /72\.05 EUR · 718A1BAFC21FA921 · 12 products$/);
  assert.match(orderOption({ date: "2026-12-19", total: null, id: null, products: 1 }), /1 product$/);
});

test("a price change is told in words and a shape, never by colour alone", () => {
  assert.deepEqual(changeWords("0.20"), { direction: "higher", text: "▲ 0.20 EUR dearer" });
  assert.deepEqual(changeWords("-0.10"), { direction: "lower", text: "▼ 0.10 EUR cheaper" });
  assert.deepEqual(changeWords("0.00"), { direction: "same", text: "● same price" });
  assert.equal(changeWords("0.004").direction, "same", "a fraction of a cent is not a change");
});

test("what was paid for a line is the quantity, the unit price and the total", () => {
  assert.equal(paidText(LINE), "2 × 1.79 EUR = 3.58 EUR");
  assert.equal(paidText({ ...LINE, paid_unit_eur: null }), "2 for 3.58 EUR");
});

test("before the check a line has no 'today' part", () => {
  assert.equal(todayText(LINE), null);
});

test("a product that can be bought shows today's price beside what was paid", () => {
  const today = todayText({ ...LINE, status: "ok", current_unit_eur: "1.89", current_total_eur: "3.78", difference_eur: "0.20" });
  assert.equal(today.buyable, true);
  assert.equal(today.direction, "higher");
  assert.equal(today.text, "Today 2 × 1.89 EUR = 3.78 EUR · ▲ 0.20 EUR dearer");
});

test("a product that cannot be bought says why, with the day it is expected back", () => {
  assert.deepEqual(todayText({ ...LINE, status: "gone" }), { direction: "unavailable", buyable: false, text: "No longer on eBag" });
  const out = todayText({ ...LINE, status: "out_of_stock", back_on: "2027-01-05" });
  assert.equal(out.buyable, false);
  assert.match(out.text, /^Not in stock now · expected /);
  assert.equal(todayText({ ...LINE, status: "out_of_stock" }).text, "Not in stock now");
  assert.equal(todayText({ ...LINE, status: "failed" }).text, "Could not be checked");
});

const DETAIL = { lines: [LINE, LINE, LINE], lines_total: "10.00", total: "12.50", checked: false };

test("the totals say what the products cost, and that the order's own total differs", () => {
  assert.deepEqual(totalLines(DETAIL), ["Products paid: 10.00 EUR (the order's total, with delivery and discounts, was 12.50 EUR)"]);
  assert.deepEqual(totalLines({ ...DETAIL, total: "10.00" }), ["Products paid: 10.00 EUR"]);
});

test("after the check the totals compare like for like and name what is left out", () => {
  const checked = {
    ...DETAIL, total: "10.00", checked: true, buyable: 1, gone: 1, out_of_stock: 1, failed: 0,
    paid_buyable_eur: "3.58", current_buyable_eur: "3.78", difference_eur: "0.20", unavailable_paid_eur: "6.42",
  };
  assert.deepEqual(totalLines(checked), [
    "Products paid: 10.00 EUR",
    "1 of 3 products can be bought today",
    "Those cost 3.58 EUR then and 3.78 EUR today: 0.20 EUR dearer",
    "Not counted: 1 no longer on eBag, 1 not in stock now (they cost 6.42 EUR then)",
  ]);
  assert.equal(totalDirection(checked), "higher");
  assert.equal(totalDirection(DETAIL), null);
});

test("a reorder says how many went in and why each of the others did not", () => {
  const summary = reorderSummary([
    { product_id: 1, name: "A", status: "added" },
    { product_id: 2, name: "B", status: "gone" },
    { product_id: 3, name: "C", status: "out_of_stock", back_on: "2027-01-05" },
    { product_id: 4, name: "D", status: "failed", error: "HTTP 503" },
  ]);
  assert.equal(summary.head, "Added 1 product to the cart.");
  assert.equal(summary.ok, false);
  assert.equal(summary.lines[0], "B: no longer on eBag");
  assert.match(summary.lines[1], /^C: not in stock now, expected /);
  assert.equal(summary.lines[2], "D: could not be checked: HTTP 503");
  assert.equal(reorderSummary([{ product_id: 2, name: "B", status: "gone" }]).head, "Nothing was added to the cart.");
  assert.equal(reorderSummary([{ product_id: 1, name: "A", status: "added" }]).ok, true);
});
