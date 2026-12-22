/* A small card with a figure: label, value and an optional note. */

import { el } from "./dom.js";

export function statCard(label, value, note = "") {
  return el("div", { class: "stat" },
    el("div", { class: "label", textContent: label }),
    el("div", { class: "value", textContent: String(value) }),
    note ? el("div", { class: "note", textContent: note }) : ""
  );
}
