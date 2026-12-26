/* The barcode decoder: which plan crops what, and how the browser's detector and ZXing are tried. */

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { ChecksumException, FormatException, NotFoundException, dom, fakeCanvas, fakeZXing } from "./panel-harness.js";
import {
  BAND,
  Decoder,
  FORMATS,
  LIVE_PLANS,
  MAX_WIDTH,
  PHOTO_PLANS,
  TARGET_WIDTH,
  loadScript,
  sizeOf,
} from "../../custom_components/ebag/frontend/lib/decoder.js";

afterEach(() => {
  delete window.BarcodeDetector;
  delete window.ZXing;
  document.head.replaceChildren();
});

const video = (width, height) => {
  const element = document.createElement("video");
  Object.defineProperty(element, "videoWidth", { value: width });
  Object.defineProperty(element, "videoHeight", { value: height });
  return element;
};

test("the live plans start with the guide band, and a photo is tried in many ways", () => {
  assert.deepEqual(LIVE_PLANS[0], { ...BAND, angle: 0 });
  assert.equal(LIVE_PLANS.length, 4);
  assert.equal(PHOTO_PLANS.length, 20);
  assert.ok(PHOTO_PLANS.every((plan) => typeof plan.angle === "number"));
});

test("the size of a video is its frame, the size of an image its natural size", () => {
  assert.deepEqual(sizeOf(video(1280, 720)), [1280, 720]);
  assert.deepEqual(sizeOf({ naturalWidth: 640, naturalHeight: 480 }), [640, 480]);
  assert.deepEqual(sizeOf({ width: 10, height: 20 }), [10, 20]);
});

test("a script that is already there is not loaded again, a missing one is added", async () => {
  window.ZXing = {};
  await loadScript("/ebag_static/zxing.min.js");
  delete window.ZXing;
  const pending = loadScript("/ebag_static/zxing.min.js");
  const script = document.head.querySelector("script[src='/ebag_static/zxing.min.js']");
  assert.ok(script);
  script.onload();
  await pending;
  const failing = loadScript("/x.js");
  document.head.querySelector("script[src='/x.js']").onerror();
  await assert.rejects(failing, /Could not load the barcode decoder \(\/x\.js\)/);
});

test("a small region is enlarged, a large one reduced, and the crop follows the plan", () => {
  const drawn = fakeCanvas();
  const decoder = new Decoder(null, { detect: async () => [] });
  const small = decoder._draw(video(1000, 1000), { x: 0.1, y: 0.2, w: 0.5, h: 0.2, angle: 0 });
  assert.equal(small.width, 1400, "500 px wide is enlarged to the target width");
  assert.equal(small.height, Math.round(200 * 2.8));
  const crop = drawn.find(([name]) => name === "drawImage");
  assert.deepEqual(crop.slice(2), [100, 200, 500, 200, -small.width / 2, -small.height / 2, small.width, small.height]);
  const large = decoder._draw(video(4000, 3000), { x: 0, y: 0, w: 1, h: 1, angle: 3 });
  assert.equal(large.width, MAX_WIDTH);
  assert.ok(drawn.some(([name]) => name === "rotate"));
  const tiny = decoder._draw(video(100, 100), { x: 0, y: 0, w: 0.1, h: 0.1, angle: 0 });
  assert.equal(tiny.width, 30, "never more than 3x");
  assert.ok(TARGET_WIDTH > tiny.width);
});

test("the brightness is the average of a tiny copy", () => {
  fakeCanvas({ pixel: 100 });
  const decoder = new Decoder(null, null);
  assert.ok(Math.abs(decoder.brightness(video(100, 100)) - 100) < 0.01);
});

test("the browser's detector answers first, and ZXing is not asked then", async () => {
  fakeCanvas();
  const zxing = fakeZXing(["should-not-be-read"]);
  const decoder = new Decoder(zxing, { detect: async () => [{ rawValue: "3800082900567", format: "ean_13" }] });
  assert.deepEqual(await decoder.decode(video(1000, 1000), LIVE_PLANS[0]), {
    text: "3800082900567",
    format: "ean_13",
    via: "browser",
  });
  assert.equal(decoder.name, "browser + ZXing");
});

test("ZXing is tried when the detector finds nothing", async () => {
  fakeCanvas();
  const decoder = new Decoder(fakeZXing(["4001234567890"]), { detect: async () => [{ rawValue: "" }] });
  const found = await decoder.decode(video(1000, 1000), LIVE_PLANS[0]);
  assert.deepEqual(found, { text: "4001234567890", format: "ean_13", via: "ZXing" });
});

test("nothing found is null, whichever of the three 'not found' errors ZXing throws", async () => {
  fakeCanvas();
  const decoder = new Decoder(fakeZXing([new NotFoundException("a")]), null);
  // The classes are shared module-level, so any of the three counts.
  assert.equal(await decoder.decode(video(1000, 1000), LIVE_PLANS[0]), null);
  const checksum = new Decoder(fakeZXing([new ChecksumException("c")]), null);
  assert.equal(await checksum.decode(video(1000, 1000), LIVE_PLANS[0]), null);
  const format = new Decoder(fakeZXing([new FormatException("f")]), null);
  assert.equal(await format.decode(video(1000, 1000), LIVE_PLANS[0]), null);
});

test("any other ZXing error is raised, and no decoder at all finds nothing", async () => {
  fakeCanvas();
  const broken = new Decoder(fakeZXing([new Error("boom")]), null);
  await assert.rejects(broken.decode(video(1000, 1000), LIVE_PLANS[0]), /boom/);
  const nothing = new Decoder(null, { detect: async () => [] });
  assert.equal(await nothing.decode(video(1000, 1000), LIVE_PLANS[0]), null);
  assert.equal(nothing.name, "browser");
});

test("create uses the browser's detector with the formats it supports", async () => {
  fakeCanvas();
  window.ZXing = fakeZXing([]);
  let options = null;
  window.BarcodeDetector = class {
    static async getSupportedFormats() {
      return ["ean_13", "qr_code", "aztec"];
    }
    constructor(opts) {
      options = opts;
    }
  };
  const decoder = await Decoder.create();
  assert.deepEqual(options.formats, ["ean_13", "qr_code"]);
  assert.equal(decoder.name, "browser + ZXing");
  assert.ok(FORMATS.includes("ean_13"));
});

test("create falls back to ZXing alone when the detector fails or supports nothing", async () => {
  fakeCanvas();
  window.ZXing = fakeZXing([]);
  window.BarcodeDetector = class {
    static async getSupportedFormats() {
      throw new Error("no");
    }
  };
  assert.equal((await Decoder.create()).name, "ZXing");
  window.BarcodeDetector = class {
    static async getSupportedFormats() {
      return ["aztec"];
    }
  };
  assert.equal((await Decoder.create()).name, "ZXing");
});

test("create fails with the reason when there is no decoder at all", async () => {
  window.BarcodeDetector = undefined;
  const failing = Decoder.create();
  document.head.querySelector("script[src='/ebag_static/zxing.min.js']").onerror();
  await assert.rejects(failing, /Could not load the barcode decoder/);
  assert.ok(dom);
});
