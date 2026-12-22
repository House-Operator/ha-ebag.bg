/* The barcodes page: map a code to a product, codes waiting to be mapped, cart lines
 * without a barcode, and everything that is mapped. */

import { el } from "../components/dom.js";
import { catalogCard } from "./catalog.js";
import { scanCard } from "./scanner.js";

export function mapCard(app) {
  const draft = app._mapDraft;
  const barcode = el("input", {
    placeholder: "Barcode",
    inputMode: "numeric",
    value: draft.barcode,
    oninput: (ev) => {
      draft.barcode = ev.target.value;
    },
  });
  const product = el("input", {
    placeholder: "Product ID, e.g. 414458",
    inputMode: "numeric",
    value: draft.product,
    oninput: (ev) => {
      draft.product = ev.target.value;
    },
  });
  const submit = () => {
    const code = draft.barcode.trim();
    const id = draft.product.trim();
    if (!code) return app._setStatus("Scan or type a barcode first.", "error");
    if (!/^\d+$/.test(id)) return app._setStatus("A product ID is a number.", "error");
    return app._act(() => app._map(code, id));
  };
  for (const input of [barcode, product]) input.addEventListener("keydown", (ev) => ev.key === "Enter" && submit());
  const card = el("div", { class: "card" },
    el("h2", { textContent: "Map a barcode" }),
    el("div", { class: "row" }, barcode),
    el("div", { class: "row" }, product, cartPicker(app, (id) => {
      draft.product = String(id);
      app._render();
    })),
    el("div", { class: "row" }, app._button("Map", submit, "primary"))
  );
  return card;
}

export function cartPicker(app, onPick) {
  const items = app._account?.items ?? [];
  const select = el("select", {
    disabled: app._working || !items.length,
    onchange: (ev) => ev.target.value && onPick(Number(ev.target.value)),
  });
  select.append(el("option", { value: "", textContent: "or pick from the cart" }));
  for (const item of items) select.append(el("option", { value: String(item.product_id), textContent: item.name }));
  return select;
}

export function unknownCard(app) {
  const unknown = app._overview.unknown ?? [];
  const card = el("div", { class: "card" }, el("h2", { textContent: `Waiting to be mapped (${unknown.length})` }));
  if (!unknown.length) {
    card.append(el("div", { class: "hint", textContent: "Codes that are scanned but not mapped show up here." }));
  }
  for (const item of unknown) {
    const input = el("input", {
      placeholder: "Product ID",
      inputMode: "numeric",
      value: app._unknownDrafts.get(item.barcode) ?? "",
      oninput: (ev) => app._unknownDrafts.set(item.barcode, ev.target.value),
    });
    const map = () => {
      const id = (app._unknownDrafts.get(item.barcode) ?? "").trim();
      if (!/^\d+$/.test(id)) return app._setStatus("A product ID is a number.", "error");
      return app._act(() => app._map(item.barcode, id));
    };
    input.addEventListener("keydown", (ev) => ev.key === "Enter" && map());
    const seen = new Date(item.seen);
    const when = Number.isNaN(seen.getTime()) ? "" : ` · last ${seen.toLocaleString()}`;
    card.append(el("div", { class: "item" },
      el("div", { class: "info" },
        el("div", { class: "name code", textContent: item.barcode }),
        el("div", { class: "meta", textContent: `Scanned ${item.count}×${when}` }),
        el("div", { class: "row" }, input, cartPicker(app, (id) => {
          app._unknownDrafts.set(item.barcode, String(id));
          app._render();
        })),
        el("div", { class: "row" },
          app._button("Map", map, "primary"),
          app._button("Dismiss", () => app._forgetUnknown(item.barcode), "danger")
        )
      )
    ));
  }
  return card;
}

export function unmappedItemsCard(app) {
  const items = (app._account?.items ?? []).filter((item) => !item.barcode);
  if (!items.length) return el("div");
  const card = el("div", { class: "card" }, el("h2", { textContent: "Cart items without a barcode" }));
  for (const item of items) {
    card.append(el("div", { class: "item" },
      app._thumb(item.image_id),
      el("div", { class: "info" },
        el("div", { class: "name", textContent: item.name }),
        el("div", { class: "meta", textContent: `Product ${item.product_id}` })
      ),
      app._button("Scan code", () => app._scanFor(item))
    ));
  }
  return card;
}

export function mappingsCard(app) {
  const mappings = app._overview.mappings;
  const card = el("div", { class: "card" }, el("h2", { textContent: `Mapped barcodes (${mappings.length})` }));
  if (!mappings.length) card.append(el("div", { class: "hint", textContent: "Nothing mapped yet." }));
  for (const m of mappings) {
    card.append(el("div", { class: "item" },
      app._thumb(m.image_id ?? null),
      el("div", { class: "info" },
        el("div", { class: "name", textContent: m.name }),
        el("div", { class: "meta" }, el("span", { class: "code", textContent: m.barcode }), ` → product ${m.product_id}`)
      ),
      app._button("Remove", () => app._unmap(m.barcode), "danger")
    ));
  }
  return card;
}

export function barcodesPage(app, keepVideo) {
  return [
    scanCard(app, keepVideo),
    mapCard(app),
    unknownCard(app),
    catalogCard(app),
    unmappedItemsCard(app),
    mappingsCard(app),
  ];
}
