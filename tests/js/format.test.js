import assert from "node:assert/strict";
import { test } from "node:test";

import { formatMoney, formatQuantity, roundQuantity } from "../../custom_components/ebag/frontend/lib/format.js";

test("quantities are rounded to grams", () => {
  assert.equal(roundQuantity(0.1 + 0.2), 0.3);
  assert.equal(formatQuantity(1.2504), "1.25");
  assert.equal(formatQuantity(3), "3");
});

test("money has two decimals and tolerates strings", () => {
  assert.equal(formatMoney("0.2"), "0.20");
  assert.equal(formatMoney(12), "12.00");
});

test("money that is not a number is left empty, not shown as NaN", () => {
  assert.equal(formatMoney(undefined), "");
  assert.equal(formatMoney("abc"), "");
});
