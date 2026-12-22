import assert from "node:assert/strict";
import { test } from "node:test";

import {
  conflictText,
  countsByProduct,
  mappedMessage,
  visibleMappings,
} from "../../custom_components/ebag/frontend/lib/mappings.js";

const M = [
  { barcode: "3800082900567", product_id: 414458, name: "Солети" },
  { barcode: "0036000291452", product_id: 4618, name: "Салата" },
  { barcode: "3830000000011", product_id: 4618, name: "Салата" },
];

test("barcodes are counted per product", () => {
  assert.deepEqual([...countsByProduct(M)], [[414458, 1], [4618, 2]]);
});

test("the list is sorted by product name and then barcode", () => {
  assert.deepEqual(visibleMappings(M).map((m) => m.barcode), ["0036000291452", "3830000000011", "3800082900567"]);
});

test("search matches the barcode, the name or the product id, every word", () => {
  assert.deepEqual(visibleMappings(M, { query: "3830" }).map((m) => m.product_id), [4618]);
  assert.deepEqual(visibleMappings(M, { query: "солети" }).map((m) => m.product_id), [414458]);
  assert.deepEqual(visibleMappings(M, { query: "4618 салата" }).length, 2);
  assert.deepEqual(visibleMappings(M, { query: "салата 3800" }), []);
});

test("the several-barcodes filter keeps products with more than one", () => {
  assert.deepEqual(visibleMappings(M, { filter: "several" }).map((m) => m.product_id), [4618, 4618]);
});

test("viewing never changes the mappings", () => {
  const before = M.map((m) => m.barcode);
  visibleMappings(M, { query: "а", filter: "several" });
  assert.deepEqual(M.map((m) => m.barcode), before);
});

test("the saved message says what it replaced and when a product has several barcodes", () => {
  const mapping = { barcode: "111", name: "Салата", product_id: 4618 };
  assert.equal(mappedMessage({ mapping, replaced: null, product_barcodes: ["111"] }), "Mapped 111 to Салата.");
  assert.equal(
    mappedMessage({
      mapping,
      replaced: { name: "Солети", product_id: 414458 },
      product_barcodes: ["111", "222"],
    }),
    "Mapped 111 to Салата. It stood for Солети (product 414458) before. This product now has 2 barcodes."
  );
});

test("the question names both products, using what the page knows", () => {
  const conflict = {
    existing: { barcode: "111", name: "Солети", product_id: 414458 },
    requested: { barcode: "111", product_id: 4618 },
  };
  assert.equal(
    conflictText(conflict, (id) => (id === 4618 ? "Салата" : null)),
    "111 is already mapped to Солети (product 414458). Replace that with Салата?"
  );
  assert.match(conflictText(conflict), /Replace that with product 4618\?/);
});
