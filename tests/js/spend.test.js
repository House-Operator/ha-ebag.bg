import assert from "node:assert/strict";
import { test } from "node:test";

import {
  compare,
  fillMonths,
  monthKey,
  moneyTicks,
  moreLess,
  readoutText,
  shiftMonth,
  spendSummary,
  summaryLines,
  visibleMonths,
} from "../../custom_components/ebag/frontend/lib/spend.js";
import { barLayout } from "../../custom_components/ebag/frontend/components/spend-chart.js";

const NOW = new Date(2026, 11, 23); // 23 December 2026
const M = (month, total, orders = 1) => ({ month, total, orders });

test("a month is counted back and forth across the new year", () => {
  assert.equal(monthKey(NOW), "2026-12");
  assert.equal(shiftMonth("2026-12", 1), "2027-01");
  assert.equal(shiftMonth("2026-01", -1), "2025-12");
  assert.equal(shiftMonth("2026-12", -12), "2025-12");
  assert.equal(shiftMonth("2026-03", -26), "2024-01");
});

test("months without an order are 0, from the first order to this month", () => {
  const filled = fillMonths([M("2026-09", "10.00"), M("2026-11", "30.50", 2)], NOW);
  assert.deepEqual(filled.map((m) => [m.month, m.total, m.orders]), [
    ["2026-09", 10, 1],
    ["2026-10", 0, 0],
    ["2026-11", 30.5, 2],
    ["2026-12", 0, 0],
  ]);
  assert.deepEqual(fillMonths([], NOW), []);
  assert.deepEqual(fillMonths(undefined, NOW), []);
});

test("the chart shows the last twelve months, or all of them", () => {
  const months = Array.from({ length: 20 }, (_, i) => M(shiftMonth("2025-05", i), "1.00"));
  const filled = fillMonths(months, NOW);
  assert.equal(visibleMonths(filled, "12").length, 12);
  assert.equal(visibleMonths(filled, "12").at(-1).month, "2026-12");
  assert.equal(visibleMonths(filled, "all").length, filled.length);
});

test("a change is told in words and a shape", () => {
  assert.deepEqual(compare(120, 100), { direction: "more", diff: 20 });
  assert.deepEqual(compare(80.5, 100), { direction: "less", diff: 19.5 });
  assert.equal(compare(100, 100.004).direction, "same");
  assert.equal(moreLess(compare(120, 100), "Nov 2026"), "▲ 20.00 EUR more than Nov 2026");
  assert.equal(moreLess(compare(80, 100), "Nov 2026"), "▼ 20.00 EUR less than Nov 2026");
  assert.equal(moreLess(compare(100, 100), "Nov 2026"), "● the same as Nov 2026");
});

const YEAR = [
  M("2025-12", "289.51", 3), M("2026-01", "100.00"), M("2026-02", "200.00", 2),
  M("2026-10", "400.00", 4), M("2026-11", "368.78", 2), M("2026-12", "90.00"),
];

test("the summary has this month, the previous one, the same month last year, twelve months and the year", () => {
  const summary = spendSummary(YEAR, NOW, "en");
  assert.equal(summary.current.total, 90);
  assert.equal(summary.previous.total, 368.78);
  assert.equal(summary.previousChange.direction, "less");
  assert.equal(summary.previousChange.diff, 31.22);
  assert.equal(summary.lastYear.total, 289.51);
  assert.equal(summary.year.total, 100 + 200 + 400 + 368.78 + 90);
  assert.equal(summary.year.orders, 1 + 2 + 4 + 2 + 1);
  // the twelve months before this one, none before the first order counted: Dec 2025 to Nov 2026
  assert.equal(summary.twelve.months, 12);
  assert.equal(Math.round(summary.twelve.total * 100) / 100, 289.51 + 100 + 200 + 400 + 368.78);
  assert.equal(summary.twelve.average, summary.twelve.total / 12);
});

test("a short history does not give an average over twelve months", () => {
  const summary = spendSummary([M("2026-10", "300.00"), M("2026-11", "100.00")], NOW, "en");
  assert.equal(summary.twelve.months, 2);
  assert.equal(summary.twelve.average, 200);
  assert.equal(summary.lastYear, null);
  assert.equal(summaryLines(summary).find((l) => l.label.startsWith("Last")).label, "Last 2 months");
});

test("the lines of the card read as text, with nothing about a year that is not known", () => {
  const lines = summaryLines(spendSummary(YEAR, NOW, "en"));
  assert.deepEqual(lines.slice(0, 3).map((l) => l.value), ["90.00 EUR", "368.78 EUR", "289.51 EUR"]);
  assert.equal(lines[3].value, "1358.29 EUR");
  assert.equal(lines[4].value, "1158.78 EUR");
  assert.equal(lines[0].label, "This month (Dec 2026)");
  assert.equal(lines[0].note, "1 order so far");
  assert.match(lines[1].note, /2 orders · ▼ 31\.22 EUR less than Oct 2026/);
  assert.equal(lines.at(-1).label, "This year (2026)");
  assert.equal(spendSummary([], NOW, "en"), null);
  assert.deepEqual(summaryLines(null), []);
});

test("a month with no order yet is 0, not missing", () => {
  const summary = spendSummary([M("2026-11", "50.00")], NOW, "en");
  assert.equal(summaryLines(summary)[0].value, "0.00 EUR");
  assert.equal(summaryLines(summary)[0].note, "0 orders so far");
});

test("the grid starts at zero and has round whole euros", () => {
  assert.deepEqual(moneyTicks(400, 4).map((t) => t.label), ["0", "100", "200", "300", "400"]);
  assert.deepEqual(moneyTicks(0, 4), [{ value: 0, label: "0" }]);
  assert.ok(moneyTicks(12, 3).every((t) => Number.isInteger(Number(t.label))));
});

test("the readout names the month, the sum, the orders and the change from the month before", () => {
  const rows = fillMonths(YEAR, NOW);
  const text = readoutText(rows.at(-1), rows.at(-2), NOW, "en");
  assert.match(text, /^Dec 2026 · 90\.00 EUR · 1 order · month not over · ▼ 278\.78 EUR less than Nov 2026$/);
  assert.doesNotMatch(readoutText(rows[0], undefined, NOW, "en"), /than/);
});

test("bars start at the bottom, are in proportion, and a larger box has room for figures", () => {
  const rows = fillMonths([M("2026-10", "100.00"), M("2026-11", "200.00"), M("2026-12", "0.00", 0)], NOW);
  const small = barLayout(rows, { width: 300, height: 220 });
  assert.equal(small.bars[1].height, small.bars[0].height * 2);
  assert.equal(small.bars[2].height, 0);
  assert.ok(small.bars.every((bar) => bar.height <= small.height));
  assert.ok(small.ticks[0].value === 0, "the axis starts at zero");
  const many = fillMonths(Array.from({ length: 30 }, (_, i) => M(shiftMonth("2024-07", i), "10.00")), NOW);
  assert.equal(barLayout(many, { width: 300, height: 220 }).valueLabels, false);
  assert.ok(barLayout(many, { width: 300, height: 220 }).every > 1, "not every month is named");
  assert.equal(barLayout(rows, { width: 700, height: 300 }).valueLabels, true);
});
