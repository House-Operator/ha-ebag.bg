import assert from "node:assert/strict";
import { test } from "node:test";

import { installDom } from "./dom-stub.js";

installDom();
const { trendLine } = await import("../../custom_components/ebag/frontend/components/trend.js");

const base = {
  last_paid_eur: "1.00",
  last_paid_date: "2026-11-02",
  lowest_eur: "0.90",
  highest_eur: "1.20",
};

test("no history shows nothing", () => {
  assert.equal(trendLine(null), null);
  assert.equal(trendLine(undefined), null);
});

test("a higher price says dearer, with the earlier price and date", () => {
  const line = trendLine({ ...base, direction: "higher", diff_eur: "0.20", diff_percent: 20 });
  assert.equal(line.className, "trend higher");
  assert.match(line.textContent, /0\.20 EUR dearer than last time \(1\.00 EUR on 2026-11-02\) \(\+20%\)/);
});

test("a lower price says cheaper and never shows a minus sign in the amount", () => {
  const line = trendLine({ ...base, direction: "lower", diff_eur: "-0.29", diff_percent: -22.5 });
  assert.equal(line.className, "trend lower");
  assert.match(line.textContent, /0\.29 EUR cheaper/);
  assert.match(line.textContent, /\(-22\.5%\)/);
});

test("an unchanged price has no percentage", () => {
  const line = trendLine({ ...base, direction: "same", diff_eur: "0.00", diff_percent: 0 });
  assert.match(line.textContent, /^Same price as last time/);
  assert.doesNotMatch(line.textContent, /%/);
});
