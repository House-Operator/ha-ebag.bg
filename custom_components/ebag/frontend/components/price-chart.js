/* The price history of a product: a line that is green where the price fell and red where
 * it rose, a readout of the point under the finger or the pointer, and the same prices as a
 * list. Colour is never the only sign: rises and falls also have their own shape (▲ ▼) and
 * words, and the list has every figure. */

import { GLYPH, changeText, layout, nearest, overallText, priceText, rowText, sourceText, summarize, withChanges } from "../lib/price-chart.js";
import { el } from "./dom.js";

const SVG = "http://www.w3.org/2000/svg";
const W = 300; // the plot area, in drawing units; the picture scales to the width it has
const H = 130;
const MARGIN = { left: 40, right: 12, top: 10, bottom: 24 };
const MANY = 30; // past this many points only the notable ones get a marker

function svg(tag, attrs = {}, ...children) {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
  node.append(...children);
  return node;
}

/* A marker: a triangle for a rise or a fall, a dot otherwise. 8px or more, with a ring in
 * the surface colour so neighbours stay apart. */
function marker(point, selected) {
  const { direction } = point.row;
  const size = selected ? 6.5 : 5;
  const attrs = { class: `mark ${direction}${selected ? " selected" : ""}`, "stroke-width": 2 };
  if (direction === "higher") {
    return svg("path", { ...attrs, d: `M${point.x} ${point.y - size} L${point.x + size} ${point.y + size * 0.8} L${point.x - size} ${point.y + size * 0.8} Z` });
  }
  if (direction === "lower") {
    return svg("path", { ...attrs, d: `M${point.x} ${point.y + size} L${point.x + size} ${point.y - size * 0.8} L${point.x - size} ${point.y - size * 0.8} Z` });
  }
  return svg("circle", { ...attrs, cx: point.x, cy: point.y, r: size - 0.5 });
}

function plot(rows, selected) {
  const { points, ticks, min, max } = layout(rows, W, H);
  const picture = svg("svg", {
    class: "price-plot",
    viewBox: `0 0 ${W + MARGIN.left + MARGIN.right} ${H + MARGIN.top + MARGIN.bottom}`,
    role: "img",
    "aria-label": `Price line of ${rows.length} prices, from ${rows[0].d} to ${rows[rows.length - 1].d}. The list below has every price.`,
  });
  const area = svg("g", { transform: `translate(${MARGIN.left} ${MARGIN.top})` });
  const y = (value) => H - ((value - min) / (max - min)) * H;
  for (const tick of ticks) {
    area.append(
      svg("line", { class: "grid", x1: 0, x2: W, y1: y(tick.value), y2: y(tick.value) }),
      svg("text", { class: "tick", x: -6, y: y(tick.value) + 3.5, "text-anchor": "end" }, tick.label)
    );
  }
  area.append(
    svg("line", { class: "axis", x1: 0, x2: W, y1: H, y2: H }),
    svg("text", { class: "tick", x: 0, y: H + 16, "text-anchor": "start" }, rows[0].d)
  );
  if (rows.length > 1) {
    area.append(svg("text", { class: "tick", x: W, y: H + 16, "text-anchor": "end" }, rows[rows.length - 1].d));
  }
  // Each stretch takes the colour of the change that ends it.
  for (let i = 1; i < points.length; i += 1) {
    area.append(
      svg("line", {
        class: `seg ${points[i].row.direction}`,
        x1: points[i - 1].x,
        y1: points[i - 1].y,
        x2: points[i].x,
        y2: points[i].y,
      })
    );
  }
  const crosshair = svg("line", { class: "cross", y1: 0, y2: H });
  area.append(crosshair);
  const marks = svg("g");
  area.append(marks);
  const lowest = Math.min(...rows.map((row) => Number(row.p)));
  const highest = Math.max(...rows.map((row) => Number(row.p)));
  const notable = (point, index) =>
    rows.length <= MANY || index === 0 || index === rows.length - 1 || Number(point.row.p) === lowest || Number(point.row.p) === highest;
  const draw = (index) => {
    const x = points[index].x;
    crosshair.setAttribute("x1", x);
    crosshair.setAttribute("x2", x);
    marks.replaceChildren(
      ...points.filter((point, i) => i !== index && notable(point, i)).map((point) => marker(point, false)),
      marker(points[index], true)
    );
  };
  draw(selected);
  picture.append(area);
  return { picture, points, draw, area };
}

function readout(rows, index) {
  const row = rows[index];
  return [`${row.d}`, `${priceText(row.p)} EUR`, changeText(row), sourceText(row)].join(" · ");
}

function legend() {
  const item = (cls, glyph, text) =>
    el("span", { class: "legend-item" }, el("span", { class: `key ${cls}`, textContent: glyph, aria: { hidden: "true" } }), el("span", { textContent: text }));
  return el("div", { class: "legend" },
    item("higher", GLYPH.higher, "Dearer than before"),
    item("lower", GLYPH.lower, "Cheaper than before"),
    item("same", GLYPH.same, "Same, or the first price")
  );
}

/* The same prices as words and figures, newest first, for those who do not use the picture. */
function priceList(rows) {
  const table = el("table", { class: "price-table" },
    el("caption", { class: "sr-only", textContent: "Prices over time, newest first" }),
    el("thead", {}, el("tr", {}, ...["Date", "Price", "Change", "Source"].map((name) => el("th", { scope: "col", textContent: name }))))
  );
  const body = el("tbody");
  for (const row of [...rows].reverse()) {
    body.append(
      el("tr", {},
        el("td", { textContent: row.d }),
        el("td", { textContent: `${priceText(row.p)} EUR` }),
        el("td", {}, el("span", { class: `key ${row.direction}`, textContent: GLYPH[row.direction], aria: { hidden: "true" } }), document.createTextNode(` ${changeText(row).replace(/^[▲▼●] /, "")}`)),
        el("td", { textContent: sourceText(row) })
      )
    );
  }
  table.append(body);
  return el("details", { class: "price-list" }, el("summary", { textContent: `All ${rows.length} prices as a list` }), el("div", { class: "table-wrap" }, table));
}

/* `points` are the prices as the server sends them ({d, p, s}). */
export function priceChart(points) {
  const rows = withChanges(points);
  if (!rows.length) {
    return el("div", { class: "hint", textContent: "No price is known for this product yet. Prices are read from your orders and noted when eBag shows them." });
  }
  const summary = summarize(rows);
  const root = el("div", { class: "price-chart" });
  const facts = el("div", { class: "price-facts" },
    el("div", { class: "price-now" }, el("span", { class: "big", textContent: `${priceText(summary.latest.p)} EUR` }), el("span", { class: "hint", textContent: ` on ${summary.latest.d}` })),
    el("div", { class: "hint", textContent: rows.length > 1 ? `Lowest ${priceText(summary.lowest)} · highest ${priceText(summary.highest)} EUR · ${rows.length} prices. ${overallText(summary)}` : "Only one price is known so far." })
  );
  root.append(facts);
  if (rows.length === 1) {
    root.append(el("div", { class: "hint", textContent: rowText(rows[0]) }));
    return root;
  }
  let selected = rows.length - 1;
  const chart = plot(rows, selected);
  const status = el("div", { class: "price-readout", role: "status", "aria-live": "polite", textContent: readout(rows, selected) });
  const select = (index) => {
    selected = Math.max(0, Math.min(rows.length - 1, index));
    chart.draw(selected);
    status.textContent = readout(rows, selected);
  };
  const wrap = el("div", {
    class: "price-plot-wrap",
    tabIndex: 0,
    role: "group",
    aria: { label: "Price chart. Use the left and right arrow keys to move between prices." },
  });
  const at = (event) => {
    const box = chart.picture.getBoundingClientRect();
    const scale = (W + MARGIN.left + MARGIN.right) / (box.width || 1);
    select(nearest(chart.points, (event.clientX - box.left) * scale - MARGIN.left));
  };
  wrap.addEventListener("pointermove", at);
  wrap.addEventListener("pointerdown", at);
  wrap.addEventListener("keydown", (event) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, PageUp: -5, PageDown: 5 }[event.key];
    if (step) select(selected + step);
    else if (event.key === "Home") select(0);
    else if (event.key === "End") select(rows.length - 1);
    else return;
    event.preventDefault();
  });
  wrap.append(chart.picture);
  root.append(wrap, status, legend(), priceList(rows));
  return root;
}
