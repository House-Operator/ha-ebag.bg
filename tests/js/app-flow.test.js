/* The real panel, in jsdom, against a recorded stand-in for Home Assistant. These are the
 * safety tests of the scan flow: what reaches the cart, and what never does. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><body></body>", { url: "https://hass.lan/ebag-scanner", pretendToBeVisual: true });
for (const name of ["window", "document", "HTMLElement", "customElements", "Event", "Node"]) {
  Object.defineProperty(globalThis, name, { value: dom.window[name], configurable: true, writable: true });
}
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
await import("../../custom_components/ebag/frontend/ebag-scanner.js");

const PRODUCT = { product_id: 414458, name: "Солети", image_id: null, available: true, price_eur: "0.23" };
const CODE = "3800082900567";
const ACCOUNT = {
  entry_id: "e1", title: "Mariq", device_id: "d1", total_eur: "0.00", avatar_entity_id: null, items: [],
  status: { ok: true, last_success: new Date().toISOString(), interval_seconds: 300 },
  profile: {}, latest_order: null,
};

const later = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((res, rej) => ({ resolve, reject } = { resolve: res, reject: rej }));
  return { promise, resolve, reject };
};

/* Mounts the panel. `answers` overrides what Home Assistant says for a message type. */
async function mount(answers = {}) {
  const calls = [];
  const callWS = async (message) => {
    calls.push(message);
    const own = answers[message.type === "call_service" ? message.service : message.type];
    if (own) return typeof own === "function" ? own(message) : own;
    switch (message.type) {
      case "ebag/overview":
        return { accounts: [ACCOUNT], unavailable: [], mappings: [], unknown: [], history: null, assets_version: "v" };
      case "ebag/lookup_barcode":
        return { barcode: message.barcode, mapping: { product_id: 414458, name: "Солети" } };
      case "ebag/product":
        return PRODUCT;
      case "ebag/refresh":
        return ACCOUNT;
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
  app.hass = { auth: { external: null }, states: {}, callWS };
  await later(20);
  await app._showView("scanner");
  const adds = () => calls.filter((c) => c.type === "call_service" && c.service === "add_to_cart");
  const count = (type) => calls.filter((c) => c.type === type).length;
  return { app, calls, adds, count };
}

async function scan(app, code = CODE) {
  app._pausedUntil = 0;
  app._lastCode = "";
  await app._onCode(code);
  await later(20);
}

const text = (app) => app.shadowRoot.textContent;

test("a scan shows the product and adds nothing", async () => {
  const { app, adds, count } = await mount();
  await scan(app);
  assert.equal(app._flow.state, "awaiting_confirmation");
  assert.equal(count("ebag/product"), 1);
  assert.equal(adds().length, 0);
  assert.match(text(app), /How many\?/);
  assert.match(text(app), /Nothing is added yet/);
});

test("cancel adds nothing", async () => {
  const { app, adds } = await mount();
  await scan(app);
  app._cancelFlow();
  await later();
  assert.equal(app._flow.state, "cancelled");
  assert.equal(adds().length, 0);
  assert.equal(app._add, null);
  assert.match(text(app), /Cancelled\. Nothing was added/);
});

test("confirming adds once, with the chosen quantity, and reads the cart again", async () => {
  const { app, adds, count } = await mount();
  await scan(app);
  app._setAddQuantity("2,5");
  app._confirmAdd();
  await later(30);
  assert.equal(adds().length, 1);
  assert.equal(adds()[0].service_data.quantity, 2.5);
  assert.equal(adds()[0].service_data.product_id, 414458);
  assert.equal(adds()[0].service_data.device_id, "d1");
  assert.ok(count("ebag/refresh") >= 1);
  assert.equal(app._flow.state, "success");
});

test("a second tap on confirm does not add twice", async () => {
  const gate = deferred();
  const { app, adds } = await mount({ add_to_cart: () => gate.promise });
  await scan(app);
  app._confirmAdd();
  app._confirmAdd();
  app._confirmAdd();
  await later();
  assert.equal(adds().length, 1);
  assert.equal(app._flow.state, "adding");
  gate.resolve({ response: {} });
  await later(30);
  assert.equal(app._flow.state, "success");
  assert.equal(adds().length, 1);
});

test("an invalid quantity adds nothing and is explained in the sheet", async () => {
  const { app, adds } = await mount();
  await scan(app);
  for (const bad of ["", "0", "-3", "abc"]) {
    app._setAddQuantity(bad);
    app._confirmAdd();
    await later();
    assert.equal(app._flow.state, "awaiting_confirmation", bad);
  }
  assert.equal(adds().length, 0);
  assert.match(text(app), /Enter a quantity above 0/);
});

test("a failed add is shown, not repeated, and asks again before it sends anything", async () => {
  let fail = true;
  const { app, adds } = await mount({
    add_to_cart: () => (fail ? Promise.reject(new Error("HTTP 503")) : { response: {} }),
  });
  await scan(app);
  app._confirmAdd();
  await later(30);
  assert.equal(app._flow.state, "failed");
  assert.match(text(app), /Could not add the product/);
  assert.match(text(app), /HTTP 503/);
  await later(100);
  assert.equal(adds().length, 1, "no automatic retry");

  fail = false;
  app._retryFlow();
  await later();
  assert.equal(app._flow.state, "awaiting_confirmation");
  assert.equal(adds().length, 1, "Try again alone sends nothing");
  app._confirmAdd();
  await later(30);
  assert.equal(adds().length, 2);
  assert.equal(app._flow.state, "success");
});

test("another scan while a product waits for confirmation is ignored", async () => {
  const { app, adds, count } = await mount();
  await scan(app);
  await scan(app, "3830000000011");
  assert.equal(count("ebag/lookup_barcode"), 1);
  assert.equal(app._flow.context.product.product_id, 414458);
  assert.equal(adds().length, 0);
});

test("an answer that arrives after cancelling opens nothing", async () => {
  const gate = deferred();
  const { app, adds, count } = await mount({ "ebag/lookup_barcode": () => gate.promise });
  await app._onCode(CODE);
  await later();
  assert.equal(app._flow.state, "identifying");
  app._cancelFlow();
  gate.resolve({ barcode: CODE, mapping: { product_id: 414458, name: "x" } });
  await later(30);
  assert.equal(app._flow.state, "cancelled");
  assert.equal(count("ebag/product"), 0, "the cancelled lookup does not go on to fetch the product");
  assert.equal(app._add, null);
  assert.equal(adds().length, 0);
});

test("leaving the scanner page drops a product that was waiting", async () => {
  const { app, adds } = await mount();
  await scan(app);
  assert.ok(app._add);
  await app._showView("cart");
  assert.equal(app._add, null);
  await app._showView("scanner");
  assert.equal(app._add, null);
  assert.equal(adds().length, 0);
});

test("switching account drops a product that was waiting", async () => {
  const { app, adds } = await mount();
  await scan(app);
  app._selectAccount("e1");
  await later(30);
  assert.equal(app._add, null);
  assert.equal(adds().length, 0);
});

test("an unmapped barcode waits for a choice and never adds by itself", async () => {
  const { app, adds, count } = await mount({
    "ebag/lookup_barcode": (m) => ({ barcode: m.barcode, mapping: null }),
  });
  await scan(app);
  assert.equal(app._flow.state, "unmapped");
  assert.equal(app._unknown, CODE);
  assert.equal(count("ebag/product"), 0);
  assert.equal(adds().length, 0);
  app._cancelFlow();
  await later();
  assert.equal(app._flow.state, "cancelled");
  assert.equal(adds().length, 0);
});

test("mapping an unknown barcode still asks how many before adding", async () => {
  const { app, adds, calls } = await mount({
    "ebag/lookup_barcode": (m) => ({ barcode: m.barcode, mapping: null }),
    map_barcode: (m) => ({ response: { barcode: m.service_data.barcode, name: "Солети", product_id: 414458 } }),
  });
  await scan(app);
  await app._mapAndAdd(CODE, 414458);
  await later(30);
  assert.ok(calls.some((c) => c.service === "map_barcode"));
  assert.equal(app._flow.state, "awaiting_confirmation");
  assert.equal(adds().length, 0);
});

test("a misread barcode is reported, adds nothing and lets the next scan through", async () => {
  const { app, adds, count } = await mount({
    "ebag/lookup_barcode": (m) => ({ barcode: m.barcode, problem: "check_digit" }),
  });
  await scan(app);
  assert.match(text(app), /misread/);
  assert.equal(count("ebag/product"), 0);
  assert.equal(adds().length, 0);
  await scan(app, "3830000000011");
  assert.equal(count("ebag/lookup_barcode"), 2);
});

test("add by product ID also waits for confirmation", async () => {
  const { app, adds, count } = await mount();
  app._lookupProduct("414458");
  await later(30);
  assert.equal(count("ebag/product"), 1);
  assert.equal(app._flow.state, "awaiting_confirmation");
  assert.equal(adds().length, 0);
});

test("on the Barcodes page a scan never touches the cart", async () => {
  const { app, adds, count } = await mount();
  await app._showView("barcodes");
  await scan(app);
  assert.equal(adds().length, 0);
  assert.equal(count("ebag/product"), 0);
  assert.equal(app._flow.state, "idle");
});

/* ---- the products from the orders, on the Barcodes page ---------------------------- */

const ITEMS = [
  { product_id: 4618, name: "Салата", name_en: null, image_id: null, unit_weight_text: "250 г", orders: 3,
    quantity: "6", first_ordered: "2026-10-01", last_ordered: "2026-12-10", description: "Състав: майонеза",
    category_id: 1, details_done: true, barcodes: [], recent_prices: [{ d: "2026-12-10", p: "1.79", s: "order" }],
    price_points: 1 },
  { product_id: 7, name: "Сирене", name_en: null, image_id: null, unit_weight_text: null, orders: 1,
    quantity: "1", first_ordered: "2026-12-10", last_ordered: "2026-12-10", description: null,
    category_id: null, details_done: false, barcodes: [], recent_prices: [], price_points: 0 },
];
const PAGE = { items: ITEMS, total: 2, offset: 0, all_total: 2, unmapped_total: 2, details_done: 1 };

test("the Barcodes page lists the products bought before, without a barcode first", async () => {
  const { app, calls } = await mount({ "ebag/known_products": PAGE });
  await app._showView("barcodes");
  await later(30);
  const asked = calls.find((c) => c.type === "ebag/known_products");
  assert.equal(asked.filter, "unmapped");
  assert.equal(asked.offset, 0);
  assert.match(text(app), /Products from your orders/);
  assert.match(text(app), /Салата/);
  assert.match(text(app), /bought 3 times/);
  assert.match(text(app), /2 products · 2 without a barcode/);
  assert.match(text(app), /Състав: майонеза/);
});

test("a barcode typed for a listed product maps that product", async () => {
  const { app, calls } = await mount({
    "ebag/known_products": PAGE,
    map_barcode: (m) => ({ response: { barcode: m.service_data.barcode, name: "Салата", product_id: 4618 } }),
  });
  await app._showView("barcodes");
  await later(30);
  const input = app.shadowRoot.getElementById("ebag-catalog-code-4618");
  input.value = "3800082900567";
  input.dispatchEvent(new Event("input"));
  const map = [...app.shadowRoot.querySelectorAll("button")].find(
    (b) => b.textContent === "Map" && b.closest(".item")?.textContent.includes("Салата")
  );
  map.click();
  await later(60);
  const mapped = calls.filter((c) => c.service === "map_barcode");
  assert.equal(mapped.length, 1);
  assert.equal(mapped[0].service_data.barcode, "3800082900567");
  assert.equal(mapped[0].service_data.product_id, 4618);
  assert.equal(calls.filter((c) => c.service === "add_to_cart").length, 0, "mapping never adds to the cart");
  assert.ok(calls.filter((c) => c.type === "ebag/known_products").length >= 2, "the list is read again");
});

test("searching asks the server and an older answer never replaces a newer one", async () => {
  const slow = deferred();
  let n = 0;
  const { app, calls } = await mount({
    "ebag/known_products": (m) => {
      n += 1;
      if (m.query === "сал") return slow.promise;
      return { ...PAGE, items: m.query === "сир" ? [ITEMS[1]] : ITEMS, total: m.query === "сир" ? 1 : 2 };
    },
  });
  await app._showView("barcodes");
  await later(30);
  const search = app.shadowRoot.getElementById("ebag-catalog-search");
  search.value = "сал";
  search.dispatchEvent(new Event("input"));
  await later(300);
  search.value = "сир";
  search.dispatchEvent(new Event("input"));
  await later(300);
  slow.resolve({ ...PAGE, items: [ITEMS[0]], total: 1 });
  await later(30);
  assert.ok(n >= 3);
  assert.deepEqual(calls.filter((c) => c.type === "ebag/known_products").map((c) => c.query).slice(-2), ["сал", "сир"]);
  assert.match(text(app), /Сирене/);
  assert.doesNotMatch(text(app), /Салата/, "the older, slower answer was ignored");
});

test("a failed load is shown, not hidden", async () => {
  const { app } = await mount({ "ebag/known_products": () => Promise.reject(new Error("not_ready")) });
  await app._showView("barcodes");
  await later(30);
  assert.match(text(app), /Could not load the products: not_ready/);
});
