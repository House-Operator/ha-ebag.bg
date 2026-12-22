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
  return { points, min, max, ticks: ticks(min, max, 3) };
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
