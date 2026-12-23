/* The price history of one product, as figures: which price was dearer or cheaper than the
 * one before, the plot coordinates, and the words for a reader who cannot see the colours.
 * Pure functions. Prices are compared in cents, as the site shows them. */

const cents = (price) => Math.round(Number(price) * 100);

export const GLYPH = { higher: "▲", lower: "▼", same: "●", first: "●" };

/* The points, oldest first, each with how it compares with the point before:
 * `direction` is "first", "higher", "lower" or "same", and `diff` the difference in EUR. */
export function withChanges(points) {
  const sorted = [...(points ?? [])]
    .filter((point) => Number.isFinite(Number(point.p)) && /^\d{4}-\d{2}-\d{2}$/.test(point.d))
    .sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));
  return sorted.map((point, index) => {
    if (!index) return { ...point, direction: "first", diff: null, percent: null };
    const before = cents(sorted[index - 1].p);
    const now = cents(point.p);
    const change = now - before;
    return {
      ...point,
      direction: change > 0 ? "higher" : change < 0 ? "lower" : "same",
      diff: Math.abs(change) / 100,
      percent: before ? Math.round((Math.abs(change) / before) * 1000) / 10 : null,
    };
  });
}

export function priceText(price) {
  return Number(price).toFixed(2);
}

/* "▲ 2.33 EUR dearer (+23.3%)" - the direction is in words and a shape, not only a colour. */
export function changeText(row) {
  if (row.direction === "first") return "First price known";
  if (row.direction === "same") return "● Same as before";
  const word = row.direction === "higher" ? "dearer" : "cheaper";
  const percent = row.percent === null ? "" : ` (${row.direction === "higher" ? "+" : "−"}${row.percent}%)`;
  return `${GLYPH[row.direction]} ${priceText(row.diff)} EUR ${word}${percent}`;
}

export function sourceText(row) {
  return row.s === "order" ? "paid in an order" : "seen at eBag";
}

/* One line for a point: "2026-02-20 · 12.33 EUR · ▲ 2.33 EUR dearer (+23.3%) · paid in an order". */
export function rowText(row) {
  return [row.d, `${priceText(row.p)} EUR`, changeText(row), sourceText(row)].join(" · ");
}

/* The figures over the chart. `latest` is the newest point. */
export function summarize(rows) {
  if (!rows.length) return null;
  const prices = rows.map((row) => Number(row.p));
  const first = rows[0];
  const latest = rows[rows.length - 1];
  return {
    count: rows.length,
    first,
    latest,
    lowest: Math.min(...prices),
    highest: Math.max(...prices),
    overall: rows.length > 1 ? changeBetween(first, latest) : null,
  };
}

function changeBetween(a, b) {
  const before = cents(a.p);
  const change = cents(b.p) - before;
  return {
    direction: change > 0 ? "higher" : change < 0 ? "lower" : "same",
    diff: Math.abs(change) / 100,
    percent: before ? Math.round((Math.abs(change) / before) * 1000) / 10 : null,
  };
}

/* "Dearer than the first price by 1.50 EUR" for the headline, in words. */
export function overallText(summary) {
  if (!summary?.overall) return "";
  const { direction, diff } = summary.overall;
  if (direction === "same") return `The same as the first price known (${summary.first.d}).`;
  return `${priceText(diff)} EUR ${direction === "higher" ? "dearer" : "cheaper"} than the first price known (${summary.first.d}).`;
}

const DAY_MS = 86_400_000;
const dayNumber = (iso) => Math.round(Date.parse(`${iso}T00:00:00Z`) / DAY_MS);

/* Where to draw each point in a box of `width` x `height` (the plot area). Time runs
 * left to right in proportion to the days between prices; the price axis does not start at
 * zero (a line shows change), and a price that never changed is drawn in the middle. */
export function layout(rows, width, height) {
  if (!rows.length) return { points: [], min: 0, max: 0, ticks: [] };
  const prices = rows.map((row) => Number(row.p));
  let min = Math.min(...prices);
  let max = Math.max(...prices);
  if (max - min < 0.01) {
    min -= 0.5;
    max += 0.5;
  }
  const pad = (max - min) * 0.1;
  min = Math.max(0, min - pad);
  max += pad;
  const first = dayNumber(rows[0].d);
  const span = dayNumber(rows[rows.length - 1].d) - first;
  const points = rows.map((row, index) => ({
    row,
    x: span > 0 ? ((dayNumber(row.d) - first) / span) * width : rows.length > 1 ? (index / (rows.length - 1)) * width : width / 2,
    y: height - ((Number(row.p) - min) / (max - min)) * height,
  }));
  return { points, min, max, ticks: ticks(min, max, clamp(Math.floor(height / 40), 2, 6)) };
}

/* A few round values between `min` and `max` for the grid, as { value, label }. */
export function ticks(min, max, wanted) {
  const raw = (max - min) / wanted;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((s) => s >= raw) ?? raw;
  const out = [];
  for (let value = Math.ceil(min / step) * step; value <= max + 1e-9; value += step) {
    out.push({ value, label: priceText(value) });
  }
  return out;
}

/* The index of the point nearest an x position (in plot units). */
export function nearest(points, x) {
  let best = 0;
  points.forEach((point, index) => {
    if (Math.abs(point.x - x) < Math.abs(points[best].x - x)) best = index;
  });
  return best;
}

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

/* How the plot is drawn for this many prices in this much room (`width` of the plot area, px).
 * Few prices get big markers and their value written beside them; many get small markers, a
 * thinner line and only the notable ones (first, last, lowest, highest) marked, so the line
 * is not buried. */
export function plotStyle(count, width) {
  const room = width / Math.max(1, count - 1); // px between neighbours if evenly spread
  return {
    markerSize: count <= 8 ? 6 : count <= 30 ? 5 : count <= 80 ? 4 : 3,
    lineWidth: count <= 30 ? 2 : count <= 80 ? 1.5 : 1,
    allMarkers: count <= 1 || room >= 14,
    valueLabels: count <= 8 && room >= 44,
  };
}

/* Dates for the bottom axis: the dates of the prices themselves when there are few and they
 * are far enough apart to be read, otherwise evenly spread days, as many as fit in `width`.
 * Each is {x, label, anchor} where anchor is the SVG text-anchor. */
export function dateTicks(rows, width, minGap = 74) {
  if (!rows.length) return [];
  const { points } = layout(rows, width, 1);
  const anchorOf = (x) => (x < 30 ? "start" : x > width - 30 ? "end" : "middle");
  const apart = (list) => list.every((tick, i) => !i || tick.x - list[i - 1].x >= minGap);
  const own = [];
  for (const point of points) {
    const last = own[own.length - 1];
    if (!last || point.row.d !== last.label) own.push({ x: point.x, label: point.row.d });
  }
  if (own.length <= 6 && apart(own)) return own.map((tick) => ({ ...tick, anchor: anchorOf(tick.x) }));
  const first = dayNumber(rows[0].d);
  const span = dayNumber(rows[rows.length - 1].d) - first;
  if (span <= 0) return [{ x: width / 2, label: rows[0].d, anchor: "middle" }];
  const count = clamp(Math.floor(width / minGap) + 1, 2, 7);
  return Array.from({ length: count }, (_, i) => {
    const x = (i / (count - 1)) * width;
    const day = new Date((first + Math.round((span * i) / (count - 1))) * DAY_MS).toISOString().slice(0, 10);
    return { x, label: day, anchor: anchorOf(x) };
  });
}
