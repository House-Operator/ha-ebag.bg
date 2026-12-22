import assert from "node:assert/strict";
import { test } from "node:test";

import {
  cleanSize,
  isLarge,
  largeSize,
  MIN,
  readPriceSize,
  toggled,
  writePriceSize,
} from "../../custom_components/ebag/frontend/lib/price-size.js";

const DESKTOP = { w: 1440, h: 900 };
const PHONE = { w: 390, h: 800 };

function memory() {
  const data = new Map();
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
  };
}

test("a size is kept between the smallest that reads well and the screen", () => {
  assert.deepEqual(cleanSize({ w: 500, h: 600 }, DESKTOP), { w: 500, h: 600 });
  assert.deepEqual(cleanSize({ w: 10, h: 10 }, DESKTOP), MIN);
  assert.deepEqual(cleanSize({ w: 5000, h: 5000 }, DESKTOP), { w: 1424, h: 884 });
});

test("something that is not a size is not a size", () => {
  for (const bad of [null, undefined, {}, { w: "x", h: 1 }, { w: 300 }, "300x200"]) {
    assert.equal(cleanSize(bad), null, JSON.stringify(bad));
  }
});

test("the Bigger button gives the large size, the Smaller button the default (null)", () => {
  const large = largeSize(DESKTOP);
  assert.deepEqual(toggled(null, DESKTOP), large);
  assert.equal(isLarge(large, DESKTOP), true);
  assert.equal(toggled(large, DESKTOP), null);
  assert.equal(toggled({ w: 1000, h: 850 }, DESKTOP), null, "bigger than large is smaller next");
  assert.deepEqual(toggled({ w: 400, h: 500 }, DESKTOP), large);
});

test("on a phone the large size is no more than the screen", () => {
  const large = largeSize(PHONE);
  assert.equal(large.w, PHONE.w - 16);
  assert.equal(isLarge(large, PHONE), true);
  assert.equal(toggled(large, PHONE), null);
});

test("the size is stored, read back, and removed again", () => {
  const storage = memory();
  assert.equal(readPriceSize(storage), null);
  writePriceSize({ w: 500, h: 600 }, storage);
  assert.deepEqual(readPriceSize(storage), { w: 500, h: 600 });
  writePriceSize(null, storage);
  assert.equal(readPriceSize(storage), null);
});

test("a broken or unavailable store means the default size, not an error", () => {
  const storage = memory();
  storage.setItem("ebag.priceHistorySize", "{not json");
  assert.equal(readPriceSize(storage), null);
  const broken = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); }, removeItem() { throw new Error("denied"); } };
  assert.equal(readPriceSize(broken), null);
  assert.doesNotThrow(() => writePriceSize({ w: 500, h: 600 }, broken));
});
