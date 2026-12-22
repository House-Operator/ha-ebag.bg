import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { installDom } from "./dom-stub.js";

const FRONTEND = resolve(dirname(fileURLToPath(import.meta.url)), "../../custom_components/ebag/frontend");

function sources(dir = FRONTEND) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return name.endsWith(".js") && name !== "zxing.min.js" ? [path] : [];
  });
}

test("every relative import points at a file the integration ships", () => {
  const pattern = /(?:import|export)\s[^;]*?from\s+"(\.[^"]+)"|import\s+"(\.[^"]+)"/g;
  for (const file of sources()) {
    for (const match of readFileSync(file, "utf8").matchAll(pattern)) {
      const target = resolve(dirname(file), match[1] ?? match[2]);
      assert.ok(statSync(target, { throwIfNoEntry: false })?.isFile(), `${file} imports missing ${target}`);
    }
  }
});

test("the entry point registers the panel element", async () => {
  const defined = installDom();
  await import("../../custom_components/ebag/frontend/ebag-scanner.js");
  assert.ok(defined.has("ebag-scanner"));
});

test("leaving the scanner drops anything half-done, and nothing is added", async () => {
  const defined = installDom();
  await import("../../custom_components/ebag/frontend/ebag-scanner.js?second");
  const App = defined.get("ebag-scanner") ?? globalThis.customElements.get("ebag-scanner");
  const app = Object.create(App.prototype);
  const { ScanFlow } = await import("../../custom_components/ebag/frontend/lib/scan-flow.js");
  app._flow = new ScanFlow();
  const [identify] = app._flow.dispatch({ type: "CODE", code: "3800082900567" });
  app._flow.dispatch({ type: "IDENTIFIED", requestId: identify.requestId, product: { product_id: 1, name: "x" } });
  assert.ok(app._add, "a product is waiting for confirmation");
  const calls = [];
  app._stopCamera = () => calls.push("camera");
  app._closeNative = () => calls.push("native");
  app._pendingMap = { barcode: "123" };
  app._leaveScanning();
  assert.deepEqual(calls, ["camera", "native"]);
  assert.equal(app._add, null);
  assert.equal(app._pendingMap, null);
  assert.equal(app._flow.dispatch({ type: "CONFIRM" }).length, 0, "nothing can be confirmed any more");
});

test("changing page leaves the scanner first", async () => {
  const defined = installDom();
  await import("../../custom_components/ebag/frontend/ebag-scanner.js?third");
  const App = defined.get("ebag-scanner");
  const app = Object.create(App.prototype);
  const calls = [];
  app._leaveScanning = () => calls.push("leave");
  app._render = () => calls.push("render");
  app._load = async () => calls.push("load");
  app._showView("cart");
  assert.equal(app._view, "cart");
  assert.equal(calls[0], "leave");
});
