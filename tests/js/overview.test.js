import assert from "node:assert/strict";
import { test } from "node:test";

import {
  attentionItems,
  connectionState,
  formatOrderDate,
  latestOrderLines,
} from "../../custom_components/ebag/frontend/lib/overview.js";

const NOW = new Date("2026-12-23T12:00:00Z");
const ok = { ok: true, last_success: "2026-12-23T11:58:00Z", interval_seconds: 300 };

test("a working connection says when it was last updated and how often it is checked", () => {
  const state = connectionState(ok, NOW);
  assert.equal(state.level, "ok");
  assert.match(state.text, /Connected to eBag/);
  assert.match(state.text, /checks every 5 min/);
});

test("a failed check is reported and keeps the time of the last good one", () => {
  const state = connectionState({ ...ok, ok: false }, NOW);
  assert.equal(state.level, "bad");
  assert.match(state.text, /could not be reached/);
  assert.match(state.text, /Showing what it said at/);
});

test("data much older than the check interval is not called connected", () => {
  const state = connectionState({ ...ok, last_success: "2026-12-23T09:00:00Z" }, NOW);
  assert.equal(state.level, "bad");
  assert.match(state.text, /later than expected/);
});

test("without any information nothing is claimed", () => {
  assert.equal(connectionState(undefined, NOW).level, "unknown");
});

test("attention lists unavailable products, unmapped codes and notifications with the page that fixes them", () => {
  const account = {
    items: [{ available: true }, { available: false }, { available: false }],
    profile: { unseen_notifications: 1 },
  };
  const found = attentionItems(account, { unknown: [{ barcode: "1" }] });
  assert.deepEqual(found.map((f) => f.key), ["unavailable", "unknown", "notifications"]);
  assert.equal(found[0].text, "2 products in the cart are not available");
  assert.equal(found[0].view, "cart");
  assert.equal(found[1].view, "barcodes");
  assert.equal(found[2].view, undefined);
});

test("nothing to attend to gives an empty list", () => {
  assert.deepEqual(attentionItems({ items: [{ available: true }], profile: {} }, { unknown: [] }), []);
});

test("an order date is not shifted by the time zone", () => {
  assert.equal(formatOrderDate("2026-12-20"), new Date(2026, 11, 20).toLocaleDateString());
  assert.equal(formatOrderDate("junk"), null);
  assert.equal(formatOrderDate(null), null);
});

test("the latest order shows only what is known", () => {
  assert.equal(latestOrderLines(null), null);
  const line = latestOrderLines({ date: null, time_slot: null, total_eur: null, delivered: false });
  assert.deepEqual(line, { date: "Date not known", slot: null, total: null, delivered: false, id: null });
  assert.equal(latestOrderLines({ date: "2026-12-20", total_eur: "62.35", delivered: true }).total, "62.35 EUR");
});
