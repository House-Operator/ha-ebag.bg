/* The barcodes page: map a code to a product, codes waiting to be mapped, cart lines
 * without a barcode, and everything that is mapped. */

import { el } from "../components/dom.js";
import { MAPPING_FILTERS, countsByProduct, visibleMappings } from "../lib/mappings.js";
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
      app._thumb(item.image_id, { productId: item.product_id, name: item.name }),
      el("div", { class: "info" },
        el("div", { class: "name", textContent: item.name }),
        el("div", { class: "meta", textContent: `Product ${item.product_id}` })
      ),
      app._button("Scan code", () => app._scanFor(item))
    ));
  }
  return card;
}

function editForm(app, m) {
  const ui = app._mappingUi;
  const barcode = el("input", {
    id: "ebag-edit-barcode",
    value: ui.draft.barcode,
    inputMode: "numeric",
    "aria-label": "Barcode",
    oninput: (ev) => {
      ui.draft.barcode = ev.target.value;
    },
  });
  const product = el("input", {
    id: "ebag-edit-product",
    value: ui.draft.product,
    inputMode: "numeric",
    "aria-label": "Product ID",
    oninput: (ev) => {
      ui.draft.product = ev.target.value;
    },
  });
  const save = () => {
    const code = ui.draft.barcode.trim();
    const id = ui.draft.product.trim();
    if (!code) return app._setStatus("A barcode cannot be empty.", "error");
    if (!/^\d+$/.test(id)) return app._setStatus("A product ID is a number.", "error");
    const changes = {};
    if (code !== m.barcode) changes.newBarcode = code;
    if (Number(id) !== m.product_id) changes.productId = id;
    if (!Object.keys(changes).length) {
      ui.editing = null;
      return app._render();
    }
    return app._act(() => app._editMapping(m.barcode, changes));
  };
  for (const input of [barcode, product]) input.addEventListener("keydown", (ev) => ev.key === "Enter" && save());
  return el("div", { class: "edit" },
    el("label", { htmlFor: "ebag-edit-barcode", textContent: "Barcode" }),
    el("div", { class: "row" }, barcode),
    el("label", { htmlFor: "ebag-edit-product", textContent: "Product ID" }),
    el("div", { class: "row" }, product),
    el("div", { class: "row" },
      app._button("Save", save, "primary"),
      app._button("Cancel", () => {
        ui.editing = null;
        app._render();
      }, "", true)
    )
  );
}

function mappingRow(app, m, counts) {
  const ui = app._mappingUi;
  const info = el("div", { class: "info" },
    el("div", { class: "name", textContent: m.name }),
    el("div", { class: "meta" }, el("span", { class: "code", textContent: m.barcode }), ` → product ${m.product_id}`)
  );
  if (counts.get(m.product_id) > 1) {
    info.append(el("div", { class: "meta", textContent: `This product has ${counts.get(m.product_id)} barcodes.` }));
  }
  if (ui.editing === m.barcode) {
    info.append(editForm(app, m));
  } else if (ui.removing === m.barcode) {
    info.append(
      el("div", { class: "status", role: "alert", textContent: `Remove ${m.barcode}? Scanning it will ask for a product again.` }),
      el("div", { class: "row" },
        app._button("Remove", () => app._unmap(m.barcode), "danger"),
        app._button("Keep", () => {
          ui.removing = null;
          app._render();
        }, "", true)
      )
    );
  } else {
    info.append(
      el("div", { class: "row" },
        app._button("Edit", () => {
          ui.editing = m.barcode;
          ui.removing = null;
          ui.draft = { barcode: m.barcode, product: String(m.product_id) };
          app._render();
        }, "", true),
        app._button("Remove", () => {
          ui.removing = m.barcode;
          ui.editing = null;
          app._render();
        }, "danger", true)
      )
    );
  }
  return el("div", { class: "item" }, app._thumb(m.image_id ?? null, { productId: m.product_id, name: m.name }), info);
}

/* Everything that is mapped: search, filter, edit and remove. Search and filter update the
 * list in place, so typing is not interrupted. */
export function mappingsCard(app) {
  const mappings = app._overview.mappings;
  const ui = app._mappingUi;
  const counts = countsByProduct(mappings);
  const card = el("section", { class: "card", aria: { label: "Mapped barcodes" } },
    el("h2", { textContent: `Mapped barcodes (${mappings.length})` })
  );
  if (!mappings.length) {
    card.append(el("div", { class: "hint", textContent: "Nothing mapped yet." }));
    return card;
  }
  const list = el("div", { class: "mapping-list" });
  const note = el("div", { class: "hint", role: "status" });
  const refresh = () => {
    const shown = visibleMappings(mappings, ui);
    note.textContent = shown.length === mappings.length ? "" : `Showing ${shown.length} of ${mappings.length}.`;
    list.replaceChildren(
      ...(shown.length
        ? shown.map((m) => mappingRow(app, m, counts))
        : [el("div", { class: "hint", textContent: "No barcode matches." })])
    );
  };
  const search = el("input", {
    id: "ebag-mapping-search",
    type: "search",
    placeholder: "Search by barcode, name or product ID",
    value: ui.query,
    autocomplete: "off",
  });
  search.addEventListener("input", () => {
    ui.query = search.value;
    refresh();
  });
  const filter = el("select", { id: "ebag-mapping-filter" },
    ...MAPPING_FILTERS.map((option) =>
      el("option", { value: option.value, textContent: option.label, selected: option.value === ui.filter })
    )
  );
  filter.addEventListener("change", () => {
    ui.filter = filter.value;
    refresh();
  });
  card.append(
    el("div", { class: "toolbar catalog-toolbar" },
      el("label", { class: "sr-only", htmlFor: "ebag-mapping-search", textContent: "Search the barcodes" }),
      search,
      el("label", { class: "sr-only", htmlFor: "ebag-mapping-filter", textContent: "Show" }),
      filter
    ),
    note,
    list
  );
  refresh();
  return card;
}

export function barcodesPage(app, keepVideo) {
  return [
    scanCard(app, keepVideo),
    // Right under the scanner: this is what is used when an order is received.
    catalogCard(app),
    mapCard(app),
    unknownCard(app),
    unmappedItemsCard(app),
    mappingsCard(app),
  ];
}
