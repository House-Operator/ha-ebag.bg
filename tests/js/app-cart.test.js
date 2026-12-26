/* The cart page of the real panel: quantities, removal, pictures and the swipe gesture. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { ACCOUNT, LINE, click, later, mount, text } from "./panel-harness.js";

const withLines = (...lines) => ({ ...ACCOUNT, items: lines, total_eur: "9.99" });
const SECOND = { ...LINE, product_id: 7, name: "Сирене", quantity: 1, unit_price_eur: "5.00", line_total_eur: "5.00" };

test("the cart lists every line with its price, and the swipe hint", async () => {
  const { app } = await mount({}, { account: withLines(LINE, SECOND) });
  assert.match(text(app), /Cart \(2\)/);
  assert.match(text(app), /4618 · Салата/);
  assert.match(text(app), /1\.79 EUR each/);
  assert.match(text(app), /Swipe a line to the left/);
});

test("tapping + three times sends one quantity change after the taps stop", async () => {
  const { app, services } = await mount({}, { account: withLines(LINE) });
  for (let i = 0; i < 3; i++) click(app, "+");
  assert.equal(app._shownQuantity(LINE), 5);
  assert.equal(services("set_cart_quantity").length, 0, "nothing is sent while the taps go on");
  await later(900);
  const sent = services("set_cart_quantity");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].service_data.quantity, 5);
  assert.equal(sent[0].service_data.product_id, 4618);
  assert.equal(sent[0].service_data.device_id, "d1");
  assert.match(text(app), /quantity set to 5/);
});

test("returning to the cart's own quantity sends nothing", async () => {
  const { app, services } = await mount({}, { account: withLines(LINE) });
  click(app, "+");
  click(app, "−");
  await later(900);
  assert.equal(services("set_cart_quantity").length, 0);
});

test("a quantity typed with a comma is read, a bad one is refused", async () => {
  const { app, services } = await mount({}, { account: withLines(LINE) });
  app._setQuantity(LINE, "2,5");
  assert.equal(app._shownQuantity(LINE), 2.5);
  app._setQuantity(LINE, "abc");
  assert.match(text(app), /Enter a quantity of 0 or more/);
  app._setQuantity(LINE, "-1");
  assert.match(text(app), /Enter a quantity of 0 or more/);
  await later(900);
  assert.equal(services("set_cart_quantity").length, 1);
});

test("a quantity of 0 removes the line, and Undo puts the same quantity back", async () => {
  const { app, services } = await mount({}, { account: withLines(LINE) });
  app._setQuantity(LINE, "0");
  await later(900);
  assert.equal(services("remove_from_cart").length, 1);
  assert.match(text(app), /Removed Салата \(2\)/);
  click(app, "Undo");
  await later(30);
  const back = services("add_to_cart");
  assert.equal(back.length, 1);
  assert.equal(back[0].service_data.quantity, 2);
  assert.match(text(app), /Put back Салата/);
});

test("Remove takes the line out at once", async () => {
  const { app, services } = await mount({}, { account: withLines(LINE) });
  click(app, "Remove");
  await later(30);
  assert.equal(services("remove_from_cart").length, 1);
});

test("a change that fails is shown, and the controls work again", async () => {
  const { app } = await mount({ remove_from_cart: new Error("eBag is down") }, { account: withLines(LINE) });
  click(app, "Remove");
  await later(30);
  assert.match(text(app), /eBag is down/);
  assert.equal(app._working, false);
});

test("Refresh reads the cart from eBag again", async () => {
  const { app, calls } = await mount({}, { account: withLines(LINE) });
  await app._sync();
  assert.ok(calls.some((c) => c.type === "ebag/refresh"));
  assert.match(text(app), /Cart refreshed from eBag/);
});

test("clearing the cart asks first, and does nothing when declined", async () => {
  const { app, services } = await mount({}, { account: withLines(LINE) });
  window.confirm = () => false;
  click(app, "Clear cart");
  await later(20);
  assert.equal(services("clear_cart").length, 0);
  window.confirm = () => true;
  click(app, "Clear cart");
  await later(20);
  assert.equal(services("clear_cart").length, 1);
  assert.match(text(app), /The cart is empty/);
});

test("changing the account drops quantity changes that were not sent yet", async () => {
  const other = { ...ACCOUNT, entry_id: "e2", title: "Pesho", device_id: "d2", items: [SECOND] };
  const { app, services } = await mount({}, { account: withLines(LINE), overview: { accounts: [withLines(LINE), other] } });
  click(app, "+");
  app._selectAccount("e2");
  await later(900);
  assert.equal(services("set_cart_quantity").length, 0);
  assert.equal(app._entryId, "e2");
  assert.match(text(app), /Сирене/);
});

test("the cart search narrows the lines and says how many are shown", async () => {
  const { app } = await mount({ "ebag/search_products": { query: "сир", items: [], bought: 0, live: false, live_error: null } },
    { account: withLines(LINE, SECOND) });
  const search = app.shadowRoot.querySelector("#ebag-cart-search");
  search.value = "сир";
  search.dispatchEvent(new window.Event("input"));
  assert.match(text(app), /Showing 1 of 2 lines/);
  search.value = "zzz";
  search.dispatchEvent(new window.Event("input"));
  assert.match(text(app), /No product in the cart matches/);
  click(app, "Show everything");
  assert.match(text(app), /Swipe a line to the left/);
});

test("the cart can be sorted and filtered", async () => {
  const { app } = await mount({}, { account: withLines(LINE, { ...SECOND, available: false }) });
  const names = () => [...app.shadowRoot.querySelectorAll(".cart-list .name")].map((n) => n.textContent);
  assert.deepEqual(names(), ["4618 · Салата", "7 · Сирене"]);
  const sort = app.shadowRoot.querySelector("#ebag-cart-sort");
  sort.value = "name";
  sort.dispatchEvent(new window.Event("change"));
  assert.deepEqual(names(), ["4618 · Салата", "7 · Сирене"].sort((a, b) => a.split(" · ")[1].localeCompare(b.split(" · ")[1], "bg")));
  const filter = app.shadowRoot.querySelector("#ebag-cart-filter");
  filter.value = "unavailable";
  filter.dispatchEvent(new window.Event("change"));
  assert.deepEqual(names(), ["7 · Сирене"]);
  assert.match(text(app), /Showing 1 of 2 lines/);
});

test("an empty cart says so and still offers the search", async () => {
  const { app } = await mount();
  assert.match(text(app), /The cart is empty/);
  assert.ok(app.shadowRoot.querySelector("#ebag-cart-search"));
});

/* ---- pictures ---------------------------------------------------------------------- */

test("a picture comes through a link Home Assistant signs, once per image", async () => {
  const withPicture = { ...LINE, image_id: "img1" };
  const { app, calls } = await mount({}, { account: withLines(withPicture) });
  await later(20);
  const img = app.shadowRoot.querySelector("img");
  assert.ok(img, "the picture is shown");
  assert.equal(img.getAttribute("src"), "/api/ebag/image/img1");
  assert.equal(calls.filter((c) => c.type === "auth/sign_path").length, 1);
  img.dispatchEvent(new window.Event("load"));
  assert.ok(app._pictures.shown.has("img1"));
});

test("a picture that cannot be signed shows a mark and the reason", async () => {
  const withPicture = { ...LINE, image_id: "img2" };
  const { app } = await mount({ "auth/sign_path": new Error("no way") }, { account: withLines(withPicture) });
  await later(20);
  assert.ok(app.shadowRoot.querySelector(".nopic"));
  assert.equal(app._imageError, "no way");
});

test("a picture the browser cannot show is probed, and the reason is kept", async () => {
  const withPicture = { ...LINE, image_id: "img3" };
  const { app } = await mount({}, { account: withLines(withPicture) });
  globalThis.fetch = async () => ({ ok: false, status: 404, headers: { get: () => null } });
  await later(20);
  app.shadowRoot.querySelector("img").dispatchEvent(new window.Event("error"));
  await later(20);
  assert.equal(app._imageError, "HTTP 404");
  assert.ok(app._pictures.failed.has("img3"));

  globalThis.fetch = async () => ({ ok: true, status: 200, headers: { get: () => "text/html" } });
  await app._probeImage("img3", "/x");
  assert.match(app._images.get("img3").error, /could not show it \(text\/html\)/);
  globalThis.fetch = async () => {
    throw new Error("offline");
  };
  await app._probeImage("img3", "/x");
  assert.equal(app._images.get("img3").error, "offline");
});

/* ---- swipe to remove --------------------------------------------------------------- */

function touch(target, type, x, y) {
  const event = new window.Event(type, { bubbles: true, cancelable: true });
  event.touches = [{ clientX: x, clientY: y }];
  target.dispatchEvent(event);
  return event;
}

test("dragging a line far enough to the left removes it", async () => {
  const { app, services } = await mount({}, { account: withLines(LINE) });
  const front = app.shadowRoot.querySelector(".swipe-fg");
  touch(front, "touchstart", 300, 100);
  const moved = touch(front, "touchmove", 100, 102);
  assert.equal(moved.defaultPrevented, true, "the page does not scroll while the line is dragged");
  assert.equal(front.style.transform, "translateX(-200px)");
  front.dispatchEvent(new window.Event("touchend"));
  await later(300);
  assert.equal(services("remove_from_cart").length, 1);
});

test("a short drag springs back and removes nothing", async () => {
  const { app, services } = await mount({}, { account: withLines(LINE) });
  const front = app.shadowRoot.querySelector(".swipe-fg");
  touch(front, "touchstart", 300, 100);
  touch(front, "touchmove", 280, 100);
  front.dispatchEvent(new window.Event("touchend"));
  await later(300);
  assert.equal(front.style.transform, "");
  assert.equal(services("remove_from_cart").length, 0);
});

test("a vertical drag is the page scrolling, not a swipe", async () => {
  const { app, services } = await mount({}, { account: withLines(LINE) });
  const front = app.shadowRoot.querySelector(".swipe-fg");
  touch(front, "touchstart", 300, 100);
  const moved = touch(front, "touchmove", 298, 200);
  assert.equal(moved.defaultPrevented, false);
  front.dispatchEvent(new window.Event("touchend"));
  await later(300);
  assert.equal(services("remove_from_cart").length, 0);
});

test("the mouse swipes with pointer events, and only the mouse", async () => {
  const { app, services } = await mount({}, { account: withLines(LINE) });
  const front = app.shadowRoot.querySelector(".swipe-fg");
  const pointer = (type, x, y, pointerType = "mouse") => {
    const event = new window.Event(type, { bubbles: true });
    Object.assign(event, { pointerType, clientX: x, clientY: y, pointerId: 1 });
    front.dispatchEvent(event);
  };
  pointer("pointerdown", 300, 100, "touch");
  pointer("pointermove", 100, 100, "touch");
  pointer("pointerup", 100, 100, "touch");
  assert.equal(front.style.transform, "", "touch pointer events are left to the touch handlers");
  pointer("pointerdown", 300, 100);
  pointer("pointermove", 100, 100);
  pointer("pointerup", 100, 100);
  await later(300);
  assert.equal(services("remove_from_cart").length, 1);
  pointer("pointercancel", 0, 0);
});

test("buttons and fields inside a line do not start a swipe", async () => {
  const { app } = await mount({}, { account: withLines(LINE) });
  const front = app.shadowRoot.querySelector(".swipe-fg");
  const button = front.querySelector("button");
  const start = new window.Event("touchstart", { bubbles: true });
  start.touches = [{ clientX: 300, clientY: 100 }];
  button.dispatchEvent(start);
  const moved = touch(front, "touchmove", 100, 100);
  assert.equal(moved.defaultPrevented, false);
});
