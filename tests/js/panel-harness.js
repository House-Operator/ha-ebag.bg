/* The real panel in jsdom, with a recorded stand-in for Home Assistant and for the browser
 * parts jsdom does not have (camera, canvas, audio). Importing this file installs the
 * browser globals, so import it before the panel. */

import { JSDOM } from "jsdom";

export const dom = new JSDOM("<!doctype html><body></body>", {
  url: "https://hass.lan/ebag-scanner",
  pretendToBeVisual: true,
});
for (const name of [
  "window",
  "document",
  "HTMLElement",
  "HTMLVideoElement",
  "HTMLMediaElement",
  "HTMLCanvasElement",
  "customElements",
  "Event",
  "Node",
]) {
  Object.defineProperty(globalThis, name, { value: dom.window[name], configurable: true, writable: true });
}
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
Object.defineProperty(globalThis, "location", { value: dom.window.location, configurable: true });
// The panel is a module that runs in a browser tab: `performance` and timers come from node.

export const later = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

export const ACCOUNT = {
  entry_id: "e1",
  title: "Mariq",
  device_id: "d1",
  total_eur: "0.00",
  avatar_entity_id: null,
  items: [],
  status: { ok: true, last_success: new Date().toISOString(), interval_seconds: 300 },
  profile: {},
  latest_order: null,
};

export const LINE = {
  product_id: 4618,
  name: "Салата",
  name_en: null,
  quantity: 2,
  unit_price_eur: "1.79",
  line_total_eur: "3.58",
  image_id: null,
  available: true,
  barcode: null,
  barcodes: [],
  unit_weight_text: null,
  price_trend: null,
};

export const PRODUCT = { product_id: 414458, name: "Солети", image_id: null, available: true, price_eur: "0.23" };

/* Mounts the panel. `answers` overrides what Home Assistant says for a message type (or a
 * service name); `account` replaces the account the overview returns. */
export async function mount(answers = {}, { account = ACCOUNT, view = "cart", external = null, overview = {} } = {}) {
  await import("../../custom_components/ebag/frontend/ebag-scanner.js");
  const calls = [];
  const callWS = async (message) => {
    calls.push(message);
    const own = answers[message.type === "call_service" ? message.service : message.type];
    if (own !== undefined) {
      if (typeof own === "function") return own(message);
      if (own instanceof Error) throw own;
      return own;
    }
    switch (message.type) {
      case "ebag/overview":
        return {
          accounts: [account],
          unavailable: [],
          mappings: [],
          unknown: [],
          history: null,
          assets_version: "v",
          ...overview,
        };
      case "ebag/lookup_barcode":
        return { barcode: message.barcode, mapping: { product_id: 414458, name: "Солети" } };
      case "ebag/product":
        return PRODUCT;
      case "ebag/refresh":
        return account;
      case "auth/sign_path":
        return { path: message.path };
      case "call_service":
        return { response: {} };
      default:
        throw new Error(`unexpected ${message.type}`);
    }
  };
  const app = document.createElement("ebag-scanner");
  document.body.append(app);
  app.hass = { auth: { external }, states: {}, callWS };
  await later(20);
  if (view !== "overview") await app._showView(view);
  const services = (name) => calls.filter((c) => c.type === "call_service" && c.service === name);
  return { app, calls, services };
}

export const text = (app) => app.shadowRoot.textContent;

export function click(app, label) {
  const button = [...app.shadowRoot.querySelectorAll("button")].find((b) => b.textContent.trim() === label);
  if (!button) throw new Error(`no button "${label}"`);
  button.click();
  return button;
}

/* ---- browser parts jsdom does not have --------------------------------------------- */

/* A canvas that records what is drawn on it (jsdom has no 2d context). */
export function fakeCanvas({ pixel = 200 } = {}) {
  const drawn = [];
  const ctx = new Proxy(
    {
      getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4).fill(pixel) }),
    },
    {
      get: (target, name) => target[name] ?? ((...args) => drawn.push([name, ...args])),
      set: () => true,
    }
  );
  dom.window.HTMLCanvasElement.prototype.getContext = () => ctx;
  return drawn;
}

export class NotFoundException extends Error {}
export class ChecksumException extends Error {}
export class FormatException extends Error {}

/* ZXing as the decoder uses it; `results` is read in order: a string is a barcode, an
 * Error is thrown. */
export function fakeZXing(results) {
  const queue = [...results];
  return {
    MultiFormatReader: class {
      setHints(hints) {
        this.hints = hints;
      }
      decode() {
        const next = queue.shift();
        if (next instanceof Error) throw next;
        if (next === undefined) throw new NotFoundException("nothing");
        return { getText: () => next, getBarcodeFormat: () => 0 };
      }
    },
    DecodeHintType: { POSSIBLE_FORMATS: "formats", TRY_HARDER: "harder" },
    BarcodeFormat: { EAN_13: 0, EAN_8: 1, UPC_A: 2, UPC_E: 3, CODE_128: 4, CODE_39: 5, ITF: 6, QR_CODE: 7, 0: "EAN_13" },
    BinaryBitmap: class {},
    HybridBinarizer: class {},
    HTMLCanvasElementLuminanceSource: class {},
    NotFoundException,
    ChecksumException,
    FormatException,
  };
}
