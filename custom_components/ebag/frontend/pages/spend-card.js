/* The Overview's Spending card: what was spent this month, last month and so on, and the
 * graph per month in the popup. */

import { coinIcon } from "../components/icon.js";
import { el } from "../components/dom.js";
import { spendSummary, summaryLines } from "../lib/spend.js";

export function spendCard(app) {
  const spend = app._spend;
  const head = el("div", { class: "spend-head" }, coinIcon(32), el("h2", { textContent: "Spending" }));
  const card = el("section", { class: "card spend-card", aria: { label: "Spending" } }, head);
  if (!spend || spend.status === "loading") {
    card.append(el("div", { class: "hint", role: "status", textContent: "Adding up the orders…" }));
    return card;
  }
  if (spend.status === "error" && !spend.months.length) {
    card.append(el("div", { class: "status error", role: "alert", textContent: `The spending could not be loaded: ${spend.error}` }));
    return card;
  }
  const summary = spendSummary(spend.months, new Date());
  if (!summary) {
    card.append(el("div", { class: "hint", textContent: "No delivered order has been read yet, so there is nothing to add up." }));
    return card;
  }
  for (const line of summaryLines(summary)) {
    card.append(el("div", { class: "spend-line" },
      el("span", { textContent: line.label }),
      el("span", { class: "figure" }, line.value, el("span", { class: "note", textContent: line.note }))
    ));
  }
  card.append(
    el("div", { class: "hint", textContent: "By the day the orders were delivered, with delivery and discounts, for every account together." }),
    Object.assign(app._button("Show the graph per month", () => app._openSpend(), "primary", true), { id: "ebag-show-spend" })
  );
  return card;
}
