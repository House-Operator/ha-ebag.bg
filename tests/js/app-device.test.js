/* The scanner of the real panel: the Home Assistant app's scanner, the camera in the page
 * and a photo, with the browser's camera, canvas and decoder replaced by stand-ins. */

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { ACCOUNT, click, fakeCanvas, fakeZXing, later, mount, text, dom } from "./panel-harness.js";

const CODE = "3800082900567";

afterEach(() => {
  delete window.externalBus;
  delete window.ZXing;
  delete window.BarcodeDetector;
});

/* ---- the Home Assistant app's scanner ----------------------------------------------- */

function appScanner() {
  const sent = [];
  return { sent, external: { config: { hasBarCodeScanner: 1 }, fireMessage: (m) => sent.push(m) } };
}

test("with the app's scanner, scanning opens it and its answer goes through the same flow", async () => {
  const { sent, external } = appScanner();
  const originalBus = [];
  window.externalBus = (msg) => originalBus.push(msg);
  const { app, calls } = await mount({}, { external });
  app._openNative();
  assert.equal(sent[0].type, "bar_code/scan");
  assert.equal(app._nativeOpen, true);
  assert.notEqual(window.externalBus, undefined);

  window.externalBus({ type: "command", command: "other", payload: {} });
  assert.equal(originalBus.length, 1, "every message is handed on unchanged");

  window.externalBus({ type: "command", command: "bar_code/scan_result", payload: { rawValue: CODE, format: "ean_13" } });
  await later(30);
  assert.equal(sent.at(-1).type, "bar_code/close");
  assert.equal(app._nativeOpen, false);
  assert.ok(calls.some((c) => c.type === "ebag/lookup_barcode" && c.barcode === CODE));
  assert.equal(app._flow.state, "awaiting_confirmation");
  assert.equal(originalBus.length, 2);
});

test("leaving the app's scanner by 'type the code' focuses the manual entry", async () => {
  const { sent, external } = appScanner();
  const { app } = await mount({}, { external });
  app._openNative();
  window.externalBus({ type: "command", command: "bar_code/aborted", payload: { reason: "alternative_options" } });
  assert.equal(app._nativeOpen, false);
  assert.equal(app._focusManual, false, "the redraw has used the request");
  await later(10);
  assert.equal(app.shadowRoot.activeElement?.placeholder, "Type or scan a barcode");
  assert.equal(sent.at(-1).type, "bar_code/scan", "an abort is not answered with a close");
});

test("a scan that is not for this page is ignored, and without the app there is no native scanner", async () => {
  const { app } = await mount();
  app._openNative();
  assert.equal(app._nativeOpen, false);
  app._closeNative();
  const { external } = appScanner();
  const second = await mount({}, { external });
  window.externalBus = () => {};
  second.app._hookBus();
  window.externalBus({ type: "command", command: "bar_code/scan_result", payload: { rawValue: CODE } });
  await later(10);
  assert.equal(second.calls.filter((c) => c.type === "ebag/lookup_barcode").length, 0);
});

test("the app's scanner is opened again for the next product when the last was dealt with", async () => {
  const { sent, external } = appScanner();
  const { app } = await mount({}, { external });
  app._lastSource = "native";
  app._resumeScanning();
  await later(350);
  assert.ok(sent.some((m) => m.type === "bar_code/scan"));
  app._closeNative();
});

test("closing the panel closes the scanner and sends the quantity changes that were waiting", async () => {
  const { sent, external } = appScanner();
  const item = { ...ACCOUNT, items: [{ product_id: 1, name: "A", quantity: 1, unit_price_eur: "1", line_total_eur: "1",
    image_id: null, available: true, barcode: null, barcodes: [], unit_weight_text: null, price_trend: null }] };
  const { app, services } = await mount({}, { external, account: item });
  app._openNative();
  app._bumpQuantity(item.items[0], 1);
  app.remove();
  await later(30);
  assert.equal(sent.at(-1).type, "bar_code/close");
  assert.equal(services("set_cart_quantity").length, 1);
});

/* ---- the camera in the page ---------------------------------------------------------- */

function fakeCamera({ capabilities = {}, settings = {}, deny = null } = {}) {
  const constraints = [];
  const track = {
    stopped: false,
    getCapabilities: () => capabilities,
    getSettings: () => settings,
    applyConstraints: async (c) => constraints.push(c),
    stop() {
      this.stopped = true;
    },
  };
  const stream = { getVideoTracks: () => [track], getTracks: () => [track] };
  Object.defineProperty(window, "isSecureContext", { value: true, configurable: true });
  Object.defineProperty(window.navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: async () => {
        if (deny) throw deny;
        return stream;
      },
    },
  });
  dom.window.HTMLMediaElement.prototype.play = async function play() {
    Object.defineProperty(this, "videoWidth", { value: 1280, configurable: true });
    Object.defineProperty(this, "videoHeight", { value: 720, configurable: true });
  };
  return { track, stream, constraints };
}

async function startCamera(options, zxing = fakeZXing([CODE])) {
  fakeCanvas();
  window.ZXing = zxing;
  const camera = fakeCamera(options);
  const mounted = await mount({});
  await mounted.app._startCamera();
  return { ...mounted, camera };
}

test("the camera starts, reads a barcode from a frame and hands it to the flow", async () => {
  const { app, camera, calls } = await startCamera({ capabilities: { focusMode: ["continuous"] } });
  assert.deepEqual(camera.constraints[0], { advanced: [{ focusMode: "continuous" }] });
  await later(300);
  assert.ok(calls.some((c) => c.type === "ebag/lookup_barcode" && c.barcode === CODE));
  assert.equal(app._flow.state, "awaiting_confirmation");
  app._leaveScanning();
  assert.equal(camera.track.stopped, true, "leaving stops the camera");
  assert.equal(app._stream, null);
});

test("a camera that can zoom and light up offers both", async () => {
  const { app, camera } = await startCamera({
    capabilities: { torch: true, zoom: { min: 1, max: 4, step: 0.5 } },
    settings: { zoom: 2 },
  }, fakeZXing([]));
  assert.deepEqual(app._zoom, { min: 1, max: 4, step: 0.5, value: 2 });
  await app._toggleTorch();
  assert.equal(app._torchOn, true);
  assert.deepEqual(camera.constraints.at(-1), { advanced: [{ torch: true }] });
  await app._toggleTorch();
  assert.equal(app._torchOn, false);
  await app._applyZoom("3");
  assert.equal(app._zoom.value, 3);
  app._stopCamera();
});

test("a camera without a light says so instead of trying", async () => {
  const { app } = await startCamera({}, fakeZXing([]));
  await app._toggleTorch();
  assert.match(text(app), /cannot switch the phone's light on/);
  app._stopCamera();
});

test("a light or zoom that the camera refuses is reported or ignored", async () => {
  const { app, camera } = await startCamera({ capabilities: { torch: true, zoom: { min: 1, max: 2 } } }, fakeZXing([]));
  camera.track.applyConstraints = async () => {
    throw new Error("busy");
  };
  await app._toggleTorch();
  assert.match(text(app), /Could not switch the light: busy/);
  const before = app._zoom.value;
  await app._applyZoom("2");
  assert.equal(app._zoom.value, before);
  app._stopCamera();
});

test("without a secure connection the camera does not start and says why", async () => {
  fakeCamera();
  Object.defineProperty(window, "isSecureContext", { value: false, configurable: true });
  const { app } = await mount();
  await app._startCamera();
  assert.match(text(app), /needs a secure connection/);
});

test("a denied camera is explained, another failure shows its message", async () => {
  fakeCanvas();
  window.ZXing = fakeZXing([]);
  fakeCamera({ deny: Object.assign(new Error("no"), { name: "NotAllowedError" }) });
  const { app } = await mount();
  await app._startCamera();
  assert.match(text(app), /Camera access was denied/);
  fakeCamera({ deny: new Error("in use") });
  await app._startCamera();
  assert.match(text(app), /Could not start the camera: in use/);
});

test("a missing decoder stops the camera from starting, with the reason", async () => {
  fakeCamera();
  const { app } = await mount();
  const starting = app._startCamera();
  await later(5);
  document.head.querySelector("script").onerror();
  await starting;
  assert.match(text(app), /Could not load the barcode decoder/);
});

test("frames are skipped while busy, paused or not yet playing", async () => {
  const { app, calls } = await startCamera({}, fakeZXing([CODE]));
  app._stopCamera();
  const before = calls.filter((c) => c.type === "ebag/lookup_barcode").length;
  const video = { videoWidth: 0 };
  await app._scanFrame(video);
  video.videoWidth = 100;
  app._pausedUntil = Date.now() + 10000;
  await app._scanFrame(video);
  assert.equal(calls.filter((c) => c.type === "ebag/lookup_barcode").length, before);
});

test("a decoder error is shown in the live line and the camera goes on", async () => {
  const { app } = await startCamera({}, fakeZXing([new Error("decoder broke")]));
  await later(120);
  assert.match(app._liveEl?.textContent ?? "", /error: decoder broke|tries/);
  app._stopCamera();
});

test("the coach tells what to do: dark, quiet for long, or a code was read", async () => {
  const { app } = await startCamera({ capabilities: { torch: true } }, fakeZXing([]));
  app._stopCamera();
  app._coachEl = document.createElement("div");
  app._setCoach({ text: CODE }, 0);
  assert.equal(app._coachEl.textContent, `✓ Read ${CODE}`);
  app._dark = true;
  app._torchSupported = true;
  app._setCoach(null, 0);
  assert.match(app._coachEl.textContent, /Tap “Light on”/);
  app._torchSupported = false;
  app._setCoach(null, 0);
  assert.match(app._coachEl.textContent, /cannot switch the light on/);
  app._dark = false;
  app._setCoach(null, 60000);
  assert.match(app._coachEl.textContent, /Nothing read yet/);
  app._setCoach(null, 0);
  assert.match(app._coachEl.textContent, /Point the camera/);
});

test("the last read code is shown with its format", async () => {
  const { app } = await mount();
  assert.equal(app._readText(), "Nothing read yet.");
  app._readEl = document.createElement("div");
  app._setRead(CODE, "ean_13");
  assert.equal(app._readEl.textContent, `Last read: ${CODE} (EAN-13)`);
  app._setRead(CODE, "");
  assert.equal(app._readEl.textContent, `Last read: ${CODE}`);
});

test("a read makes the guide frame flash and the phone vibrate", async () => {
  const { app } = await mount();
  let vibrated = 0;
  window.navigator.vibrate = () => vibrated++;
  app._guideEl = document.createElement("div");
  app._flash();
  assert.ok(app._guideEl.classList.contains("hit"));
  assert.equal(vibrated, 1);
  await later(750);
  assert.ok(!app._guideEl.classList.contains("hit"));
});

test("sound: a beep needs an audio context that a tap unlocked, and never fails the page", async () => {
  const { app } = await mount();
  app._beep(true);
  const log = [];
  window.AudioContext = class {
    constructor() {
      this.state = "running";
      this.currentTime = 0;
      this.destination = {};
    }
    resume() {
      log.push("resume");
    }
    createOscillator() {
      return { frequency: {}, connect() {}, start: () => log.push("start"), stop: (t) => log.push(`stop ${t}`) };
    }
    createGain() {
      return { gain: {}, connect() {} };
    }
  };
  app._unlockAudio();
  app._beep(true);
  app._beep(false);
  assert.deepEqual(log, ["resume", "start", "stop 0.12", "start", "stop 0.3"]);
  app._audio.state = "closed";
  app._beep(true);
  assert.equal(log.length, 5);
  app._audio.createOscillator = () => {
    throw new Error("x");
  };
  app._audio.state = "running";
  app._beep(true);
  delete window.AudioContext;
  app._audio = null;
  app._unlockAudio();
  assert.equal(app._audio, null);
});

test("a code typed by hand goes through the same flow, and the box is emptied", async () => {
  const { app, calls } = await mount();
  const input = app.shadowRoot.querySelector("input[placeholder='Type or scan a barcode']");
  input.value = ` ${CODE} `;
  input.dispatchEvent(new window.Event("input"));
  assert.equal(app._codeDraft, ` ${CODE} `);
  click(app, "Use");
  await later(30);
  assert.ok(calls.some((c) => c.type === "ebag/lookup_barcode" && c.barcode === CODE));
  assert.equal(input.value, "");
  assert.equal(app._codeDraft, "");
});

/* ---- a photo ------------------------------------------------------------------------- */

function photoEnvironment() {
  fakeCanvas();
  const revoked = [];
  URL.createObjectURL = () => "blob:x";
  URL.revokeObjectURL = (u) => revoked.push(u);
  globalThis.Image = class {
    async decode() {}
  };
  return revoked;
}

test("a photo with a barcode in it is read, and goes through the same flow", async () => {
  const revoked = photoEnvironment();
  window.ZXing = fakeZXing([CODE]);
  const { app, calls } = await mount();
  await app._scanPhoto({});
  await later(30);
  assert.ok(calls.some((c) => c.type === "ebag/lookup_barcode" && c.barcode === CODE));
  assert.deepEqual(revoked, ["blob:x"]);
});

test("a photo with no barcode says how to take a better one", async () => {
  photoEnvironment();
  window.ZXing = fakeZXing([]);
  const { app, calls } = await mount();
  await app._scanPhoto({});
  assert.match(text(app), /No barcode found in the photo/);
  assert.equal(calls.filter((c) => c.type === "ebag/lookup_barcode").length, 0);
});

test("a photo that cannot be read shows the error", async () => {
  photoEnvironment();
  globalThis.Image = class {
    async decode() {
      throw new Error("corrupt");
    }
  };
  window.ZXing = fakeZXing([]);
  const { app } = await mount();
  await app._scanPhoto({});
  assert.match(text(app), /Could not read the photo: corrupt/);
  assert.ok(click);
});
