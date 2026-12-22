/* "Higher / lower than last time" for a price. */

import { el } from "./dom.js";

/* Says whether the current price is higher or lower than when the product was last
 * bought. The current price is always eBag's; the earlier one is from the order history. */
export function trendLine(trend) {
  if (!trend) return null;
  const diff = Math.abs(Number(trend.diff_eur)).toFixed(2);
  const since = `${trend.last_paid_eur} EUR on ${trend.last_paid_date}`;
  const text = {
    higher: `▲ ${diff} EUR dearer than last time (${since})`,
    lower: `▼ ${diff} EUR cheaper than last time (${since})`,
    same: `Same price as last time (${since})`,
  }[trend.direction];
  const percent = trend.direction === "same" ? "" : ` (${trend.diff_percent > 0 ? "+" : ""}${trend.diff_percent}%)`;
  return el("div", {
    class: `trend ${trend.direction}`,
    textContent: text + percent,
    title: `Lowest known ${trend.lowest_eur} EUR, highest ${trend.highest_eur} EUR`,
  });
}
