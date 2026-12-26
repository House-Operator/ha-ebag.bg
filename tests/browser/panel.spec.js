/* The panel in a real browser (Chromium), against a stand-in for Home Assistant's websocket:
 * what a person does on the cart page, from a tap to what is sent. */

import { expect, test } from "@playwright/test";

const SALAD = { product_id: 4618, name: "Салата", name_en: null, quantity: 2, unit_price_eur: "1.79", line_total_eur: "3.58",
  image_id: null, available: true, barcode: null, barcodes: [], unit_weight_text: null, price_trend: null };
const CHEESE = { ...SALAD, product_id: 7, name: "Сирене", quantity: 1, unit_price_eur: "5.00", line_total_eur: "5.00" };
const CODE = "3800082900567";
const SOLETI = { product_id: 414458, name: "Солети", image_id: null, available: true, price_eur: "0.23" };

/* Home Assistant, as far as the panel talks to it. */
async function openPanel(page) {
  const account = {
    entry_id: "e1", title: "Mariq", device_id: "d1", total_eur: "8.58", avatar_entity_id: null,
    items: [structuredClone(SALAD), structuredClone(CHEESE)],
    status: { ok: true, last_success: new Date().toISOString(), interval_seconds: 300 },
    profile: {}, latest_order: null,
  };
  const calls = [];
  await page.exposeFunction("__ws", (message) => {
    calls.push(message);
    switch (message.type) {
      case "ebag/overview":
        return { accounts: [account], unavailable: [], mappings: [], unknown: [], history: null, assets_version: "v" };
      case "ebag/refresh":
        return account;
      case "ebag/lookup_barcode":
        return { barcode: message.barcode, mapping: { product_id: SOLETI.product_id, name: SOLETI.name } };
      case "ebag/product":
        return SOLETI;
      case "auth/sign_path":
        return { path: message.path };
      case "call_service": {
        const { service, service_data: data } = message;
        const line = account.items.find((i) => i.product_id === data.product_id);
        if (service === "set_cart_quantity" && line) line.quantity = data.quantity;
        if (service === "remove_from_cart") account.items = account.items.filter((i) => i.product_id !== data.product_id);
        return { response: {} };
      }
      default:
        throw new Error(`unexpected ${message.type}`);
    }
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "eBag" })).toBeVisible();
  const services = (name) => calls.filter((c) => c.type === "call_service" && c.service === name);
  return { calls, services, errors, account };
}

async function openCart(page) {
  const panel = await openPanel(page);
  await page.getByRole("button", { name: "Cart (2)" }).click();
  await expect(page.getByRole("heading", { name: "Cart (2)" })).toBeVisible();
  return panel;
}

test("the panel loads in a real browser without a script error", async ({ page }) => {
  const { errors } = await openPanel(page);
  await expect(page.locator("ebag-scanner")).toBeVisible();
  expect(errors).toEqual([]);
});

test("tapping + changes the quantity once, after the taps stop", async ({ page }) => {
  const { services, errors } = await openCart(page);
  const salad = page.locator(".item", { hasText: "Салата" });
  await salad.getByRole("button", { name: "+" }).click();
  await salad.getByRole("button", { name: "+" }).click();
  await expect(salad.locator("input.qty")).toHaveValue("4");
  await expect.poll(() => services("set_cart_quantity").length).toBe(1);
  expect(services("set_cart_quantity")[0].service_data).toMatchObject({ product_id: 4618, quantity: 4, device_id: "d1" });
  await expect(page.getByText("quantity set to 4")).toBeVisible();
  expect(errors).toEqual([]);
});

test("Remove takes a line out and offers Undo", async ({ page }) => {
  const { services } = await openCart(page);
  await page.locator(".item", { hasText: "Сирене" }).getByRole("button", { name: "Remove" }).click();
  await expect(page.getByRole("heading", { name: "Cart (1)" })).toBeVisible();
  expect(services("remove_from_cart")).toHaveLength(1);
  await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
});

test("dragging a line to the left with the mouse removes it", async ({ page }) => {
  const { services } = await openCart(page);
  const row = page.locator(".swipe-fg", { hasText: "Сирене" });
  const box = await row.boundingBox();
  await page.mouse.move(box.x + box.width - 20, box.y + 8);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + 8, { steps: 6 });
  await page.mouse.move(box.x + 10, box.y + 8, { steps: 6 });
  await page.mouse.up();
  await expect.poll(() => services("remove_from_cart").length).toBe(1);
});

test("a scanned barcode adds nothing until it is confirmed", async ({ page }) => {
  const { services } = await openCart(page);
  await page.getByPlaceholder("Type or scan a barcode").fill(CODE);
  await page.getByRole("button", { name: "Use", exact: true }).click();
  await expect(page.getByRole("heading", { name: "How many?" })).toBeVisible();
  await expect(page.getByText("Солети").first()).toBeVisible();
  expect(services("add_to_cart")).toHaveLength(0);
  await page.getByRole("button", { name: "Add to cart" }).click();
  await expect.poll(() => services("add_to_cart").length).toBe(1);
  expect(services("add_to_cart")[0].service_data).toMatchObject({ product_id: SOLETI.product_id, quantity: 1 });
});

test("cancelling the confirmation adds nothing", async ({ page }) => {
  const { services } = await openCart(page);
  await page.getByPlaceholder("Type or scan a barcode").fill(CODE);
  await page.getByRole("button", { name: "Use", exact: true }).click();
  await expect(page.getByRole("heading", { name: "How many?" })).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("heading", { name: "How many?" })).toHaveCount(0);
  expect(services("add_to_cart")).toHaveLength(0);
});
