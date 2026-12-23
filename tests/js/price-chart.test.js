import assert from "node:assert/strict";
import { test } from "node:test";

import { changeText, dateTicks, layout, nearest, overallText, plotStyle, rowText, summarize, ticks, withChanges } from "../../custom_components/ebag/frontend/lib/price-chart.js";

const P = (d, p, s = "order") => ({ d, p, s });
// The example from the request: 10.00 on 20 January, 12.33 on 20 February.
const SERIES = [P("2026-02-20", "12.33"), P("2026-01-20", "10.00"), P("2026-03-20", "12.33"), P("2026-04-20", "9.99", "seen")];

test("each price says whether it is dearer or cheaper than the one before, oldest first", () => {
  const rows = withChanges(SERIES);
  assert.deepEqual(rows.map((row) => row.d), ["2026-01-20", "2026-02-20", "2026-03-20", "2026-04-20"]);
  assert.deepEqual(rows.map((row) => row.direction), ["first", "higher", "same", "lower"]);
  assert.equal(rows[1].diff, 2.33);
  assert.equal(rows[1].percent, 23.3);
  assert.equal(rows[3].diff, 2.34);
});

test("a fraction of a cent is not a change", () => {
  const rows = withChanges([P("2026-01-01", "1.7900"), P("2026-02-01", "1.79"), P("2026-03-01", "1.7949")]);
  assert.deepEqual(rows.map((row) => row.direction), ["first", "same", "same"]);
});

test("points that are not prices or dates are left out", () => {
  const rows = withChanges([P("2026-01-01", "x"), P("soon", "1.00"), P("2026-01-02", "2.00"), { d: "2026-01-03" }]);
  assert.equal(rows.length, 1);
  assert.deepEqual(withChanges(undefined), []);
});

test("the words name the direction, so colour is never the only sign", () => {
  const rows = withChanges(SERIES);
  assert.equal(changeText(rows[0]), "First price known");
  assert.equal(changeText(rows[1]), "▲ 2.33 EUR dearer (+23.3%)");
  assert.equal(changeText(rows[2]), "● Same as before");
  assert.match(changeText(rows[3]), /^▼ 2\.34 EUR cheaper \(−19%\)$/);
  assert.equal(rowText(rows[1]), "2026-02-20 · 12.33 EUR · ▲ 2.33 EUR dearer (+23.3%) · paid in an order");
  assert.match(rowText(rows[3]), /seen at eBag$/);
});

test("the summary has the lowest, the highest and the change since the first price", () => {
  const summary = summarize(withChanges(SERIES));
  assert.equal(summary.count, 4);
  assert.equal(summary.lowest, 9.99);
  assert.equal(summary.highest, 12.33);
  assert.equal(summary.latest.d, "2026-04-20");
  assert.equal(overallText(summary), "0.01 EUR cheaper than the first price known (2026-01-20).");
  assert.equal(summarize([]), null);
  assert.equal(overallText(summarize(withChanges([P("2026-01-01", "1.00")]))), "");
});

test("time runs left to right in proportion to the days, and a higher price is higher up", () => {
  const rows = withChanges([P("2026-01-01", "1.00"), P("2026-01-11", "3.00"), P("2026-01-21", "2.00")]);
  const { points } = layout(rows, 200, 100);
  assert.deepEqual(points.map((point) => point.x), [0, 100, 200]);
  assert.ok(points[1].y < points[2].y && points[2].y < points[0].y);
  assert.ok(points.every((point) => point.y >= 0 && point.y <= 100));
});

test("a price that never changed is drawn in the middle, and one point is centred", () => {
  const flat = layout(withChanges([P("2026-01-01", "2.00"), P("2026-02-01", "2.00")]), 200, 100).points;
  assert.equal(flat[0].y, flat[1].y);
  assert.ok(flat[0].y > 20 && flat[0].y < 80);
  assert.equal(layout(withChanges([P("2026-01-01", "2.00")]), 200, 100).points[0].x, 100);
});

test("the same day twice does not divide by zero", () => {
  const { points } = layout(withChanges([P("2026-01-01", "1.00"), P("2026-01-01", "2.00")]), 200, 100);
  assert.ok(points.every((point) => Number.isFinite(point.x) && Number.isFinite(point.y)));
});

test("grid values are round and inside the range", () => {
  const values = ticks(9.5, 13.5, 3).map((tick) => tick.value);
  assert.ok(values.length >= 2 && values.every((v) => v >= 9.5 && v <= 13.5));
  assert.deepEqual(ticks(0.97, 1.03, 3).map((t) => t.label), ["0.98", "1.00", "1.02"]);
});

test("the nearest point to a position is found", () => {
  const points = [{ x: 0 }, { x: 100 }, { x: 200 }];
  assert.equal(nearest(points, 40), 0);
  assert.equal(nearest(points, 60), 1);
  assert.equal(nearest(points, 999), 2);
});

const DAYS = (count, spacing = 7) =>
  withChanges(Array.from({ length: count }, (_, i) => P(new Date(Date.UTC(2025, 0, 1) + i * spacing * 86_400_000).toISOString().slice(0, 10), String(1 + (i % 5) / 10))));

test("few prices are written beside their markers, many are not", () => {
  assert.equal(plotStyle(3, 300).valueLabels, true);
  assert.equal(plotStyle(3, 300).allMarkers, true);
  assert.equal(plotStyle(9, 300).valueLabels, false, "more than 8 would crowd the line");
  assert.equal(plotStyle(8, 200).valueLabels, false, "8 do not fit in 200 px");
  assert.equal(plotStyle(8, 600).valueLabels, true, "but they do in a larger popup");
});

test("with many prices the markers and the line get thinner and only the notable ones are marked", () => {
  const few = plotStyle(5, 300);
  const some = plotStyle(40, 300);
  const lots = plotStyle(200, 300);
  assert.ok(few.markerSize > some.markerSize && some.markerSize > lots.markerSize);
  assert.ok(few.lineWidth > lots.lineWidth);
  assert.equal(plotStyle(40, 300).allMarkers, false, "40 in 300 px are 7 px apart");
  assert.equal(plotStyle(40, 800).allMarkers, true, "20 px apart is enough room for every marker");
});

test("a larger plot has room for more dates on the bottom axis", () => {
  const rows = DAYS(40);
  const small = dateTicks(rows, 200);
  const large = dateTicks(rows, 700);
  assert.ok(small.length >= 2 && small.length < large.length, `${small.length} < ${large.length}`);
  for (const ticks of [small, large]) {
    assert.equal(ticks[0].x, 0);
    assert.equal(ticks[0].label, rows[0].d);
    assert.equal(ticks[ticks.length - 1].label, rows[rows.length - 1].d);
    assert.equal(ticks[0].anchor, "start");
    assert.equal(ticks[ticks.length - 1].anchor, "end");
    ticks.forEach((tick, i) => assert.ok(!i || tick.x - ticks[i - 1].x >= 70, "no two dates overlap"));
  }
});

test("a few prices put the date of each one on the axis, when they are far enough apart", () => {
  const rows = withChanges([P("2026-01-20", "1.00"), P("2026-02-20", "2.00"), P("2026-04-20", "1.50")]);
  assert.deepEqual(dateTicks(rows, 300).map((tick) => tick.label), ["2026-01-20", "2026-02-20", "2026-04-20"]);
  // the same dates in a narrow box would overlap, so evenly spread days are used instead
  const narrow = dateTicks(rows, 120);
  assert.equal(narrow.length, 2);
});

test("one date, or all prices on one day, is one label", () => {
  assert.equal(dateTicks(withChanges([P("2026-01-20", "1.00")]), 300).length, 1);
  assert.equal(dateTicks(withChanges([P("2026-01-20", "1.00"), P("2026-01-20", "2.00")]), 300).length, 1);
  assert.deepEqual(dateTicks([], 300), []);
});

test("a taller plot gets more price lines on the grid", () => {
  const rows = DAYS(6);
  assert.ok(layout(rows, 300, 240).ticks.length >= layout(rows, 300, 80).ticks.length);
});
