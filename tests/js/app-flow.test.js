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
  await app._showView("cart");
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
const mapped = (barcode, product_id = 4618, name = "Салата", extra = {}) => ({
  status: "mapped",
  mapping: { barcode, product_id, name, image_id: null },
  replaced: null,
  product_barcodes: [barcode],
  ...extra,
});
const mapsAsked = (calls) => calls.filter((c) => c.type === "ebag/map_barcode");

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

test("leaving the cart page drops a product that was waiting", async () => {
  const { app, adds } = await mount();
  await scan(app);
  assert.ok(app._add);
  await app._showView("overview");
  assert.equal(app._add, null);
  await app._showView("cart");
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
    "ebag/map_barcode": (m) => mapped(m.barcode, 414458, "Солети"),
  });
  await scan(app);
  await app._mapAndAdd(CODE, 414458);
  await later(30);
  assert.ok(mapsAsked(calls).length === 1);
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
    "ebag/map_barcode": (m) => mapped(m.barcode),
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
  const asked = mapsAsked(calls);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].barcode, "3800082900567");
  assert.equal(asked[0].product_id, 4618);
  assert.equal(asked[0].replace, false, "the panel never replaces without asking");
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


/* ---- a barcode that already belongs to another product ------------------------------ */

const EXISTING = { barcode: CODE, product_id: 414458, name: "Солети", image_id: null };
const conflictFor = (productId = 4618) => ({
  status: "conflict",
  existing: EXISTING,
  requested: { barcode: CODE, product_id: productId },
});

async function mapForm(app, barcode, productId) {
  await app._showView("barcodes");
  await later(30);
  app._mapDraft = { barcode, product: String(productId) };
  app._render();
  [...app.shadowRoot.querySelectorAll("button")].find((b) => b.textContent === "Map" && !b.closest(".item")).click();
  await later(40);
}

test("mapping a barcode of another product asks first and changes nothing", async () => {
  const { app, calls } = await mount({ "ebag/map_barcode": () => conflictFor() });
  await mapForm(app, CODE, 4618);
  assert.equal(mapsAsked(calls).length, 1);
  assert.match(text(app), /This barcode is already mapped/);
  assert.match(text(app), /already mapped to Солети \(product 414458\)/);
  assert.match(text(app), /Nothing has been changed yet/);
  const focused = app.shadowRoot.activeElement;
  assert.equal(focused?.textContent, "Keep the current one", "the keyboard is on the safe answer");
});

test("keeping the current mapping sends nothing more", async () => {
  const { app, calls } = await mount({ "ebag/map_barcode": () => conflictFor() });
  await mapForm(app, CODE, 4618);
  [...app.shadowRoot.querySelectorAll("button")].find((b) => b.textContent === "Keep the current one").click();
  await later(40);
  assert.equal(mapsAsked(calls).length, 1);
  assert.equal(app._conflict, null);
  assert.doesNotMatch(text(app), /already mapped to Солети/);
});

test("replacing asks the server again, this time with replace", async () => {
  const { app, calls } = await mount({
    "ebag/map_barcode": (m) => (m.replace ? mapped(m.barcode, 4618, "Салата", { replaced: EXISTING }) : conflictFor()),
  });
  await mapForm(app, CODE, 4618);
  [...app.shadowRoot.querySelectorAll("button")].find((b) => b.textContent === "Replace it").click();
  await later(60);
  const asked = mapsAsked(calls);
  assert.deepEqual(asked.map((c) => c.replace), [false, true]);
  assert.equal(app._conflict, null);
  assert.match(text(app), /It stood for Солети \(product 414458\) before/);
});

test("a conflict while mapping to add never adds, and replacing still asks how many", async () => {
  const { app, calls, adds } = await mount({
    "ebag/lookup_barcode": (m) => ({ barcode: m.barcode, mapping: null }),
    "ebag/map_barcode": (m) => (m.replace ? mapped(m.barcode, 414458, "Солети") : conflictFor(414458)),
  });
  await scan(app);
  await app._mapAndAdd(CODE, 414458);
  await later(30);
  assert.equal(app._flow.state, "unmapped");
  assert.ok(app._conflict);
  assert.equal(adds().length, 0);
  await app._resolveConflict(true);
  await later(60);
  assert.equal(app._flow.state, "awaiting_confirmation");
  assert.equal(adds().length, 0);
  assert.equal(mapsAsked(calls).length, 2);
});

test("a product that now has several barcodes is told so", async () => {
  const { app } = await mount({
    "ebag/map_barcode": (m) => mapped(m.barcode, 4618, "Салата", { product_barcodes: ["111", m.barcode] }),
  });
  await mapForm(app, CODE, 4618);
  assert.match(text(app), /This product now has 2 barcodes/);
});

/* ---- the list of mapped barcodes ------------------------------------------------------ */

const MAPPINGS = [
  { barcode: "3800082900567", product_id: 414458, name: "Солети", image_id: null },
  { barcode: "0036000291452", product_id: 4618, name: "Салата", image_id: null },
  { barcode: "3830000000011", product_id: 4618, name: "Салата", image_id: null },
];
const withMappings = (extra = {}) => ({
  "ebag/overview": { accounts: [ACCOUNT], unavailable: [], mappings: MAPPINGS, unknown: [], history: null, assets_version: "v" },
  "ebag/known_products": PAGE,
  ...extra,
});

test("mapped barcodes can be searched and filtered, and several barcodes are flagged", async () => {
  const { app } = await mount(withMappings());
  await app._showView("barcodes");
  await later(30);
  assert.match(text(app), /Mapped barcodes \(3\)/);
  assert.match(text(app), /This product has 2 barcodes/);
  const root = app.shadowRoot;
  const rows = () => root.querySelectorAll(".mapping-list .item").length;
  assert.equal(rows(), 3);
  const filter = root.getElementById("ebag-mapping-filter");
  filter.value = "several";
  filter.dispatchEvent(new Event("change"));
  assert.equal(rows(), 2);
  const search = root.getElementById("ebag-mapping-search");
  search.value = "0036000";
  search.dispatchEvent(new Event("input"));
  assert.equal(rows(), 1);
  assert.match(text(app), /Showing 1 of 3/);
});

test("removing a mapping asks again, and keeping it removes nothing", async () => {
  const { app, calls } = await mount(withMappings({ unmap_barcode: { response: {} } }));
  await app._showView("barcodes");
  await later(30);
  const click = (label) => [...app.shadowRoot.querySelectorAll(".mapping-list button")].find((b) => b.textContent === label).click();
  click("Remove");
  await later(10);
  assert.match(text(app), /Remove 0036000291452\?|Remove 3830000000011\?|Remove 3800082900567\?/);
  assert.equal(calls.filter((c) => c.service === "unmap_barcode").length, 0, "the first tap removes nothing");
  click("Keep");
  await later(10);
  assert.equal(calls.filter((c) => c.service === "unmap_barcode").length, 0);
  click("Remove");
  await later(10);
  click("Remove");
  await later(40);
  assert.equal(calls.filter((c) => c.service === "unmap_barcode").length, 1);
});

test("editing a mapping sends only what changed, and conflicts ask first", async () => {
  const { app, calls } = await mount(
    withMappings({
      "ebag/edit_mapping": (m) =>
        m.new_barcode && !m.replace
          ? { status: "conflict", existing: MAPPINGS[1], requested: { barcode: m.new_barcode, product_id: null } }
          : mapped(m.new_barcode ?? m.barcode, m.product_id ?? 414458, "Солети"),
    })
  );
  await app._showView("barcodes");
  await later(30);
  const root = app.shadowRoot;
  [...root.querySelectorAll(".mapping-list button")].find((b) => b.textContent === "Edit").click();
  await later(10);
  const barcode = root.getElementById("ebag-edit-barcode");
  barcode.value = "3800082900567";
  barcode.dispatchEvent(new Event("input"));
  [...root.querySelectorAll(".mapping-list button")].find((b) => b.textContent === "Save").click();
  await later(40);
  const asked = calls.filter((c) => c.type === "ebag/edit_mapping");
  assert.equal(asked.length, 1);
  assert.equal(asked[0].barcode, "0036000291452");
  assert.equal(asked[0].new_barcode, "3800082900567");
  assert.equal(asked[0].product_id, undefined, "the product was not changed, so it is not sent");
  assert.equal(asked[0].replace, false);
  assert.ok(app._conflict, "the code belongs to another product: asked first");
  await app._resolveConflict(true);
  await later(60);
  assert.deepEqual(calls.filter((c) => c.type === "ebag/edit_mapping").map((c) => c.replace), [false, true]);
});

// ---- finding products to add ---------------------------------------------------------

const BOUGHT = {
  product_id: 531871, name: "Банани", name_en: "Bananas", image_id: null, unit_weight_text: "1 кг",
  price_eur: "1.86", available: null, barcodes: [], orders: 4, bought_before: true,
};
const FOUND = {
  product_id: 649386, name: "Био Банани от Балев", name_en: null, image_id: null, unit_weight_text: null,
  price_eur: "3.79", available: false, barcodes: [], orders: 0, bought_before: false,
};
const CART_LINE = {
  product_id: 4618, name: "Салата", name_en: null, quantity: 2, unit_price_eur: "1.79", line_total_eur: "3.58",
  image_id: null, available: true, barcode: null, barcodes: [], unit_weight_text: null, price_trend: null,
};

/* Answers for a search: what was bought alone, then with eBag's. */
function searching(extra = {}) {
  return {
    "ebag/search_products": (m) => ({
      query: m.query,
      items: m.live ? [BOUGHT, FOUND] : [BOUGHT],
      bought: 1,
      live: Boolean(m.live),
      live_error: null,
    }),
    ...extra,
  };
}

async function typeInto(app, id, value, wait = 300) {
  const box = app.shadowRoot.getElementById(id);
  box.value = value;
  box.dispatchEvent(new Event("input"));
  await later(wait);
}

const searchesAsked = (calls) => calls.filter((c) => c.type === "ebag/search_products");
const buttonNamed = (app, label) => [...app.shadowRoot.querySelectorAll("button")].find((b) => b.textContent === label);

test("searching the cart shows what was bought at once, then what eBag found", async () => {
  const gate = deferred();
  const { app, calls } = await mount(
    searching({
      "ebag/search_products": (m) =>
        m.live
          ? gate.promise
          : { query: m.query, items: [BOUGHT], bought: 1, live: false, live_error: null },
    })
  );
  await app._showView("cart");
  await typeInto(app, "ebag-cart-search", "банани");
  assert.match(text(app), /Банани/, "the products bought before are shown while eBag is asked");
  assert.match(text(app), /Searching eBag/);
  assert.doesNotMatch(text(app), /Балев/);
  gate.resolve({ query: "банани", items: [BOUGHT, FOUND], bought: 1, live: true, live_error: null });
  await later(20);
  assert.match(text(app), /Балев/);
  assert.match(text(app), /2 products found/);
  assert.deepEqual(searchesAsked(calls).map((c) => Boolean(c.live)), [false, true]);
});

test("a search with one letter asks nothing", async () => {
  const { app, calls } = await mount(searching());
  await app._showView("cart");
  await typeInto(app, "ebag-cart-search", "б");
  assert.equal(searchesAsked(calls).length, 0);
  assert.equal(app.shadowRoot.querySelector(".find").hidden, true);
});

test("when eBag's search cannot be reached the bought products stay and the person is told", async () => {
  const { app } = await mount(
    searching({
      "ebag/search_products": (m) => ({
        query: m.query, items: [BOUGHT], bought: 1, live: Boolean(m.live), live_error: m.live ? "down" : null,
      }),
    })
  );
  await app._showView("cart");
  await typeInto(app, "ebag-cart-search", "банани");
  assert.match(text(app), /Банани/);
  assert.match(text(app), /could not be reached/);
});

test("a search that fails altogether is shown, not hidden", async () => {
  const { app } = await mount(
    searching({ "ebag/search_products": () => Promise.reject(new Error("boom")) })
  );
  await app._showView("cart");
  await typeInto(app, "ebag-cart-search", "банани");
  assert.match(text(app), /The search failed: boom/);
});

test("an older search answer never replaces a newer one", async () => {
  const slow = deferred();
  const { app } = await mount(
    searching({
      "ebag/search_products": (m) =>
        m.query === "бан"
          ? slow.promise
          : { query: m.query, items: [FOUND], bought: 0, live: Boolean(m.live), live_error: null },
    })
  );
  await app._showView("cart");
  await typeInto(app, "ebag-cart-search", "бан");
  await typeInto(app, "ebag-cart-search", "био");
  slow.resolve({ query: "бан", items: [BOUGHT], bought: 1, live: false, live_error: null });
  await later(20);
  const found = app.shadowRoot.querySelector(".find").textContent;
  assert.match(found, /Балев/);
  assert.doesNotMatch(found, /531871|bought 4 times/, "the older answer was ignored");
});

test("Add on a result asks how many on the cart page and adds nothing until confirmed", async () => {
  const { app, adds, calls } = await mount(
    searching({ "ebag/product": (m) => ({ ...PRODUCT, product_id: m.product_id, name: "Банани" }) })
  );
  await app._showView("cart");
  await typeInto(app, "ebag-cart-search", "банани");
  buttonNamed(app, "Add").click();
  await later(30);
  assert.equal(app._view, "cart", "the person stays where they searched");
  assert.equal(app._flow.state, "awaiting_confirmation");
  assert.equal(calls.find((c) => c.type === "ebag/product").product_id, 531871);
  assert.match(text(app), /How many\?/);
  assert.equal(adds().length, 0);
  app._confirmAdd();
  await later(30);
  assert.equal(adds().length, 1);
  assert.equal(adds()[0].service_data.product_id, 531871);
});

test("cancelling a product chosen from a search adds nothing", async () => {
  const { app, adds } = await mount(searching());
  await app._showView("cart");
  await typeInto(app, "ebag-cart-search", "банани");
  buttonNamed(app, "Add").click();
  await later(30);
  app._cancelFlow();
  await later(10);
  assert.equal(adds().length, 0);
  assert.equal(app._add, null);
});

test("a result that is in the cart says how many", async () => {
  const account = { ...ACCOUNT, items: [CART_LINE] };
  const { app } = await mount(
    searching({
      "ebag/overview": { accounts: [account], unavailable: [], mappings: [], unknown: [], history: null, assets_version: "v" },
      "ebag/search_products": (m) => ({
        query: m.query, items: [{ ...BOUGHT, product_id: 4618, name: "Салата" }], bought: 1, live: Boolean(m.live), live_error: null,
      }),
    })
  );
  await app._showView("cart");
  await typeInto(app, "ebag-cart-search", "салата");
  assert.match(app.shadowRoot.querySelector(".find").textContent, /in the cart: 2/);
});

test("the cart search still filters the lines of the cart", async () => {
  const account = { ...ACCOUNT, items: [CART_LINE, { ...CART_LINE, product_id: 7, name: "Сирене" }] };
  const { app } = await mount(
    searching({
      "ebag/overview": { accounts: [account], unavailable: [], mappings: [], unknown: [], history: null, assets_version: "v" },
    })
  );
  await app._showView("cart");
  await typeInto(app, "ebag-cart-search", "сирене");
  assert.equal(app.shadowRoot.querySelectorAll(".cart-list .item").length, 1);
});

test("an unknown barcode can be mapped to a product found by name, and still asks how many", async () => {
  const { app, adds, calls } = await mount(
    searching({
      "ebag/lookup_barcode": (m) => ({ barcode: m.barcode, mapping: null }),
      "ebag/map_barcode": (m) => mapped(m.barcode, m.product_id, "Банани"),
      "ebag/product": (m) => ({ ...PRODUCT, product_id: m.product_id, name: "Банани" }),
    })
  );
  await scan(app);
  assert.equal(app._flow.state, "unmapped");
  await typeInto(app, "ebag-map-search", "банани");
  buttonNamed(app, "Map to this").click();
  await later(40);
  assert.deepEqual(mapsAsked(calls).map((c) => [c.barcode, c.product_id]), [[CODE, 531871]]);
  assert.equal(app._flow.state, "awaiting_confirmation");
  assert.equal(adds().length, 0);
});

// ---- the price history of a product ---------------------------------------------------

const PRICE_ITEM = {
  product_id: 4618, name: "Салата", name_en: null, quantity: 2, unit_price_eur: "1.79", line_total_eur: "3.58",
  image_id: null, available: true, barcode: null, barcodes: [], unit_weight_text: null, price_trend: null,
};
const PRICE_POINTS = [
  { d: "2026-01-20", p: "10.00", s: "order" },
  { d: "2026-02-20", p: "12.33", s: "order" },
  { d: "2026-03-20", p: "11.00", s: "seen" },
];

async function mountPrices(extra = {}) {
  const account = { ...ACCOUNT, items: [PRICE_ITEM] };
  const mounted = await mount({
    "ebag/overview": { accounts: [account], unavailable: [], mappings: [], unknown: [], history: null, assets_version: "v" },
    "ebag/price_history": (m) => ({ product_id: m.product_id, name: "Салата", points: PRICE_POINTS }),
    ...extra,
  });
  await mounted.app._showView("cart");
  await later(10);
  return { ...mounted, thumb: () => mounted.app.shadowRoot.querySelector(".cart-list .thumb.has-prices") };
}

const pricesAsked = (calls) => calls.filter((c) => c.type === "ebag/price_history");
const popover = (app) => app.shadowRoot.querySelector(".price-pop");

test("every product picture in the cart opens its price history", async () => {
  const { thumb } = await mountPrices();
  assert.ok(thumb(), "the picture is the way in");
  assert.equal(thumb().getAttribute("role"), "button");
  assert.match(thumb().getAttribute("aria-label"), /Price history of Салата/);
  assert.equal(thumb().tabIndex, 0, "it can be reached with the keyboard");
});

test("a tap on the picture opens the history in a dialog with the prices as a list", async () => {
  const { app, thumb, calls } = await mountPrices();
  thumb().click();
  await later(30);
  assert.equal(popover(app).getAttribute("role"), "dialog");
  assert.ok(popover(app).classList.contains("pinned"));
  assert.deepEqual(pricesAsked(calls).map((c) => c.product_id), [4618]);
  const rows = [...popover(app).querySelectorAll(".price-table tbody tr")].map((tr) => tr.textContent);
  assert.equal(rows.length, 3);
  assert.match(rows[0], /2026-03-20.*11\.00 EUR.*cheaper.*seen at eBag/, "newest first, with the direction in words");
  assert.match(rows[1], /2026-02-20.*12\.33 EUR.*dearer.*paid in an order/);
  assert.match(popover(app).textContent, /Cheaper than before/, "a legend");
});

test("the dialog has a Bigger button that makes it larger, and Smaller that gives it back", async () => {
  const { app, thumb } = await mountPrices();
  app._setPriceSize(null);
  thumb().click();
  await later(30);
  const size = () => app.shadowRoot.getElementById("ebag-price-size");
  assert.equal(size().textContent, "Bigger");
  assert.ok(!popover(app).classList.contains("sized"));
  size().focus(); // a click with a keyboard or a mouse puts the focus on the button
  size().click();
  await later(10);
  assert.equal(size().textContent, "Smaller");
  assert.ok(popover(app).classList.contains("sized"));
  assert.match(popover(app).style.getPropertyValue("--pop-w"), /^\d+px$/);
  assert.ok(app._priceSize.w > 380, "the size is remembered for the next time");
  assert.equal(app.shadowRoot.activeElement?.id, "ebag-price-size", "focus stays on the button");
  size().click();
  await later(10);
  assert.equal(size().textContent, "Bigger");
  assert.equal(app._priceSize, null);
  assert.ok(!popover(app).classList.contains("sized"));
});

test("a size the person chose is used again when another history is opened", async () => {
  const { app, thumb } = await mountPrices();
  app._setPriceSize({ w: 520, h: 640 });
  thumb().click();
  await later(30);
  assert.equal(popover(app).style.getPropertyValue("--pop-w"), "520px");
  assert.equal(popover(app).style.getPropertyValue("--pop-h"), "640px");
  app._setPriceSize(null);
});

test("the chart is drawn again at the size of its box when the popup is resized", async () => {
  const observers = [];
  globalThis.ResizeObserver = class {
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe() {}
    disconnect() {}
  };
  try {
    const { app, thumb } = await mountPrices();
    thumb().click();
    await later(30);
    const wrap = popover(app).querySelector(".price-plot-wrap");
    const width = () => Number(popover(app).querySelector(".price-plot").getAttribute("width"));
    const before = width();
    const resize = (w, h) => {
      Object.defineProperty(wrap, "clientWidth", { value: w, configurable: true });
      Object.defineProperty(wrap, "clientHeight", { value: h, configurable: true });
      for (const watcher of observers) watcher.callback([]);
    };
    resize(700, 400);
    assert.ok(width() > before, "wider box, wider drawing");
    assert.equal(Number(popover(app).querySelector(".price-plot").getAttribute("height")), 400);
    resize(300, 200);
    assert.ok(width() < 400);
    assert.match(popover(app).querySelector(".price-readout").textContent, /2026-03-20/, "the price being read stays");
  } finally {
    delete globalThis.ResizeObserver;
  }
});

test("the line is drawn in a colour class per direction and the markers differ in shape", async () => {
  const { app, thumb } = await mountPrices();
  thumb().click();
  await later(30);
  const segments = [...popover(app).querySelectorAll(".seg")].map((s) => s.getAttribute("class"));
  assert.deepEqual(segments, ["seg higher", "seg lower"]);
  const shapes = [...popover(app).querySelectorAll(".mark")].map((m) => `${m.tagName}:${m.getAttribute("class")}`);
  assert.ok(shapes.some((s) => s.startsWith("path:mark higher")), "a rise is a triangle");
  assert.ok(shapes.some((s) => s.startsWith("path:mark lower")), "a fall is another triangle");
  assert.ok(shapes.some((s) => s.startsWith("circle:")), "the first price is a dot");
});

test("moving along the chart, or the arrow keys, read out another price", async () => {
  const { app, thumb } = await mountPrices();
  thumb().click();
  await later(30);
  const readout = () => popover(app).querySelector(".price-readout").textContent;
  assert.match(readout(), /2026-03-20/, "the newest price to begin with");
  const wrap = popover(app).querySelector(".price-plot-wrap");
  wrap.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
  assert.match(readout(), /2026-02-20 · 12\.33 EUR · ▲ 2\.33 EUR dearer/);
  wrap.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }));
  assert.match(readout(), /2026-01-20 · 10\.00 EUR · First price known/);
});

test("Close and Escape close it, and neither touches the cart", async () => {
  const { app, thumb, adds } = await mountPrices();
  thumb().click();
  await later(30);
  app.shadowRoot.getElementById("ebag-price-close").click();
  await later(10);
  assert.equal(popover(app), null);
  thumb().click();
  await later(30);
  document.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await later(10);
  assert.equal(popover(app), null);
  assert.equal(adds().length, 0);
});

test("pressing Enter on the picture opens it for a keyboard user", async () => {
  const { app, thumb } = await mountPrices();
  thumb().dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await later(30);
  assert.ok(popover(app));
  assert.equal(app.shadowRoot.activeElement?.id, "ebag-price-close", "focus moves into the dialog");
});

test("a mouse over the picture shows a popover after a short wait; a finger does not", async () => {
  const { app, thumb } = await mountPrices();
  const enter = (type) => {
    const event = new dom.window.Event("pointerenter", { bubbles: false });
    Object.defineProperty(event, "pointerType", { value: type });
    thumb().dispatchEvent(event);
  };
  enter("touch");
  await later(400);
  assert.equal(popover(app), null, "a touch screen has no hover: it taps");
  enter("mouse");
  await later(100);
  assert.equal(popover(app), null, "not at once, so passing over a picture shows nothing");
  await later(300);
  assert.ok(popover(app).classList.contains("hover"));
  // Moving away from the picture and the popover closes it.
  document.body.dispatchEvent(new dom.window.Event("pointermove", { bubbles: true, composed: true }));
  await later(10);
  assert.equal(popover(app), null);
});

test("the prices are read once for a while, however often the picture is opened", async () => {
  const { app, thumb, calls } = await mountPrices();
  thumb().click();
  await later(30);
  app._closePrices();
  thumb().click();
  await later(30);
  assert.equal(pricesAsked(calls).length, 1);
});

test("a product with no prices says so, and one price is shown without a chart", async () => {
  const none = await mountPrices({ "ebag/price_history": () => ({ product_id: 4618, name: null, points: [] }) });
  none.thumb().click();
  await later(30);
  assert.match(popover(none.app).textContent, /No price is known/);
  assert.equal(popover(none.app).querySelector(".price-plot"), null);
  const one = await mountPrices({ "ebag/price_history": () => ({ product_id: 4618, name: null, points: [PRICE_POINTS[0]] }) });
  one.thumb().click();
  await later(30);
  assert.match(popover(one.app).textContent, /Only one price is known/);
});

test("a failed read is shown with a way to try again", async () => {
  let fail = true;
  const { app, thumb, calls } = await mountPrices({
    "ebag/price_history": () => (fail ? Promise.reject(new Error("boom")) : { product_id: 4618, name: null, points: PRICE_POINTS }),
  });
  thumb().click();
  await later(30);
  assert.match(popover(app).textContent, /The prices could not be loaded: boom/);
  fail = false;
  [...popover(app).querySelectorAll("button")].find((b) => b.textContent === "Try again").click();
  await later(30);
  assert.equal(pricesAsked(calls).length, 2);
  assert.ok(popover(app).querySelector(".price-plot"));
});

test("a product found by a search also opens its price history from its picture", async () => {
  const { app } = await mount(searching());
  await app._showView("cart");
  await typeInto(app, "ebag-cart-search", "банани");
  const thumb = app.shadowRoot.querySelector(".find .thumb.has-prices");
  assert.ok(thumb);
  assert.match(thumb.getAttribute("aria-label"), /Price history of Банани/);
});

// ---- one place to find, scan and add --------------------------------------------------------

const GONE = { ...FOUND, product_id: 589421, name: "Стар продукт", gone: true, available: false, price_eur: null };

test("there is no Scanner section: scanning is on the Cart page", async () => {
  const { app } = await mount();
  const tabs = [...app.shadowRoot.querySelectorAll("nav button")].map((b) => b.textContent);
  assert.ok(!tabs.some((t) => /Scanner/.test(t)), tabs.join(", "));
  assert.equal(app._view, "cart");
  assert.match(text(app), /Scan a barcode/);
  assert.ok([...app.shadowRoot.querySelectorAll("button")].some((b) => /camera|Scan with the app/.test(b.textContent)));
});

test("a product number finds the product and its Add button opens the confirmation", async () => {
  const { app, adds, calls } = await mount(
    searching({
      "ebag/search_products": (m) => ({
        query: m.query, items: [{ ...BOUGHT, product_id: 414458, name: "Солети" }], bought: 0, live: Boolean(m.live), live_error: null,
      }),
    })
  );
  await typeInto(app, "ebag-cart-search", "414458");
  assert.match(app.shadowRoot.querySelector(".find").textContent, /414458/);
  buttonNamed(app, "Add").click();
  await later(30);
  assert.equal(app._flow.state, "awaiting_confirmation");
  assert.equal(adds().length, 0);
  assert.equal(calls.filter((c) => c.type === "ebag/product")[0].product_id, 414458);
});

test("a product that is no longer on eBag cannot be added, and says why", async () => {
  const { app, calls, adds } = await mount(
    searching({
      "ebag/search_products": (m) => ({ query: m.query, items: [GONE], bought: 1, live: Boolean(m.live), live_error: null }),
    })
  );
  await typeInto(app, "ebag-cart-search", "589421");
  const find = app.shadowRoot.querySelector(".find");
  assert.match(find.textContent, /No longer on eBag\. It cannot be added/);
  const button = [...find.querySelectorAll("button")].find((b) => b.textContent === "Not on eBag");
  assert.ok(button?.disabled);
  button.click();
  await later(20);
  assert.equal(calls.filter((c) => c.type === "ebag/product").length, 0);
  assert.equal(adds().length, 0);
});

test("a scan or a look-up of a product that is gone fails with the reason and adds nothing", async () => {
  const { app, adds } = await mount({
    "ebag/product": () => Promise.reject(new Error("Product 414458 is no longer on eBag, so it cannot be added.")),
  });
  await scan(app);
  assert.equal(app._flow.state, "failed");
  assert.match(text(app), /no longer on eBag/);
  assert.equal(adds().length, 0);
});

const CATALOG_PAGE = (items) => ({ items, total: items.length, offset: 0, all_total: items.length, unmapped_total: items.length, details_done: items.length });
const CATALOG_ITEM = (id, name, extra = {}) => ({
  product_id: id, name, name_en: null, image_id: null, unit_weight_text: null, orders: 2, quantity: "2", first_ordered: "2026-01-01",
  last_ordered: "2026-02-01", description: null, category_id: null, details_done: true, gone: false, barcodes: [], recent_prices: [], price_points: 0, ...extra,
});

test("every product of the local database can be added to the cart, through the confirmation", async () => {
  const { app, adds } = await mount({
    "ebag/known_products": CATALOG_PAGE([CATALOG_ITEM(414458, "Солети")]),
  });
  await app._showView("barcodes");
  await later(30);
  buttonNamed(app, "Add to cart").click();
  await later(40);
  assert.equal(app._view, "cart", "the confirmation is on the Cart page");
  assert.equal(app._flow.state, "awaiting_confirmation");
  assert.equal(adds().length, 0);
});

test("a product of the local database that eBag no longer has is blocked and says so", async () => {
  const { app, calls } = await mount({
    "ebag/known_products": CATALOG_PAGE([CATALOG_ITEM(589421, "Стар продукт", { gone: true })]),
  });
  await app._showView("barcodes");
  await later(30);
  assert.match(app.shadowRoot.querySelector(".catalog-list").textContent, /No longer on eBag/);
  const button = buttonNamed(app, "Not on eBag");
  assert.ok(button.disabled);
  button.click();
  await later(20);
  assert.equal(calls.filter((c) => c.type === "ebag/product").length, 0);
});

// ---- the products of one order ---------------------------------------------------------------

const ORDER_LIST = {
  orders: [
    { key: "2026-12-10|45.10", id: "718A1BAFC21FA921", date: "2026-12-10", total: "45.10", products: 2 },
    { key: "2026-11-01|3.58", id: "AAAA0000BBBB1111", date: "2026-11-01", total: "3.58", products: 1 },
  ],
  unlinked: 3,
};

function byOrder(extra = {}) {
  return {
    "ebag/orders": ORDER_LIST,
    "ebag/known_products": (m) =>
      m.order === "2026-12-10|45.10"
        ? { ...CATALOG_PAGE([CATALOG_ITEM(1, "Първи", { in_order: "2.000" }), CATALOG_ITEM(2, "Втори", { barcodes: ["3800082900567"], in_order: "1" })]), order_found: true, unmapped_total: 1 }
        : CATALOG_PAGE([CATALOG_ITEM(1, "Първи"), CATALOG_ITEM(2, "Втори"), CATALOG_ITEM(3, "Трети")]),
    ...extra,
  };
}

const knownAsked = (calls) => calls.filter((c) => c.type === "ebag/known_products");

test("the Barcodes list offers the orders and shows only the products of the one typed", async () => {
  const { app, calls } = await mount(byOrder());
  await app._showView("barcodes");
  await later(40);
  const options = [...app.shadowRoot.querySelectorAll("#ebag-order-list option")].map((o) => o.value);
  assert.deepEqual(options, ["718A1BAFC21FA921", "AAAA0000BBBB1111"]);
  assert.match(text(app), /3 older orders are still being read/);
  await typeInto(app, "ebag-catalog-order", "718a1bafc21fa921", 40);
  const asked = knownAsked(calls).at(-1);
  assert.equal(asked.order, "2026-12-10|45.10");
  assert.equal(asked.filter, "all", "all of the order's products, to see which still need a barcode");
  const list = app.shadowRoot.querySelector(".catalog-list").textContent;
  assert.match(list, /Първи/);
  assert.match(list, /in this order: 2\.000/);
  assert.doesNotMatch(list, /Трети/);
  assert.match(text(app), /2026-12-10 · 45\.10 EUR · 718A1BAFC21FA921: 2 products, 1 with a barcode, 1 to map\./);
});

test("a text that is not an order number asks nothing and says so; clearing it shows everything again", async () => {
  const { app, calls } = await mount(byOrder());
  await app._showView("barcodes");
  await later(40);
  const before = knownAsked(calls).length;
  await typeInto(app, "ebag-catalog-order", "718A1B", 40);
  assert.equal(knownAsked(calls).length, before);
  assert.match(text(app), /No order with that number/);
  await typeInto(app, "ebag-catalog-order", "", 40);
  assert.equal(knownAsked(calls).at(-1).order, undefined);
  assert.match(app.shadowRoot.querySelector(".catalog-list").textContent, /Трети/);
});

test("a product of the chosen order can be mapped to a barcode there", async () => {
  const { app, calls } = await mount(
    byOrder({ "ebag/map_barcode": (m) => mapped(m.barcode, m.product_id, "Първи") })
  );
  await app._showView("barcodes");
  await later(40);
  await typeInto(app, "ebag-catalog-order", "718A1BAFC21FA921", 40);
  const box = app.shadowRoot.getElementById("ebag-catalog-code-1");
  box.value = "3800082900567";
  box.dispatchEvent(new Event("input"));
  [...app.shadowRoot.querySelectorAll(".catalog-list button")].find((b) => b.textContent === "Map").click();
  await later(40);
  assert.deepEqual(mapsAsked(calls).map((c) => [c.barcode, c.product_id]), [["3800082900567", 1]]);
});

// ---- products that are not in stock ----------------------------------------------------------

const COMING_SOON = { ...PRODUCT, product_id: 200468, name: "Шоколад Loacker Napolitaner", available: false, back_on: "2026-12-24" };

test("a product that is not in stock shows when it is expected and cannot be added", async () => {
  const { app, adds } = await mount({ "ebag/product": COMING_SOON });
  await scan(app);
  assert.equal(app._flow.state, "awaiting_confirmation");
  assert.match(text(app), /Not in stock right now\. Expected back on 2026-12-24/);
  const add = buttonNamed(app, "Add to cart");
  assert.ok(add.disabled);
  add.click();
  app._confirmAdd();
  await later(30);
  assert.equal(adds().length, 0, "nothing is sent to eBag for it");
  assert.equal(app._flow.state, "awaiting_confirmation");
});

test("a search result that is not in stock cannot be added, but a barcode can still be mapped to it", async () => {
  const unavailable = { ...FOUND, available: false, back_on: "2026-12-24" };
  const { app, calls } = await mount(
    searching({
      "ebag/search_products": (m) => ({ query: m.query, items: [unavailable], bought: 0, live: Boolean(m.live), live_error: null }),
      "ebag/lookup_barcode": (m) => ({ barcode: m.barcode, mapping: null }),
      "ebag/map_barcode": (m) => mapped(m.barcode, m.product_id, "Био"),
    })
  );
  await typeInto(app, "ebag-cart-search", "банани");
  const find = app.shadowRoot.querySelector(".find");
  assert.match(find.textContent, /Expected back on 2026-12-24/);
  const blocked = [...find.querySelectorAll("button")].find((b) => b.textContent === "Not in stock");
  assert.ok(blocked.disabled);
  blocked.click();
  await later(20);
  assert.equal(calls.filter((c) => c.type === "ebag/product").length, 0);
  // Mapping a code to it is not adding it to the cart, so it stays possible.
  await scan(app);
  await typeInto(app, "ebag-map-search", "банани");
  assert.ok(!buttonNamed(app, "Map to this").disabled);
});

test("an add that eBag refuses with HTTP 400 is explained and not retried", async () => {
  const { app, adds } = await mount({ add_to_cart: () => Promise.reject(new Error("eBag request failed: HTTP 400")) });
  await scan(app);
  app._confirmAdd();
  await later(40);
  assert.equal(app._flow.state, "failed");
  assert.match(text(app), /usually means the product is not in stock/);
  assert.equal(adds().length, 1, "tried once, never again by itself");
});

// ---- past orders: what was paid, today's prices, and ordering again ------------------------

const ORDER_KEY = "2026-12-19|72.05";
const PAST_LINES = [
  { product_id: 4618, name: "Салата", name_en: null, image_id: null, unit_weight_text: "250 г", gone: false, quantity: "2.000", paid_unit_eur: "1.7900", paid_total_eur: "3.58" },
  { product_id: 7, name: "Сирене", name_en: null, image_id: null, unit_weight_text: null, gone: false, quantity: "0.665", paid_unit_eur: "12.2900", paid_total_eur: "8.17" },
  { product_id: 999, name: "Старо", name_en: null, image_id: null, unit_weight_text: null, gone: true, quantity: "1", paid_unit_eur: "3.00", paid_total_eur: "3.00" },
];
const PAST_ORDER = { key: ORDER_KEY, id: "718A1BAFC21FA921", date: "2026-12-19", total: "72.05", lines: PAST_LINES, lines_total: "14.75", checked: false };
const CHECKED = {
  ...PAST_ORDER, checked: true, buyable: 1, gone: 1, out_of_stock: 1, failed: 0,
  paid_buyable_eur: "3.58", current_buyable_eur: "3.78", difference_eur: "0.20", unavailable_paid_eur: "11.17",
  lines: [
    { ...PAST_LINES[0], status: "ok", current_unit_eur: "1.89", current_total_eur: "3.78", difference_eur: "0.20" },
    { ...PAST_LINES[1], status: "out_of_stock", back_on: "2027-01-05" },
    { ...PAST_LINES[2], status: "gone" },
  ],
};

async function mountOrders(extra = {}) {
  const account = { ...ACCOUNT, latest_order: { id: "718A1BAFC21FA921", key: ORDER_KEY, date: "2026-12-19", time_slot: "от 13:00 до 14:00", total_eur: "72.05", delivered: true } };
  const mounted = await mount({
    "ebag/overview": { accounts: [account], unavailable: [], mappings: [], unknown: [], history: null, assets_version: "v" },
    "ebag/orders": { orders: [{ key: ORDER_KEY, id: "718A1BAFC21FA921", date: "2026-12-19", total: "72.05", products: 3 }, { key: "2026-12-01|10.00", id: "OLD", date: "2026-12-01", total: "10.00", products: 1 }], unlinked: 0 },
    "ebag/order": (m) => (m.current ? CHECKED : PAST_ORDER),
    "ebag/reorder": () => ({ order: ORDER_KEY, results: [
      { product_id: 4618, name: "Салата", status: "added", quantity: "2" },
      { product_id: 7, name: "Сирене", status: "out_of_stock", back_on: "2027-01-05", quantity: "1" },
      { product_id: 999, name: "Старо", status: "gone", quantity: "1" },
    ] }),
    ...extra,
  });
  await mounted.app._showView("overview");
  await later(30);
  const root = mounted.app.shadowRoot;
  const section = () => root.querySelector('[aria-label="Past orders"]');
  const pick = async (key) => {
    const select = root.getElementById("ebag-past-order");
    select.value = key;
    select.dispatchEvent(new Event("change"));
    await later(30);
  };
  const press = async (label) => {
    [...section().querySelectorAll("button")].find((b) => b.textContent.startsWith(label)).click();
    await later(30);
  };
  return { ...mounted, root, section, pick, press, asked: (type) => mounted.calls.filter((c) => c.type === type) };
}

test("the latest order shows its number and all its products with what was paid", async () => {
  const { root } = await mountOrders();
  const card = root.querySelector('[aria-label="Latest order"]');
  assert.match(card.textContent, /718A1BAFC21FA921/);
  assert.match(card.textContent, /3 products/);
  assert.match(card.textContent, /Салата/);
  assert.match(card.textContent, /2 × 1\.79 EUR = 3\.58 EUR/);
  assert.match(card.textContent, /Старо/);
});

test("the orders are a drop-down; choosing one lists its products with the prices paid", async () => {
  const { section, pick, asked } = await mountOrders();
  const options = [...section().querySelectorAll("option")].map((o) => o.textContent);
  assert.equal(options.length, 3, "a prompt and two orders");
  assert.match(options[1], /72\.05 EUR · 718A1BAFC21FA921 · 3 products/);
  await pick(ORDER_KEY);
  assert.match(section().textContent, /Сирене/);
  assert.match(section().textContent, /12\.29 EUR/);
  assert.match(section().textContent, /Products paid: 14\.75 EUR \(the order's total/);
  assert.equal(asked("ebag/order").some((c) => c.current === true), false, "no price is looked up until asked");
});

test("checking today's prices shows each product's price then and now, and the totals", async () => {
  const { section, pick, press, asked } = await mountOrders();
  await pick(ORDER_KEY);
  await press("Check today's prices");
  assert.equal(asked("ebag/order").filter((c) => c.current === true).length, 1);
  const text = section().textContent;
  assert.match(text, /Today 2 × 1\.89 EUR = 3\.78 EUR · ▲ 0\.20 EUR dearer/);
  assert.match(text, /Not in stock now · expected/);
  assert.match(text, /No longer on eBag/);
  assert.match(text, /1 of 3 products can be bought today/);
  assert.match(text, /Those cost 3\.58 EUR then and 3\.78 EUR today: 0\.20 EUR dearer/);
  assert.match(text, /Not counted: 1 no longer on eBag, 1 not in stock now/);
  assert.ok(section().querySelector(".item .trend.higher"), "dearer has its own class as well as the words");
  assert.equal(section().querySelectorAll(".item.cannot-buy").length, 2);
});

test("a reorder asks first, then adds, and says what could not be added and why", async () => {
  const { app, section, pick, press, asked } = await mountOrders();
  await pick(ORDER_KEY);
  await press("Check today's prices");
  await press("Reorder the 1 available product");
  assert.equal(asked("ebag/reorder").length, 0, "nothing is added before the person confirms");
  assert.match(section().textContent, /Add 1 product to the cart\?/);
  await press("Add to the cart");
  const [call] = asked("ebag/reorder");
  assert.equal(call.order, ORDER_KEY);
  assert.equal(call.entry_id, "e1");
  const text = section().textContent;
  assert.match(text, /Added 1 product to the cart\./);
  assert.match(text, /Сирене: not in stock now, expected /);
  assert.match(text, /Старо: no longer on eBag/);
  assert.equal(app._pastOrders.confirming, false);
  assert.ok(asked("ebag/refresh").length >= 1, "the cart is read again afterwards");
});

test("cancelling the question adds nothing", async () => {
  const { section, pick, press, asked } = await mountOrders();
  await pick(ORDER_KEY);
  await press("Reorder all 3 products");
  assert.match(section().textContent, /those no longer sold are skipped/, "before the check it says so");
  await press("Cancel");
  assert.equal(asked("ebag/reorder").length, 0);
  assert.doesNotMatch(section().textContent, /Add 3 products/);
});

test("a reorder that fails says so and nothing looks added", async () => {
  const { section, pick, press } = await mountOrders({ "ebag/reorder": () => { throw new Error("eBag rejected the sign-in"); } });
  await pick(ORDER_KEY);
  await press("Reorder all 3 products");
  await press("Add to the cart");
  assert.match(section().textContent, /Could not reorder: eBag rejected the sign-in/);
  assert.doesNotMatch(section().textContent, /Added/);
});

test("an order whose products were not read yet says so, with no buttons to reorder it", async () => {
  const { section, pick } = await mountOrders({ "ebag/order": () => { throw new Error("The products of this order have not been read yet."); } });
  await pick(ORDER_KEY);
  assert.match(section().textContent, /have not been read yet/);
  assert.equal([...section().querySelectorAll("button")].some((b) => /Reorder/.test(b.textContent)), false);
});

test("products already in the cart are not reported as a failed reorder when the cart cannot be read again", async () => {
  const { section, pick, press } = await mountOrders({ "ebag/refresh": () => { throw new Error("eBag is busy"); } });
  await pick(ORDER_KEY);
  await press("Reorder all 3 products");
  await press("Add to the cart");
  const text = section().textContent;
  assert.match(text, /Added 1 product to the cart\./);
  assert.match(text, /could not be read again just now \(eBag is busy\)/);
  assert.doesNotMatch(text, /Could not reorder/);
});

test("the latest order lists its products briefly, and today's prices only where an order is chosen", async () => {
  const { root, pick, press } = await mountOrders();
  await pick(ORDER_KEY);
  await press("Check today's prices");
  const latest = root.querySelector('[aria-label="Latest order"]');
  assert.doesNotMatch(latest.textContent, /Today 2 ×/);
  assert.match(latest.textContent, /2 × 1\.79 EUR = 3\.58 EUR/);
});

test("the Overview explains why the history has fewer orders than eBag counts", async () => {
  const account = { ...ACCOUNT, profile: { order_count: 167 } };
  const { app } = await mount({
    "ebag/overview": {
      accounts: [account], unavailable: [], mappings: [], unknown: [], assets_version: "v",
      history: { orders: 155, products: 800, complete: true, importing: false, walks: { e1: { listed: 167, delivered: 155, not_delivered: 12, same_key: 0, failed: 0 } } },
    },
  });
  await app._showView("overview");
  await later(20);
  const note = app.shadowRoot.querySelector('[role="note"]');
  assert.match(note.textContent, /eBag counts 167 orders for this account; its list has 167, 155 of them delivered\./);
  assert.match(note.textContent, /12 not delivered/);
});

// ---- the page stays where it was scrolled ----------------------------------------------------

/* A stand-in for the browser's scroll box around the panel: when the panel is emptied for a
 * moment (it is drawn again from scratch) the page is shorter, and the browser moves a scroll
 * position that is now too far down back up. That is what put the person at the top. */
function scrollBoxAround(app) {
  const box = document.createElement("div");
  app.replaceWith(box);
  box.append(app);
  let top = 0;
  const content = () => (app.shadowRoot.querySelector(".shell") ? 3000 : 40);
  const clamp = () => { top = Math.min(top, Math.max(0, content() - 600)); };
  Object.defineProperty(box, "scrollTop", { get: () => top, set: (value) => { top = value; clamp(); }, configurable: true });
  const replace = app.shadowRoot.replaceChildren.bind(app.shadowRoot);
  app.shadowRoot.replaceChildren = (...nodes) => { replace(...nodes); clamp(); };
  return box;
}

test("drawing the panel again leaves the page where the person scrolled it", async () => {
  const { app } = await mountOrders();
  await app._showView("overview");
  await later(20);
  const box = scrollBoxAround(app);
  box.scrollTop = 900;
  assert.equal(box.scrollTop, 900);

  app._render();
  assert.equal(box.scrollTop, 900, "not back at the top");

  await app._ordersLoad(); // something arriving by itself, as it does all the time
  app._setStatus("A price changed.", "");
  assert.equal(box.scrollTop, 900);
});

test("a page at the top is left at the top, and a scrolling box inside the panel keeps its place", async () => {
  const { app, pick } = await mountOrders();
  const box = scrollBoxAround(app);
  app._render();
  assert.equal(box.scrollTop, 0);

  await pick(ORDER_KEY);
  const list = () => app.shadowRoot.querySelector('[aria-label="Past orders"] .past-lines');
  list().scrollTop = 120;
  app._render();
  assert.equal(list().scrollTop, 120);
});

// ---- spending per month ------------------------------------------------------------------

function monthsBack(count, total = "100.00") {
  const now = new Date();
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - (count - 1 - i), 1);
    return { month: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`, total, orders: 2 };
  });
}

async function mountSpend(months, extra = {}) {
  const mounted = await mount({ "ebag/spend": () => ({ months, complete: true }), ...extra });
  await mounted.app._showView("overview");
  await later(30);
  const card = () => mounted.app.shadowRoot.querySelector('[aria-label="Spending"]');
  return { ...mounted, card };
}

test("the Overview adds up what was spent this month, last month and over the year", async () => {
  const { card } = await mountSpend(monthsBack(14, "100.00"));
  const text = card().textContent;
  assert.match(text, /This month/);
  assert.match(text, /Previous month/);
  assert.match(text, /Same month last year/);
  assert.match(text, /Last 12 months/);
  assert.match(text, /1200\.00 EUR/, "twelve whole months of 100");
  assert.match(text, /100\.00 EUR a month/);
  assert.ok(card().querySelector("svg.icon"), "a coin as its picture");
  assert.equal(card().querySelector("svg.icon").getAttribute("aria-hidden"), "true");
});

test("without orders the card says there is nothing to add up, and a failure is said", async () => {
  const none = await mountSpend([]);
  assert.match(none.card().textContent, /nothing to add up/);
  assert.equal(none.card().querySelector("#ebag-show-spend"), null);
  const broken = await mountSpend([], { "ebag/spend": () => { throw new Error("not ready"); } });
  assert.match(broken.card().textContent, /could not be loaded: not ready/);
});

test("the graph opens in the same popup, with a bar for each month and the figures as a list", async () => {
  const { app, card } = await mountSpend(monthsBack(14));
  card().querySelector("#ebag-show-spend").click();
  await later(30);
  const popup = popover(app);
  assert.equal(popup.getAttribute("role"), "dialog");
  assert.ok(popup.classList.contains("pinned"));
  assert.equal(popup.querySelectorAll("rect.bar").length, 12, "the last twelve months to begin with");
  assert.equal(popup.querySelectorAll("rect.bar.open").length, 1, "the month that is not over looks different");
  assert.equal(popup.querySelectorAll(".price-table tbody tr").length, 12);
  assert.match(popup.querySelector(".price-readout").textContent, /month not over/);
  assert.equal(app.shadowRoot.activeElement?.id, "ebag-price-close", "focus moves into the dialog");
});

test("all the months can be shown, and the arrow keys read out the others", async () => {
  const { app, card } = await mountSpend(monthsBack(20));
  card().querySelector("#ebag-show-spend").click();
  await later(30);
  app.shadowRoot.getElementById("ebag-spend-range").click();
  await later(10);
  assert.equal(popover(app).querySelectorAll("rect.bar").length, 20);
  const wrap = popover(app).querySelector(".spend-wrap");
  const before = popover(app).querySelector(".price-readout").textContent;
  wrap.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
  assert.notEqual(popover(app).querySelector(".price-readout").textContent, before);
  assert.equal(popover(app).querySelectorAll("rect.bar.selected").length, 1);
});

test("the graph closes with Close and with Escape, and the focus returns to its button", async () => {
  const { app, card } = await mountSpend(monthsBack(3));
  const open = async () => { card().querySelector("#ebag-show-spend").click(); await later(20); };
  await open();
  app.shadowRoot.getElementById("ebag-price-close").click();
  await later(10);
  assert.equal(popover(app), null);
  await open();
  document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }));
  await later(10);
  assert.equal(popover(app), null);
});

test("the graph has the Bigger button of the price history and is drawn again when resized", async () => {
  const observers = [];
  globalThis.ResizeObserver = class {
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe() {}
    disconnect() {}
  };
  try {
    const { app, card } = await mountSpend(monthsBack(6));
    app._setPriceSize(null);
    card().querySelector("#ebag-show-spend").click();
    await later(30);
    const wrap = popover(app).querySelector(".spend-wrap");
    const width = () => Number(popover(app).querySelector(".spend-plot").getAttribute("width"));
    const before = width();
    Object.defineProperty(wrap, "clientWidth", { value: 700, configurable: true });
    Object.defineProperty(wrap, "clientHeight", { value: 400, configurable: true });
    for (const watcher of observers) watcher.callback([]);
    assert.ok(width() > before);
    assert.match(app.shadowRoot.getElementById("ebag-price-size").textContent, /Bigger/);
  } finally {
    delete globalThis.ResizeObserver;
  }
});
