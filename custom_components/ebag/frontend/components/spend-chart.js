/* What was spent at eBag, a bar for each month: the popup of the Overview's Spending card.
 * Bars start at zero, as bars must. The month that is not over has a lighter bar. A readout
 * names the month under the pointer or finger (or the arrow keys), and the same figures are
 * in a list below, so the picture is never the only way to read them. */

import { formatMoney } from "../lib/format.js";
import { fillMonths, monthKey, monthLabel, moneyTicks, moreLess, compare, readoutText, visibleMonths } from "../lib/spend.js";
import { el } from "./dom.js";

const SVG = "http://www.w3.org/2000/svg";
const DEFAULT_BOX = { width: 340, height: 220 };
const MARGIN = { left: 40, right: 12, top: 22, bottom: 30 };
const LABEL_ROOM = 44; // px a bar needs for its figure to be written over it

function svg(tag, attrs = {}, ...children) {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
  node.append(...children);
  return node;
}

export function spendHint(spend) {
  return spend?.status === "ok" && spend.months.length
    ? "What the delivered orders cost, in EUR, by the month they were delivered; the orders of every account together."
    : "What the delivered orders cost per month.";
}

/* Where each bar goes in a box, and what is written on the axes. Pure given the numbers. */
export function barLayout(rows, box) {
  const width = Math.max(120, box.width - MARGIN.left - MARGIN.right);
  const height = Math.max(80, box.height - MARGIN.top - MARGIN.bottom);
  const max = Math.max(...rows.map((row) => row.total), 1);
  const ticks = moneyTicks(max, Math.max(2, Math.floor(height / 45)));
  const top = Math.max(max, ticks[ticks.length - 1].value);
  const slot = width / rows.length;
  const barWidth = Math.max(3, Math.min(48, slot * 0.7));
  const bars = rows.map((row, index) => ({
    row,
    x: slot * index + (slot - barWidth) / 2,
    width: barWidth,
    height: (row.total / top) * height,
    center: slot * index + slot / 2,
  }));
  // A label on every k-th month, so that two never overlap.
  const every = Math.max(1, Math.ceil(46 / slot));
  return { width, height, top, ticks, bars, slot, every, valueLabels: slot >= LABEL_ROOM && rows.length <= 14 };
}

function draw(rows, selected, box, now, locale) {
  const layout = barLayout(rows, box);
  const picture = svg("svg", {
    class: "spend-plot",
    width: layout.width + MARGIN.left + MARGIN.right,
    height: layout.height + MARGIN.top + MARGIN.bottom,
    viewBox: `0 0 ${layout.width + MARGIN.left + MARGIN.right} ${layout.height + MARGIN.top + MARGIN.bottom}`,
    role: "img",
    "aria-label": `Spending per month, ${rows.length} months, from ${monthLabel(rows[0].month, locale)} to ${monthLabel(rows[rows.length - 1].month, locale)}. The list below has every figure.`,
  });
  const area = svg("g", { transform: `translate(${MARGIN.left} ${MARGIN.top})` });
  const y = (value) => layout.height - (value / layout.top) * layout.height;
  for (const tick of layout.ticks) {
    area.append(
      svg("line", { class: "grid", x1: 0, x2: layout.width, y1: y(tick.value), y2: y(tick.value) }),
      svg("text", { class: "tick", x: -6, y: y(tick.value) + 3.5, "text-anchor": "end" }, tick.label)
    );
  }
  area.append(svg("line", { class: "axis", x1: 0, x2: layout.width, y1: layout.height, y2: layout.height }));
  const thisMonth = monthKey(now);
  layout.bars.forEach((bar, index) => {
    const open = bar.row.month === thisMonth;
    area.append(
      svg("rect", {
        class: `bar${open ? " open" : ""}${index === selected ? " selected" : ""}`,
        x: bar.x,
        y: layout.height - Math.max(bar.height, bar.row.total > 0 ? 1 : 0),
        width: bar.width,
        height: Math.max(bar.height, bar.row.total > 0 ? 1 : 0),
        rx: Math.min(3, bar.width / 3),
      })
    );
    if (layout.valueLabels && bar.row.total > 0) {
      area.append(svg("text", { class: "plabel", x: bar.center, y: layout.height - bar.height - 5, "text-anchor": "middle" }, String(Math.round(bar.row.total))));
    }
    if (index % layout.every === 0) {
      const [year, month] = bar.row.month.split("-");
      const short = monthLabel(bar.row.month, locale).replace(/\s?\d{4}.*$/, "").replace(/\.$/, "");
      area.append(svg("text", { class: "tick", x: bar.center, y: layout.height + 14, "text-anchor": "middle" }, month === "01" || index === 0 ? `${short} ${year}` : short));
    }
  });
  picture.append(area);
  return { picture, layout, width: layout.width + MARGIN.left + MARGIN.right };
}

function legend(rows, now) {
  if (!rows.some((row) => row.month === monthKey(now))) return "";
  return el("div", { class: "legend" },
    el("span", { class: "legend-item" }, el("span", { class: "swatch", aria: { hidden: "true" } }), el("span", { textContent: "Month so far" })),
    el("span", { class: "legend-item" }, el("span", { class: "swatch full", aria: { hidden: "true" } }), el("span", { textContent: "Whole month" }))
  );
}

function list(rows, now, locale) {
  const table = el("table", { class: "price-table" },
    el("caption", { class: "sr-only", textContent: "Spending per month, newest first" }),
    el("thead", {}, el("tr", {}, ...["Month", "Spent", "Orders", "Change"].map((name) => el("th", { scope: "col", textContent: name }))))
  );
  const body = el("tbody");
  [...rows].reverse().forEach((row, index, reversed) => {
    const before = reversed[index + 1];
    const open = row.month === monthKey(now);
    body.append(el("tr", {},
      el("td", { textContent: `${monthLabel(row.month, locale)}${open ? " (so far)" : ""}` }),
      el("td", { textContent: `${formatMoney(row.total)} EUR` }),
      el("td", { textContent: String(row.orders) }),
      el("td", { textContent: before && !open ? moreLess(compare(row.total, before.total), monthLabel(before.month, locale)) : "" })
    ));
  });
  table.append(body);
  return el("details", { class: "price-list" }, el("summary", { textContent: `All ${rows.length} months as a list` }), el("div", { class: "table-wrap" }, table));
}

/* The chart, readout and list for the months. `app` has the range chosen. */
export function spendChart(app, months, now = new Date(), locale = undefined) {
  const filled = fillMonths(months, now);
  const range = app._spendRange;
  const rows = visibleMonths(filled, range);
  const root = el("div", { class: "price-chart spend-chart" });
  const total = rows.reduce((sum, row) => sum + row.total, 0);
  const orders = rows.reduce((sum, row) => sum + row.orders, 0);
  root.append(el("div", { class: "price-facts" },
    el("div", { class: "price-now" }, el("span", { class: "big", textContent: `${formatMoney(total)} EUR` }), el("span", { class: "hint", textContent: ` in ${rows.length} ${rows.length === 1 ? "month" : "months"}` })),
    el("div", { class: "hint", textContent: `${orders} ${orders === 1 ? "order" : "orders"}, ${formatMoney(total / rows.length)} EUR a month on average.` })
  ));
  if (filled.length > 12) {
    const button = app._button(range === "all" ? "Show the last 12 months" : `Show all ${filled.length} months`, () => app._setSpendRange(range === "all" ? "12" : "all"), "", true);
    button.id = "ebag-spend-range";
    root.append(button);
  }
  let selected = rows.length - 1;
  let box = DEFAULT_BOX;
  let chart = draw(rows, selected, box, now, locale);
  const status = el("div", { class: "price-readout", role: "status", "aria-live": "polite", textContent: readoutText(rows[selected], rows[selected - 1], now, locale) });
  const select = (index) => {
    selected = Math.max(0, Math.min(rows.length - 1, index));
    chart.picture.querySelectorAll(".bar").forEach((bar, i) => bar.classList.toggle("selected", i === selected));
    status.textContent = readoutText(rows[selected], rows[selected - 1], now, locale);
  };
  const wrap = el("div", {
    class: "price-plot-wrap spend-wrap",
    tabIndex: 0,
    role: "group",
    aria: { label: "Spending chart. Use the left and right arrow keys to move between months." },
  });
  const at = (event) => {
    const rect = chart.picture.getBoundingClientRect();
    const scale = chart.width / (rect.width || 1);
    const x = (event.clientX - rect.left) * scale - MARGIN.left;
    select(Math.floor(x / chart.layout.slot));
  };
  wrap.addEventListener("pointermove", at);
  wrap.addEventListener("pointerdown", at);
  wrap.addEventListener("keydown", (event) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, PageUp: -3, PageDown: 3 }[event.key];
    if (step) select(selected + step);
    else if (event.key === "Home") select(0);
    else if (event.key === "End") select(rows.length - 1);
    else return;
    event.preventDefault();
  });
  wrap.append(chart.picture);
  if (typeof ResizeObserver === "function") {
    const watcher = new ResizeObserver(() => {
      if (!wrap.isConnected) {
        watcher.disconnect();
        return;
      }
      const next = { width: Math.round(wrap.clientWidth), height: Math.round(wrap.clientHeight) };
      if (next.width < 120 || next.height < 100) return;
      if (Math.abs(next.width - box.width) < 2 && Math.abs(next.height - box.height) < 2) return;
      box = next;
      chart = draw(rows, selected, box, now, locale);
      wrap.replaceChildren(chart.picture);
    });
    watcher.observe(wrap);
  }
  root.append(wrap, status, legend(rows, now), list(rows, now, locale));
  return root;
}

/* What the popup holds: the chart, or why there is none. */
export function spendBody(app) {
  const spend = app._spend;
  if (!spend || spend.status === "loading") return el("div", { class: "hint", role: "status", textContent: "Loading the spending…" });
  if (spend.status === "error") {
    return el("div", {},
      el("div", { class: "status error", role: "alert", textContent: `The spending could not be loaded: ${spend.error}` }),
      app._button("Try again", () => app._loadSpend(), "", true)
    );
  }
  if (!spend.months.length) {
    return el("div", { class: "hint", textContent: "No delivered order has been read yet, so there is nothing to add up." });
  }
  return spendChart(app, spend.months);
}
