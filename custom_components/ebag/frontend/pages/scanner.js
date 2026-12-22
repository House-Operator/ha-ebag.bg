/* The scanner page: camera or app scanner, manual entry, the "how many?" confirmation,
 * the unknown-barcode chooser and add by product ID. */

import { formatQuantity, roundQuantity } from "../lib/format.js";
import { el } from "../components/dom.js";
import { trendLine } from "../components/trend.js";

export function addSheet(app) {
  const { product, quantity, inCart, barcode, note } = app._add;
  const card = el("div", { class: "card sheet" });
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
    oninput: (ev) => {
      app._add.quantity = ev.target.value;
    },
  });
  input.addEventListener("keydown", (ev) => ev.key === "Enter" && app._confirmAdd());
  const step = (delta) => () => {
    const current = Number(String(app._add.quantity).replace(",", ".")) || 0;
    app._add.quantity = String(Math.max(1, roundQuantity(current + delta)));
    app._render();
  };
  card.append(
    el("div", { class: "item" }, app._thumb(product.image_id), info),
    el("h2", { textContent: "How many?" }),
    el("div", { class: "row stepper" }, app._button("−", step(-1), "", true), input, app._button("+", step(1), "", true)),
    el(
      "div",
      { class: "row" },
      app._button("Add to cart", () => app._confirmAdd(), "primary"),
      app._button("Cancel", () => app._closeAdd(), "", true)
    )
  );
  return card;
}

export function scanCard(app, keepVideo) {
  const card = el("div", { class: "card" }, el("h2", {
    textContent: app._view === "barcodes" ? "Scan a barcode to map it" : "Scan a barcode",
  }));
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
  const id = el("input", { placeholder: "or a product ID, e.g. 414458", inputMode: "numeric" });
  box.append(
    el("div", { class: "row" }, id, app._button("Map", () => id.value && app._mapAndAdd(barcode, id.value), "primary")),
    el("div", { class: "hint", textContent: "Not now? It stays on the Barcodes page to be mapped later." }),
    el("div", { class: "row" }, app._button("Map later", () => {
      app._unknown = null;
      app._render();
      app._resumeScanning();
    }, "", true))
  );
  return box;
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
    return app._act(() => app._openAdd(id));
  };
  input.addEventListener("keydown", (ev) => ev.key === "Enter" && lookup());
  return el("div", { class: "card" },
    el("h2", { textContent: "Add a product by ID" }),
    el("div", { class: "row" }, input, app._button("Find", lookup))
  );
}

/* The page: the confirmation sheet when a product is waiting, the scanner, add by ID. */
export function scannerPage(app, keepVideo) {
  const parts = [];
  if (app._add) parts.push(addSheet(app));
  parts.push(scanCard(app, keepVideo), productCard(app));
  return parts;
}
