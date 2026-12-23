/* Words for a past order: what each product cost, what it costs today, the totals, and what
 * became of a reorder. Pure functions; a figure that is not known is left out, not guessed. */

import { formatMoney, formatQuantity } from "./format.js";
import { formatOrderDate } from "./overview.js";

const cents = (value) => Math.round(Number(value) * 100);

/* "19/12/2026 · 72.05 EUR · 718A1BAFC21FA921 · 12 products", the text of one choice. */
export function orderOption(order) {
  const parts = [
    formatOrderDate(order.date) ?? order.date,
    order.total ? `${formatMoney(order.total)} EUR` : null,
    order.id,
    order.products === 1 ? "1 product" : `${order.products} products`,
  ];
  return parts.filter(Boolean).join(" · ");
}

/* How a difference in EUR reads, in words and a shape, so colour is never the only sign. */
export function changeWords(difference) {
  const change = cents(difference);
  if (!Number.isFinite(change) || change === 0) return { direction: "same", text: "● same price" };
  const amount = formatMoney(Math.abs(change) / 100);
  return change > 0
    ? { direction: "higher", text: `▲ ${amount} EUR dearer` }
    : { direction: "lower", text: `▼ ${amount} EUR cheaper` };
}

/* What was paid for a line: "2 × 1.79 EUR = 3.58 EUR". */
export function paidText(line) {
  const total = `${formatMoney(line.paid_total_eur)} EUR`;
  if (line.paid_unit_eur === null || line.paid_unit_eur === undefined) {
    return `${formatQuantity(Number(line.quantity))} for ${total}`;
  }
  return `${formatQuantity(Number(line.quantity))} × ${formatMoney(line.paid_unit_eur)} EUR = ${total}`;
}

const REASON = {
  gone: "No longer on eBag",
  out_of_stock: "Not in stock now",
  failed: "Could not be checked",
};

/* Today's side of a line once the prices were checked, or null before. `direction` is for
 * the colour class; `buyable` says whether it can go in the cart. */
export function todayText(line) {
  if (!line.status) return null;
  if (line.status !== "ok") {
    const back = line.status === "out_of_stock" && line.back_on ? ` · expected ${formatOrderDate(line.back_on) ?? line.back_on}` : "";
    return { direction: "unavailable", buyable: false, text: `${REASON[line.status] ?? "Not available"}${back}` };
  }
  if (line.current_total_eur === undefined || line.current_total_eur === null) {
    return { direction: "same", buyable: true, text: "In stock, no price shown" };
  }
  const change = changeWords(line.difference_eur);
  return {
    direction: change.direction,
    buyable: true,
    text: `Today ${formatQuantity(Number(line.quantity))} × ${formatMoney(line.current_unit_eur)} EUR = ${formatMoney(line.current_total_eur)} EUR · ${change.text}`,
  };
}

/* The lines of text under the product list. */
export function totalLines(detail) {
  const lines = [];
  const products = `${formatMoney(detail.lines_total)} EUR`;
  const orderTotal = detail.total && cents(detail.total) !== cents(detail.lines_total) ? ` (the order's total, with delivery and discounts, was ${formatMoney(detail.total)} EUR)` : "";
  lines.push(`Products paid: ${products}${orderTotal}`);
  if (!detail.checked) return lines;
  const all = detail.lines.length;
  lines.push(`${detail.buyable} of ${all} ${all === 1 ? "product" : "products"} can be bought today`);
  const change = changeWords(detail.difference_eur);
  lines.push(
    `Those cost ${formatMoney(detail.paid_buyable_eur)} EUR then and ${formatMoney(detail.current_buyable_eur)} EUR today: ${change.text.replace(/^[▲▼●] /, "")}`
  );
  const missing = [];
  if (detail.gone) missing.push(`${detail.gone} no longer on eBag`);
  if (detail.out_of_stock) missing.push(`${detail.out_of_stock} not in stock now`);
  if (detail.failed) missing.push(`${detail.failed} could not be checked`);
  if (missing.length) {
    lines.push(`Not counted: ${missing.join(", ")} (they cost ${formatMoney(detail.unavailable_paid_eur)} EUR then)`);
  }
  return lines;
}

/* The direction of the whole order's price change, for its colour; null before the check. */
export function totalDirection(detail) {
  return detail?.checked ? changeWords(detail.difference_eur).direction : null;
}

/* What the reorder did, as a headline and the lines that were not added. */
export function reorderSummary(results) {
  const added = results.filter((r) => r.status === "added");
  const problems = results.filter((r) => r.status !== "added");
  const head =
    added.length === 0
      ? "Nothing was added to the cart."
      : `Added ${added.length} ${added.length === 1 ? "product" : "products"} to the cart.`;
  const lines = problems.map((r) => {
    const what = REASON[r.status] ?? r.status;
    const back = r.status === "out_of_stock" && r.back_on ? `, expected ${formatOrderDate(r.back_on) ?? r.back_on}` : "";
    const error = r.status === "failed" && r.error ? `: ${r.error}` : "";
    return `${r.name}: ${what.charAt(0).toLowerCase()}${what.slice(1)}${back}${error}`;
  });
  return { head, lines, ok: added.length > 0 && problems.length === 0 };
}
