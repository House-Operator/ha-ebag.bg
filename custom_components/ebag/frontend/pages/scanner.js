/* The scanner page: camera or app scanner, manual entry, the "how many?" confirmation,
 * the unknown-barcode chooser and add by product ID. */

import { formatQuantity, roundQuantity } from "../lib/format.js";
import { STATE } from "../lib/scan-flow.js";
import { el } from "../components/dom.js";
import { productFinder } from "../components/product-finder.js";
import { trendLine } from "../components/trend.js";

export function addSheet(app) {
  const { product, quantity, inCart, barcode, note, error, busy } = app._add;
  const card = el("section", { class: "card sheet", aria: { label: "Confirm the product" } });
  const meta = [product.price_eur ? `${product.price_eur} EUR` : null, product.unit_weight_text]
    .filter(Boolean)
    .join(" · ");
  const info = el("div", { class: "info" },
    el("div", { class: "name", textContent: `${product.product_id} · ${product.name}` }),
    el("div", { class: "meta", textContent: meta })
  );
  const trend = trendLine(product.price_trend);
  if (trend) info.append(trend);
  if (!product.available) {
    info.append(el("div", { class: "unavailable", textContent: "Currently not available at eBag" }));
  }
  if (inCart) info.append(el("div", { class: "meta", textContent: `Already in the cart: ${formatQuantity(inCart)}` }));
  if (barcode) info.append(el("div", { class: "meta", textContent: `Barcode ${barcode}` }));
  if (note) info.append(el("div", { class: "meta", textContent: note }));

  const input = el("input", {
    type: "text",
    inputMode: "decimal",
    value: String(quantity),
    id: "ebag-add-quantity",
    disabled: busy,
    oninput: (ev) => app._setAddQuantity(ev.target.value),
  });
  input.addEventListener("keydown", (ev) => ev.key === "Enter" && !busy && app._confirmAdd());
  const step = (delta) => () => {
    const current = Number(String(app._add.quantity).replace(",", ".")) || 0;
    app._setAddQuantity(String(Math.max(1, roundQuantity(current + delta))), { render: true });
  };
  card.append(
    el("div", { class: "item" }, app._thumb(product.image_id, { productId: product.product_id, name: product.name }), info),
    el("h2", { textContent: "How many?" }),
    el("div", { class: "row stepper" }, app._button("−", step(-1), "", !busy), input, app._button("+", step(1), "", !busy)),
    ...(error ? [el("div", { class: "status error", role: "alert", textContent: error.message })] : []),
    el(
      "div",
      { class: "row" },
      app._button(busy ? "Adding…" : "Add to cart", () => app._confirmAdd(), "primary"),
      // Once the request is on its way to eBag it cannot be taken back.
      app._button("Cancel", () => app._cancelFlow(), "", !busy)
    )
  );
  return card;
}

export function scanCard(app, keepVideo) {
  const card = el("div", { class: "card" }, el("h2", {
    textContent: app._view === "barcodes" ? "Scan a barcode to map it" : "Scan a barcode",
  }));
  if (app._view === "scanner" && !app._pendingMap) card.append(flowState(app));
  const native = app._native;

  if (app._stream) {
    const video = keepVideo ?? el("video", { playsInline: true, muted: true, autoplay: true });
    video.setAttribute("playsinline", "");
    app._guideEl = el("div", { class: "guide" });
    app._coachEl = el("div", { class: "coach", textContent: "Starting the camera…" });
    app._liveEl = el("div", { class: "live", textContent: "Starting…" });
    const controls = el(
      "div",
      { class: "row" },
      app._button(app._torchOn ? "Light off" : "Light on", () => app._toggleTorch(), app._torchOn ? "primary" : "", true)
    );
    if (app._zoom) {
      controls.append(
        el("input", {
          type: "range",
          min: app._zoom.min,
          max: app._zoom.max,
          step: app._zoom.step,
          value: app._zoom.value,
          oninput: (ev) => app._applyZoom(ev.target.value),
        })
      );
    }
    controls.append(
      app._button("Stop camera", () => {
        app._stopCamera();
        app._render();
      }, "", true)
    );
    card.append(
      el("div", { class: "viewfinder" }, video, app._guideEl, app._coachEl),
      app._liveEl,
      controls
    );
  } else {
    const row = el("div", { class: "row" });
    if (native) {
      row.append(
        app._button(app._nativeOpen ? "Scanner open…" : "Scan with the app", () => app._openNative(), "primary"),
        app._button("Use the page camera", () => app._startCamera())
      );
    } else {
      row.append(app._button("Start camera", () => app._startCamera(), "primary"));
    }
    card.append(row);
    if (native) {
      card.append(
        el("label", { class: "check" },
          el("input", {
            type: "checkbox",
            checked: app._keepScanning,
            onchange: (ev) => {
              app._keepScanning = ev.target.checked;
            },
          }),
          " Open the scanner again after each item"
        )
      );
    }
  }

  const photo = el("input", { type: "file", accept: "image/*" });
  photo.setAttribute("capture", "environment");
  photo.hidden = true;
  photo.addEventListener("change", () => {
    const file = photo.files?.[0];
    photo.value = "";
    if (file) app._scanPhoto(file);
  });
  app._readEl = el("div", { class: "read", textContent: app._readText() });
  card.append(
    el("div", { class: "row" }, app._button("Take photo", () => photo.click()), photo),
    app._readEl
  );

  if (app._pendingMap) {
    card.append(
      el("div", { class: "status", textContent: `Scan the barcode of ${app._pendingMap.name}` }),
      el("div", { class: "row" }, app._button("Cancel", () => {
        app._pendingMap = null;
        app._render();
      }, "", true))
    );
  }

  const input = el("input", {
    placeholder: "Type or scan a barcode",
    inputMode: "numeric",
    value: app._codeDraft,
    oninput: (ev) => {
      app._codeDraft = ev.target.value;
    },
  });
  if (app._focusManual) {
    app._focusManual = false;
    setTimeout(() => input.focus());
  }
  const submit = () => {
    const value = input.value.trim();
    input.value = "";
    app._codeDraft = "";
    app._lastCode = ""; // a typed code is always intended
    app._onCode(value);
  };
  input.addEventListener("keydown", (ev) => ev.key === "Enter" && submit());
  card.append(el("div", { class: "row" }, input, app._button("Use", submit)));

  if (app._unknown && app._view === "scanner") card.append(unknownChooser(app));
  return card;
}

export function unknownChooser(app) {
  const barcode = app._unknown;
  const box = el("div", {}, el("h2", { textContent: `Map ${barcode} to:` }));
  for (const item of app._account?.items ?? []) {
    box.append(el("div", { class: "row" }, app._button(item.name, () => app._mapAndAdd(barcode, item.product_id))));
  }
  const search = el("input", {
    id: "ebag-map-search",
    type: "search",
    placeholder: "Search by name",
    value: app._finder("map").query,
    autocomplete: "off",
  });
  search.addEventListener("input", () => app._findLoad("map", search.value));
  box.append(
    el("label", { class: "sr-only", htmlFor: "ebag-map-search", textContent: "Search for the product" }),
    el("div", { class: "row" }, search),
    productFinder(app, "map", {
      title: "Found",
      actionLabel: "Map to this",
      onPick: (item) => app._mapAndAdd(barcode, item.product_id),
    })
  );
  const id = el("input", { placeholder: "or a product ID, e.g. 414458", inputMode: "numeric" });
  box.append(
    el("div", { class: "row" }, id, app._button("Map", () => id.value && app._mapAndAdd(barcode, id.value), "primary")),
    el("div", { class: "hint", textContent: "Not now? It stays on the Barcodes page to be mapped later." }),
    el("div", { class: "row" }, app._button("Map later", () => app._cancelFlow(), "", true))
  );
  return box;
}

const STATE_TEXT = {
  [STATE.IDLE]: "Ready. Nothing is added until you confirm it.",
  [STATE.SCANNING]: "Scanning. Nothing is added until you confirm it.",
  [STATE.IDENTIFYING]: "Looking the product up…",
  [STATE.UNMAPPED]: "This barcode is not mapped. Choose its product.",
  [STATE.AWAITING]: "Waiting for your confirmation. Nothing is added yet.",
  [STATE.ADDING]: "Adding to the cart…",
  [STATE.SUCCESS]: "Added to the cart.",
  [STATE.FAILED]: "Something went wrong. Nothing was added.",
  [STATE.CANCELLED]: "Cancelled. Nothing was added.",
};

/* Says where the scan flow is, so the person always knows whether anything was added. */
export function flowState(app) {
  const state = app._flow.state;
  const text = state === STATE.FAILED && app._flow.context.failedWhile === "add"
    ? "The product could not be added."
    : STATE_TEXT[state];
  return el("div", { class: `flow-state ${state}`, role: "status", textContent: text });
}

/* A failed lookup or add, with what the person can do. Never retried by itself. */
export function failedCard(app) {
  const { state, context } = app._flow;
  if (state !== STATE.FAILED || context.error?.kind === "misread") return null;
  const adding = context.failedWhile === "add";
  return el("section", { class: "card failure", aria: { label: "Failed" } },
    el("h2", { textContent: adding ? "Could not add the product" : "Could not find the product" }),
    ...(adding && context.product ? [el("div", { class: "name", textContent: `${context.product.product_id} · ${context.product.name}` })] : []),
    el("div", { class: "status error", role: "alert", textContent: context.error.message }),
    el("div", { class: "hint", textContent: adding ? "It was not added. Try again asks you to confirm first." : "Nothing was added." }),
    el("div", { class: "row" },
      app._button(adding ? "Try again" : "Scan again", () => app._retryFlow(), "primary", true),
      app._button("Dismiss", () => app._cancelFlow(), "", true)
    )
  );
}

export function productCard(app) {
  const input = el("input", {
    placeholder: "Product ID, e.g. 414458",
    inputMode: "numeric",
    value: app._productDraft,
    oninput: (ev) => {
      app._productDraft = ev.target.value;
    },
  });
  const lookup = () => {
    const id = app._productDraft.trim();
    if (!/^\d+$/.test(id)) return app._setStatus("A product ID is a number.", "error");
    app._productDraft = "";
    return app._lookupProduct(id);
  };
  input.addEventListener("keydown", (ev) => ev.key === "Enter" && lookup());
  return el("div", { class: "card" },
    el("h2", { textContent: "Add a product by ID" }),
    el("div", { class: "row" }, input, app._button("Find", lookup))
  );
}

/* The page: the confirmation sheet when a product is waiting, the scanner, add by ID. */
export function scannerPage(app, keepVideo) {
  return [...confirmationParts(app), scanCard(app, keepVideo), productCard(app)];
}

/* What the person has to decide about the product being added: its "how many?" sheet or the
 * failure. The cart page shows them too, so a product chosen there is confirmed there. */
export function confirmationParts(app) {
  const parts = [];
  if (app._add) parts.push(addSheet(app));
  const failure = failedCard(app);
  if (failure) parts.push(failure);
  return parts;
}
