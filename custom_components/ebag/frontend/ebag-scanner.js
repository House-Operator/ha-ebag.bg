/*
 * eBag scanner panel: scan a barcode with the phone camera to add its product to the
 * cart, or map an unknown barcode to a product. Works in the Home Assistant app and in
 * a browser; the camera needs a secure (https) address.
 */

const ZXING_URL = "/ebag_static/zxing.min.js";
const FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "itf", "qr_code"];
const SAME_CODE_PAUSE_MS = 3000;
const FRAME_GAP_MS = 60;
const HINT_AFTER_MS = 8000;
// Barcodes are read best when each bar is a few pixels wide: small regions are enlarged
// to about TARGET_WIDTH pixels (at most 3x), very large ones reduced to MAX_WIDTH.
const TARGET_WIDTH = 1400;
const MAX_WIDTH = 1600;
const MAX_UPSCALE = 3;

// The region of the picture that is searched, as fractions of its size. The camera view
// draws the same region as its guide frame.
const BAND = { x: 0.03, y: 0.3, w: 0.94, h: 0.4 };
const FULL = { x: 0, y: 0, w: 1, h: 1 };
// Live camera: one attempt per frame, cycling through these.
const LIVE_PLANS = [
  { ...BAND, angle: 0 },
  { ...FULL, angle: 0 },
  { ...BAND, angle: -3 },
  { ...BAND, angle: 3 },
];
// A photo is read once, so try everything: the whole picture, three bands and small tilts.
const PHOTO_PLANS = [0, -3, 3, -6, 6].flatMap((angle) =>
  [FULL, { x: 0, y: 0.1, w: 1, h: 0.45 }, { x: 0, y: 0.3, w: 1, h: 0.4 }, { x: 0, y: 0.5, w: 1, h: 0.45 }].map(
    (region) => ({ ...region, angle })
  )
);

const STYLE = `
  :host { display: block; padding: 16px; max-width: 720px; margin: 0 auto;
    color: var(--primary-text-color); font-family: var(--paper-font-body1_-_font-family, sans-serif); }
  h1 { font-size: 22px; margin: 0 0 12px; }
  h2 { font-size: 16px; margin: 20px 0 8px; }
  .card { background: var(--card-background-color, #fff); border-radius: 12px; padding: 12px;
    box-shadow: var(--ha-card-box-shadow, 0 1px 3px rgba(0,0,0,.2)); margin-bottom: 12px; }
  .viewfinder { position: relative; overflow: hidden; border-radius: 8px; line-height: 0; background: #000; }
  video { width: 100%; height: auto; display: block; }
  .guide { position: absolute; left: 3%; top: 30%; width: 94%; height: 40%; box-sizing: border-box;
    border: 2px solid rgba(255,255,255,.9); border-radius: 8px; pointer-events: none;
    box-shadow: 0 0 0 9999px rgba(0,0,0,.3); transition: border-color .2s, box-shadow .2s; }
  .guide.hit { border-color: #4caf50; box-shadow: 0 0 0 9999px rgba(46,125,50,.45); }
  .live { font: 12px monospace; color: var(--secondary-text-color); margin: 6px 0; overflow-wrap: anywhere; }
  .read { font-weight: 500; margin: 4px 0; overflow-wrap: anywhere; }
  .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin: 8px 0; }
  button, select, input { font: inherit; padding: 8px 12px; border-radius: 8px;
    border: 1px solid var(--divider-color, #ccc); background: var(--card-background-color, #fff);
    color: var(--primary-text-color); }
  button.primary { background: var(--primary-color); color: var(--text-primary-color, #fff); border: 0; }
  button.danger { color: var(--error-color, #b00020); }
  input { flex: 1; min-width: 120px; }
  .status { padding: 8px 12px; border-radius: 8px; margin: 8px 0; background: var(--secondary-background-color, #eee); }
  .status.ok { background: var(--success-color, #2e7d32); color: #fff; }
  .status.error { background: var(--error-color, #b00020); color: #fff; }
  .item { display: flex; gap: 12px; align-items: center; padding: 8px 0;
    border-top: 1px solid var(--divider-color, #ddd); }
  .item:first-child { border-top: 0; }
  .item img, .item .noimg { width: 56px; height: 56px; object-fit: contain; border-radius: 6px;
    background: var(--secondary-background-color, #eee); flex: none; }
  .item .info { flex: 1; min-width: 0; }
  .item .name { font-weight: 500; overflow-wrap: anywhere; }
  .item .meta { font-size: 13px; color: var(--secondary-text-color); overflow-wrap: anywhere; }
  .unavailable { color: var(--error-color, #b00020); font-weight: 500; }
  .hint { font-size: 13px; color: var(--secondary-text-color); }
`;

function sizeOf(source) {
  return source instanceof HTMLVideoElement
    ? [source.videoWidth, source.videoHeight]
    : [source.naturalWidth || source.width, source.naturalHeight || source.height];
}

function loadScript(url) {
  if (window.ZXing) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = url;
    script.onload = resolve;
    script.onerror = () => reject(new Error(`Could not load the barcode decoder (${url})`));
    document.head.appendChild(script);
  });
}

/* Finds a barcode in a video frame or an image: crops the region of a plan, scales it to
 * a size the decoder reads well, tilts it a little if the plan says so, and decodes it with
 * the browser's own detector when there is one, then with ZXing. */
class Decoder {
  constructor(zxing, native) {
    this._z = zxing;
    this._native = native;
    this._canvas = document.createElement("canvas");
    this._ctx = this._canvas.getContext("2d", { willReadFrequently: true });
    if (zxing) {
      this._reader = new zxing.MultiFormatReader();
      const hints = new Map();
      hints.set(zxing.DecodeHintType.POSSIBLE_FORMATS, [
        zxing.BarcodeFormat.EAN_13,
        zxing.BarcodeFormat.EAN_8,
        zxing.BarcodeFormat.UPC_A,
        zxing.BarcodeFormat.UPC_E,
        zxing.BarcodeFormat.CODE_128,
        zxing.BarcodeFormat.CODE_39,
        zxing.BarcodeFormat.ITF,
        zxing.BarcodeFormat.QR_CODE,
      ]);
      hints.set(zxing.DecodeHintType.TRY_HARDER, true);
      this._reader.setHints(hints);
    }
  }

  static async create() {
    let native = null;
    if (window.BarcodeDetector) {
      try {
        const supported = await window.BarcodeDetector.getSupportedFormats();
        const formats = FORMATS.filter((format) => supported.includes(format));
        if (formats.length) native = new window.BarcodeDetector({ formats });
      } catch (_) {
        native = null;
      }
    }
    let zxing = null;
    let failure = null;
    try {
      await loadScript(ZXING_URL);
      zxing = window.ZXing;
    } catch (err) {
      failure = err;
    }
    if (!native && !zxing) throw failure;
    return new Decoder(zxing, native);
  }

  get name() {
    return [this._native && "browser", this._z && "ZXing"].filter(Boolean).join(" + ");
  }

  _draw(source, plan) {
    const [sw, sh] = sizeOf(source);
    const cx = Math.round(plan.x * sw);
    const cy = Math.round(plan.y * sh);
    const cw = Math.max(1, Math.round(plan.w * sw));
    const ch = Math.max(1, Math.round(plan.h * sh));
    let scale = 1;
    if (cw < TARGET_WIDTH) scale = Math.min(MAX_UPSCALE, TARGET_WIDTH / cw);
    else if (cw > MAX_WIDTH) scale = MAX_WIDTH / cw;
    const width = Math.round(cw * scale);
    const height = Math.round(ch * scale);
    const canvas = this._canvas;
    canvas.width = width;
    canvas.height = height;
    const ctx = this._ctx;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate((plan.angle * Math.PI) / 180);
    ctx.drawImage(source, cx, cy, cw, ch, -width / 2, -height / 2, width, height);
    ctx.restore();
    return canvas;
  }

  /* Returns {text, format, via} or null when this plan finds nothing. */
  async decode(source, plan) {
    const canvas = this._draw(source, plan);
    if (this._native) {
      const found = (await this._native.detect(canvas))[0];
      if (found?.rawValue) return { text: found.rawValue, format: found.format, via: "browser" };
    }
    if (!this._z) return null;
    const Z = this._z;
    const bitmap = new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.HTMLCanvasElementLuminanceSource(canvas)));
    try {
      const result = this._reader.decode(bitmap);
      const format = Z.BarcodeFormat[result.getBarcodeFormat()]?.toLowerCase() ?? "unknown";
      return { text: result.getText(), format, via: "ZXing" };
    } catch (err) {
      // "Nothing found" comes as one of three exception types.
      if (err instanceof Z.NotFoundException || err instanceof Z.ChecksumException || err instanceof Z.FormatException) {
        return null;
      }
      throw err;
    }
  }
}

class EbagScanner extends HTMLElement {
  constructor() {
    super();
    this._hass = null;
    this._overview = null;
    this._entryId = null;
    this._stream = null;
    this._decoder = null;
    this._read = null; // {code, format}: the last barcode the camera or a photo gave
    this._liveEl = null;
    this._readEl = null;
    this._guideEl = null;
    this._tick = 0;
    this._frames = 0;
    this._quietSince = 0;
    this._lastCode = "";
    this._lastTime = 0;
    this._busy = false;
    this._pendingMap = null; // {product_id, name}: the next scan maps to this product
    this._unknown = null; // barcode waiting for a product
    this._status = null; // {text, kind}
    this.attachShadow({ mode: "open" });
  }

  set hass(hass) {
    const first = this._hass === null;
    this._hass = hass;
    if (first) this._load();
  }

  set narrow(_) {}
  set route(_) {}
  set panel(_) {}

  disconnectedCallback() {
    this._stopCamera();
  }

  // ---- data -------------------------------------------------------------

  async _load() {
    try {
      this._overview = await this._hass.callWS({ type: "ebag/overview" });
    } catch (err) {
      this._setStatus(`Could not load the data: ${err.message || err}`, "error");
      return;
    }
    const ids = this._overview.accounts.map((a) => a.entry_id);
    if (!ids.includes(this._entryId)) this._entryId = ids[0] ?? null;
    this._render();
  }

  get _account() {
    return this._overview?.accounts.find((a) => a.entry_id === this._entryId) ?? null;
  }

  async _call(service, data, { response = true } = {}) {
    const result = await this._hass.callWS({
      type: "call_service",
      domain: "ebag",
      service,
      service_data: data,
      return_response: response,
    });
    return result.response ?? {};
  }

  // ---- scanning ---------------------------------------------------------

  async _onCode(raw, format = "") {
    const code = String(raw).trim();
    const now = Date.now();
    if (!code || this._busy) return;
    if (code === this._lastCode && now - this._lastTime < SAME_CODE_PAUSE_MS) return;
    this._setRead(code, format);
    this._lastCode = code;
    this._lastTime = now;
    this._busy = true;
    try {
      await this._handleCode(code);
    } catch (err) {
      this._setStatus(err.message || String(err), "error");
    } finally {
      this._busy = false;
    }
  }

  async _handleCode(code) {
    if (this._pendingMap) {
      await this._map(code, this._pendingMap.product_id);
      this._pendingMap = null;
      return;
    }
    const account = this._account;
    if (!account?.device_id) throw new Error("Choose an eBag account first.");
    const result = await this._call("scan_barcode", { barcode: code, device_id: account.device_id });
    if (result.status === "added") {
      this._unknown = null;
      this._setStatus(`Added ${result.name} (${code})`, "ok");
      setTimeout(() => this._load(), 2000); // the cart refreshes in the background
    } else {
      this._unknown = result.barcode;
      this._setStatus(`${code} is not mapped yet. Choose its product below.`, "");
    }
  }

  async _map(barcode, productId) {
    const result = await this._call("map_barcode", { barcode, product_id: Number(productId) });
    this._unknown = null;
    this._setStatus(`Mapped ${result.barcode} to ${result.name}`, "ok");
    await this._load();
  }

  async _unmap(barcode) {
    await this._call("unmap_barcode", { barcode });
    this._setStatus(`Removed ${barcode}`, "ok");
    await this._load();
  }

  // ---- camera -----------------------------------------------------------

  async _startCamera() {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      this._setStatus(
        "The camera needs a secure connection. Open Home Assistant through its https address, or use Take photo.",
        "error"
      );
      return;
    }
    this._setStatus("Starting the camera…", "");
    try {
      this._decoder ??= await Decoder.create();
    } catch (err) {
      this._setStatus(err.message || String(err), "error");
      return;
    }
    try {
      this._stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: false,
      });
    } catch (err) {
      const denied = err && (err.name === "NotAllowedError" || err.name === "SecurityError");
      this._setStatus(
        denied
          ? "Camera access was denied. Allow it for the Home Assistant app in the phone's settings, or use Take photo."
          : `Could not start the camera: ${err.message || err}`,
        "error"
      );
      return;
    }
    await this._focusContinuously();
    this._status = null;
    this._tick = 0;
    this._frames = 0;
    this._quietSince = Date.now();
    this._render();
    const video = this.shadowRoot.querySelector("video");
    video.srcObject = this._stream;
    await video.play();
    this._loop(video, this._stream);
  }

  async _focusContinuously() {
    const track = this._stream?.getVideoTracks()[0];
    try {
      if (track?.getCapabilities?.().focusMode?.includes("continuous")) {
        await track.applyConstraints({ advanced: [{ focusMode: "continuous" }] });
      }
    } catch (_) {
      // not every camera lets the page choose the focus mode
    }
  }

  _stopCamera() {
    this._stream?.getTracks().forEach((track) => track.stop());
    this._stream = null;
    this._liveEl = null;
    this._guideEl = null;
  }

  async _loop(video, stream) {
    // `stream` identifies this run: stopping or restarting the camera ends the loop.
    while (this._stream === stream) {
      await this._scanFrame(video);
      await new Promise((resolve) => setTimeout(resolve, FRAME_GAP_MS));
    }
  }

  async _scanFrame(video) {
    if (this._busy || !video.videoWidth) return;
    const plan = LIVE_PLANS[this._tick++ % LIVE_PLANS.length];
    const started = performance.now();
    let found = null;
    let failure = null;
    try {
      found = await this._decoder.decode(video, plan);
    } catch (err) {
      failure = err;
    }
    this._frames++;
    const ms = Math.round(performance.now() - started);
    const quiet = Date.now() - this._quietSince;
    let text = `${video.videoWidth}×${video.videoHeight} · ${this._decoder.name} · ${this._frames} tries · ${ms} ms`;
    if (failure) text += ` · error: ${failure.message || failure}`;
    else if (!found && quiet > HINT_AFTER_MS) {
      text += " · Nothing read yet. Hold the barcode inside the frame, 15–25 cm away, flat and in focus, or use Take photo.";
    }
    this._setLive(text);
    if (found) {
      this._quietSince = Date.now();
      this._flash();
      await this._onCode(found.text, found.format);
    }
  }

  // ---- photo ------------------------------------------------------------

  async _scanPhoto(file) {
    this._setStatus("Reading the photo…", "");
    try {
      this._decoder ??= await Decoder.create();
      const url = URL.createObjectURL(file);
      const image = new Image();
      try {
        image.src = url;
        await image.decode(); // applies the photo's orientation
        for (const plan of PHOTO_PLANS) {
          const found = await this._decoder.decode(image, plan);
          if (found) {
            this._lastCode = "";
            this._flash();
            await this._onCode(found.text, found.format);
            return;
          }
          await new Promise((resolve) => setTimeout(resolve)); // keep the page responsive
        }
      } finally {
        URL.revokeObjectURL(url);
      }
      this._setStatus(
        "No barcode found in the photo. Move closer so the barcode fills most of the picture width, keep it sharp and flat, and try again.",
        "error"
      );
    } catch (err) {
      this._setStatus(`Could not read the photo: ${err.message || err}`, "error");
    }
  }

  // ---- live feedback ----------------------------------------------------

  _setLive(text) {
    if (this._liveEl) this._liveEl.textContent = text;
  }

  _setRead(code, format) {
    this._read = { code, format };
    if (this._readEl) this._readEl.textContent = this._readText();
  }

  _readText() {
    if (!this._read) return "Nothing read yet.";
    const format = this._read.format ? ` (${this._read.format.toUpperCase().replace("_", "-")})` : "";
    return `Last read: ${this._read.code}${format}`;
  }

  _flash() {
    navigator.vibrate?.(60);
    const guide = this._guideEl;
    if (!guide) return;
    guide.classList.add("hit");
    setTimeout(() => guide.classList.remove("hit"), 700);
  }

  // ---- rendering --------------------------------------------------------

  _setStatus(text, kind) {
    this._status = { text, kind };
    this._render();
  }

  _el(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (key === "class") el.className = value;
      else if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
      else el[key] = value;
    }
    el.append(...children);
    return el;
  }

  _button(label, onClick, cls = "") {
    return this._el("button", { class: cls, type: "button", textContent: label, onclick: onClick });
  }

  _render() {
    // Keep the running video element when only the lists change.
    const keepVideo = this._stream ? this.shadowRoot.querySelector("video") : null;
    const root = this.shadowRoot;
    root.replaceChildren(this._el("style", { textContent: STYLE }));
    root.append(this._el("h1", { textContent: "eBag scanner" }));

    if (!this._overview) {
      root.append(this._el("div", { class: "status", textContent: this._status?.text ?? "Loading…" }));
      return;
    }
    if (!this._overview.accounts.length) {
      root.append(this._el("div", { class: "status", textContent: "No eBag account is loaded." }));
      return;
    }
    root.append(this._scanCard(keepVideo), this._cartCard(), this._mappingsCard());
    // Moving a video element in the DOM pauses it.
    keepVideo?.play().catch(() => {});
  }

  _scanCard(keepVideo) {
    const card = this._el("div", { class: "card" });
    const accounts = this._overview.accounts;
    if (accounts.length > 1) {
      const select = this._el("select", {
        onchange: (ev) => {
          this._entryId = ev.target.value;
          this._render();
        },
      });
      for (const a of accounts) {
        select.append(
          this._el("option", { value: a.entry_id, textContent: a.title, selected: a.entry_id === this._entryId })
        );
      }
      card.append(this._el("div", { class: "row" }, select));
    }

    if (this._stream) {
      const video = keepVideo ?? this._el("video", { playsInline: true, muted: true, autoplay: true });
      video.setAttribute("playsinline", "");
      this._guideEl = this._el("div", { class: "guide" });
      this._liveEl = this._el("div", { class: "live", textContent: "Starting…" });
      card.append(
        this._el("div", { class: "viewfinder" }, video, this._guideEl),
        this._liveEl,
        this._el("div", { class: "row" }, this._button("Stop camera", () => {
          this._stopCamera();
          this._render();
        }))
      );
    } else {
      card.append(this._el("div", { class: "row" }, this._button("Start camera", () => this._startCamera(), "primary")));
    }

    const photo = this._el("input", { type: "file", accept: "image/*" });
    photo.setAttribute("capture", "environment");
    photo.hidden = true;
    photo.addEventListener("change", () => {
      const file = photo.files?.[0];
      photo.value = "";
      if (file) this._scanPhoto(file);
    });
    this._readEl = this._el("div", { class: "read", textContent: this._readText() });
    card.append(
      this._el("div", { class: "row" }, this._button("Take photo", () => photo.click()), photo),
      this._readEl
    );

    if (this._pendingMap) {
      card.append(
        this._el("div", { class: "status", textContent: `Scan the barcode of ${this._pendingMap.name}` }),
        this._el("div", { class: "row" }, this._button("Cancel", () => {
          this._pendingMap = null;
          this._render();
        }))
      );
    }

    const input = this._el("input", { placeholder: "Type or scan a barcode", inputMode: "numeric" });
    const submit = () => {
      const value = input.value.trim();
      input.value = "";
      this._lastCode = ""; // a typed code is always intended
      this._onCode(value);
    };
    input.addEventListener("keydown", (ev) => ev.key === "Enter" && submit());
    card.append(this._el("div", { class: "row" }, input, this._button("Use", submit)));

    if (this._status) {
      card.append(this._el("div", { class: `status ${this._status.kind || ""}`, textContent: this._status.text }));
    }
    if (this._unknown) card.append(this._unknownChooser());
    return card;
  }

  _unknownChooser() {
    const box = this._el("div", {}, this._el("h2", { textContent: `Map ${this._unknown} to:` }));
    for (const item of this._account?.items ?? []) {
      box.append(this._el("div", { class: "row" }, this._button(item.name, () => this._guard(() => this._map(this._unknown, item.product_id)))));
    }
    const id = this._el("input", { placeholder: "or a product ID, e.g. 414458", inputMode: "numeric" });
    box.append(
      this._el("div", { class: "row" }, id, this._button("Map", () => id.value && this._guard(() => this._map(this._unknown, id.value)), "primary"))
    );
    return box;
  }

  _cartCard() {
    const account = this._account;
    const card = this._el("div", { class: "card" }, this._el("h2", { textContent: `Cart (${account.items.length})` }));
    if (account.total_eur) card.append(this._el("div", { class: "hint", textContent: `Total ${account.total_eur} EUR` }));
    if (!account.items.length) card.append(this._el("div", { class: "hint", textContent: "The cart is empty." }));
    for (const item of account.items) {
      const meta = [`${item.quantity} × ${item.unit_price_eur ?? "?"} EUR`, item.unit_weight_text].filter(Boolean).join(" · ");
      const info = this._el("div", { class: "info" },
        this._el("div", { class: "name", textContent: `${item.product_id} · ${item.name}` }),
        this._el("div", { class: "meta", textContent: meta }),
        this._el("div", { class: "meta", textContent: item.barcode ? `Barcode ${item.barcodes.join(", ")}` : "No barcode" })
      );
      if (!item.available) info.append(this._el("div", { class: "unavailable", textContent: "Not available" }));
      const image = item.image_url
        ? this._el("img", { src: item.image_url, alt: "", loading: "lazy", referrerPolicy: "no-referrer" })
        : this._el("div", { class: "noimg" });
      card.append(this._el("div", { class: "item" }, image, info, this._button(item.barcode ? "Add code" : "Scan code", () => {
        this._pendingMap = { product_id: item.product_id, name: item.name };
        this._unknown = null;
        this._status = null;
        this._render();
        if (!this._stream) this._startCamera();
      })));
    }
    return card;
  }

  _mappingsCard() {
    const card = this._el("div", { class: "card" }, this._el("h2", { textContent: "Mapped barcodes" }));
    const mappings = this._overview.mappings;
    if (!mappings.length) card.append(this._el("div", { class: "hint", textContent: "Nothing mapped yet." }));
    for (const m of mappings) {
      card.append(this._el("div", { class: "item" },
        this._el("div", { class: "info" },
          this._el("div", { class: "name", textContent: m.name }),
          this._el("div", { class: "meta", textContent: `${m.barcode} → product ${m.product_id}` })
        ),
        this._button("Remove", () => this._guard(() => this._unmap(m.barcode)), "danger")
      ));
    }
    return card;
  }

  async _guard(action) {
    try {
      await action();
    } catch (err) {
      this._setStatus(err.message || String(err), "error");
    }
  }
}

customElements.define("ebag-scanner", EbagScanner);
