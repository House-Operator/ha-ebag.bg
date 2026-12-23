/* Small pictures drawn here (no files to load). */

const SVG = "http://www.w3.org/2000/svg";

function svg(tag, attrs = {}) {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
  return node;
}

/* A coin with a euro sign, for what was spent. Decoration: it says nothing the text does not. */
export function coinIcon(size = 32) {
  const picture = svg("svg", { class: "icon", width: size, height: size, viewBox: "0 0 32 32", "aria-hidden": "true", focusable: "false" });
  picture.append(
    svg("circle", { cx: 16, cy: 16, r: 14, class: "icon-fill" }),
    svg("circle", { cx: 16, cy: 16, r: 14, fill: "none", class: "icon-ring", "stroke-width": 2 }),
    svg("path", { d: "M21 11.5a6 6 0 1 0 0 9M8.5 14.2h8.5M8.5 17.8h8.5", fill: "none", class: "icon-mark", "stroke-width": 2.2, "stroke-linecap": "round" })
  );
  return picture;
}
