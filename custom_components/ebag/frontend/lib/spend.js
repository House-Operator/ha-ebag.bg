/* Spending per month, worked out from `ebag/spend`: what the delivered orders cost by the month
 * they were delivered. Pure functions; `now` is a Date so the results can be tested. */

import { formatMoney } from "./format.js";

const pad = (number) => String(number).padStart(2, "0");

/* "2026-12" for a Date. */
export function monthKey(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}`;
}

/* The month `count` months after (or before, when negative) a month key. */
export function shiftMonth(key, count) {
  const [year, month] = key.split("-").map(Number);
  const index = year * 12 + (month - 1) + count;
  return `${Math.floor(index / 12)}-${pad((index % 12) + 1)}`;
}

/* "Dec 2026" in the person's language. */
export function monthLabel(key, locale) {
  const [year, month] = key.split("-").map(Number);
  return new Date(year, month - 1, 1).toLocaleDateString(locale, { month: "short", year: "numeric" });
}

/* Every month from the first one with an order to `now`, none left out: a month with no order
 * has 0. Each is {month, total (a number, EUR), orders}. */
export function fillMonths(months, now) {
  const known = new Map((months ?? []).map((m) => [m.month, { month: m.month, total: Number(m.total), orders: m.orders }]));
  if (!known.size) return [];
  const first = [...known.keys()].sort()[0];
  const last = monthKey(now);
  const filled = [];
  for (let key = first; key <= last; key = shiftMonth(key, 1)) {
    filled.push(known.get(key) ?? { month: key, total: 0, orders: 0 });
  }
  return filled;
}

/* The months the chart shows: the last twelve, or all. */
export function visibleMonths(filled, range) {
  return range === "all" ? filled : filled.slice(-12);
}

/* How a month compares with the one before it: {direction: "more"|"less"|"same", diff}. */
export function compare(now, before) {
  const diff = Math.round((now - before) * 100) / 100;
  return { direction: diff > 0 ? "more" : diff < 0 ? "less" : "same", diff: Math.abs(diff) };
}

export function moreLess(change, than) {
  if (change.direction === "same") return `● the same as ${than}`;
  const glyph = change.direction === "more" ? "▲" : "▼";
  return `${glyph} ${formatMoney(change.diff)} EUR ${change.direction} than ${than}`;
}

const ordersText = (count) => (count === 1 ? "1 order" : `${count} orders`);

/* The figures of the Overview card. Months before the first order are not counted, so a
 * history of three months does not give an average over twelve. */
export function spendSummary(months, now, locale) {
  const filled = fillMonths(months, now);
  if (!filled.length) return null;
  const byMonth = new Map(filled.map((m) => [m.month, m]));
  const key = monthKey(now);
  const month = (name) => byMonth.get(name) ?? null;
  const current = month(key);
  const previousKey = shiftMonth(key, -1);
  const previous = month(previousKey);
  const beforePrevious = month(shiftMonth(key, -2));
  const lastYear = month(shiftMonth(key, -12));
  const year = String(now.getFullYear());
  const thisYear = filled.filter((m) => m.month.startsWith(year));
  const complete = filled.filter((m) => m.month < key).slice(-12);
  const total = (list) => list.reduce((sum, m) => sum + m.total, 0);
  return {
    current,
    previous,
    previousChange: previous && beforePrevious ? compare(previous.total, beforePrevious.total) : null,
    previousChangeThan: beforePrevious ? monthLabel(beforePrevious.month, locale) : null,
    lastYear,
    year: { label: year, total: total(thisYear), orders: thisYear.reduce((n, m) => n + m.orders, 0) },
    twelve: complete.length
      ? { months: complete.length, total: total(complete), average: total(complete) / complete.length }
      : null,
    labels: { current: monthLabel(key, locale), previous: monthLabel(previousKey, locale), lastYear: monthLabel(shiftMonth(key, -12), locale) },
  };
}

/* The lines of text of the Overview card. */
export function summaryLines(summary) {
  if (!summary) return [];
  const money = (value) => `${formatMoney(value)} EUR`;
  const lines = [];
  lines.push({
    label: `This month (${summary.labels.current})`,
    value: money(summary.current?.total ?? 0),
    note: `${ordersText(summary.current?.orders ?? 0)} so far`,
  });
  if (summary.previous) {
    lines.push({
      label: `Previous month (${summary.labels.previous})`,
      value: money(summary.previous.total),
      note: [ordersText(summary.previous.orders), summary.previousChange ? moreLess(summary.previousChange, summary.previousChangeThan) : null].filter(Boolean).join(" · "),
    });
  }
  if (summary.lastYear) {
    lines.push({
      label: `Same month last year (${summary.labels.lastYear})`,
      value: money(summary.lastYear.total),
      note: ordersText(summary.lastYear.orders),
    });
  }
  if (summary.twelve) {
    lines.push({
      label: summary.twelve.months === 12 ? "Last 12 months" : `Last ${summary.twelve.months} months`,
      value: money(summary.twelve.total),
      note: `${money(summary.twelve.average)} a month`,
    });
  }
  lines.push({ label: `This year (${summary.year.label})`, value: money(summary.year.total), note: ordersText(summary.year.orders) });
  return lines;
}

/* Round values for the grid, from 0, as {value, label} with whole euros. */
export function moneyTicks(max, wanted) {
  if (!(max > 0)) return [{ value: 0, label: "0" }];
  const raw = max / Math.max(1, wanted);
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((s) => s >= raw) ?? raw;
  const out = [];
  for (let value = 0; value <= max + 1e-9; value += step) out.push({ value, label: String(Math.round(value)) });
  return out;
}

/* The line a chart reads out for a month; `before` is the month before it, when there is one. */
export function readoutText(row, before, now, locale) {
  const label = monthLabel(row.month, locale);
  const parts = [label, `${formatMoney(row.total)} EUR`, ordersText(row.orders)];
  if (row.month === monthKey(now)) parts.push("month not over");
  if (before) parts.push(moreLess(compare(row.total, before.total), monthLabel(before.month, locale)));
  return parts.join(" · ");
}
