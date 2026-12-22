/*
 * eBag cart panel: look at and change the cart of an eBag account, and scan barcodes
 * (with the app's scanner or the phone camera) to add products or map them. Works in the
 * Home Assistant app and in a browser; the page camera needs a secure (https) address.
 */

const ZXING_URL = "/ebag_static/zxing.min.js";
const FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "itf", "qr_code"];
// A camera reads a barcode 30 or more times a second. After a code is accepted, nothing
// is read for READ_PAUSE_MS, and the same code is ignored for SAME_CODE_PAUSE_MS.
const READ_PAUSE_MS = 1500;
const SAME_CODE_PAUSE_MS = 3000;
const FRAME_GAP_MS = 60;
const HINT_AFTER_MS = 8000;
const DARK_LEVEL = 55; // average brightness (0-255) below which the picture is "dark"
const QUANTITY_DELAY_MS = 700; // wait for more taps on + and − before sending
const SWIPE_MIN_PX = 90;
const SWIPE_START_PX = 8; // how far a finger moves before it is a swipe or a scroll
const IMAGE_LINK_SECONDS = 3600; // how long a signed picture link works
const IMAGE_RETRY_MS = 30000; // wait this long before asking for a picture that failed again
const RECHECK_MS = 15000; // how often to look again while an account is not available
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
    border: 3px solid rgba(255,255,255,.95); border-radius: 10px; pointer-events: none;
    box-shadow: 0 0 0 2px rgba(0,0,0,.45), inset 0 0 0 2px rgba(0,0,0,.25); }
  .guide.hit { border-color: #4caf50; }
  .coach { position: absolute; left: 0; right: 0; bottom: 0; padding: 8px 10px; line-height: 1.3;
    font-size: 14px; color: #fff; background: rgba(0,0,0,.7); text-align: center; }
  .coach.dark { background: rgba(190,90,0,.9); }
  .coach.ok { background: rgba(46,125,50,.92); }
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
  .thumb { width: 56px; height: 56px; border-radius: 6px; overflow: hidden; flex: none;
    background: var(--secondary-background-color, #eee); }
  .thumb img { width: 100%; height: 100%; object-fit: contain; display: block; }
  .swipe { position: relative; overflow: hidden; border-top: 1px solid var(--divider-color, #ddd); }
  .swipe .item { border-top: 0; padding: 8px 0; }
  .swipe-bg { position: absolute; inset: 0; display: flex; align-items: center; justify-content: flex-end;
    padding-right: 24px; background: var(--error-color, #b00020); color: #fff; font-weight: 600; }
  .swipe-fg { position: relative; background: var(--card-background-color, #fff); touch-action: pan-y; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none;
    transition: transform .2s; }
  .swipe-fg.dragging { transition: none; }
  .summary { font-size: 18px; font-weight: 600; margin: 2px 0; }
  .status button { margin-left: 8px; }
  .stepper button { min-width: 44px; font-size: 18px; }
  .check { display: block; margin: 8px 0; font-size: 14px; }
  input[type=checkbox] { flex: none; min-width: 0; }
  input[type=range] { flex: 1; min-width: 80px; padding: 0; }
  .item .info { flex: 1; min-width: 0; }
  .item .name { font-weight: 500; overflow-wrap: anywhere; }
  .item .meta { font-size: 13px; color: var(--secondary-text-color); overflow-wrap: anywhere; }
  .unavailable { color: var(--error-color, #b00020); font-weight: 500; }
  .hint { font-size: 13px; color: var(--secondary-text-color); }
  .sheet { border: 2px solid var(--primary-color); }
  .tabs { display: flex; gap: 8px; margin: 0 0 12px; }
  .tabs button { flex: 1; font-weight: 500; }
  .tabs button.active { background: var(--primary-color); color: var(--text-primary-color, #fff); border: 0; }
  .nopic { width: 100%; height: 100%; display: flex; align-items: center; justify-content: center;
    color: var(--error-color, #b00020); font-weight: 700; }
  .avatar { width: 40px; height: 40px; border-radius: 50%; object-fit: cover; flex: none; }
  .trend { font-size: 13px; font-weight: 500; }
  .trend.higher { color: var(--error-color, #b00020); }
  .trend.lower { color: var(--success-color, #2e7d32); }
  .trend.same { color: var(--secondary-text-color); font-weight: 400; }
  .item .code { font-family: monospace; }
  input.qty { flex: 0 1 80px; min-width: 60px; text-align: center; }
  button:disabled, input:disabled, select:disabled { opacity: .5; }
`;

function roundQuantity(value) {
  return Math.round(value * 1000) / 1000;
}

function formatQuantity(value) {
  return String(roundQuantity(value));
}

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

  /* Average brightness (0-255) of a picture, from a tiny copy of it. */
  brightness(source) {
    const probe = (this._probe ??= document.createElement("canvas"));
    probe.width = 24;
    probe.height = 24;
    const ctx = probe.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(source, 0, 0, 24, 24);
    const data = ctx.getImageData(0, 0, 24, 24).data;
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    return sum / (data.length / 4);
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
    this._coachEl = null;
    this._tick = 0;
    this._frames = 0;
    this._quietSince = 0;
    this._lastCode = "";
    this._lastTime = 0;
    this._busy = false;
    this._torchSupported = false;
    this._torchOn = false;
    this._zoom = null; // {min, max, step, value} when the camera can zoom
    this._dark = false;
    this._lastSource = "camera"; // "native" (the app's scanner) or "camera" (this page)
    this._keepScanning = true;
    this._nativeOpen = false;
    this._busWrapper = null;
    this._busOriginal = null;
    this._recheckTimer = null;
    this._focusManual = false;
    this._pausedUntil = 0; // no code is accepted before this time (ms since the epoch)
    this._audio = null;
    this._images = new Map(); // image id -> Promise | {url, at} | {error, at}
    this._imageError = null; // why the last picture failed, shown under the cart
    this._footerEl = null;
    this._pictures = { shown: new Set(), failed: new Set() }; // image ids
    this._pendingQty = new Map(); // product id -> {quantity, item, timer}
    this._pendingMap = null; // {product_id, name}: the next scan maps to this product
    this._unknown = null; // barcode waiting for a product
    this._add = null; // {product, quantity, inCart, barcode, note}: the "how many?" sheet
    this._working = false; // a change or refresh is running
    this._syncedAt = null;
    this._codeDraft = "";
    this._productDraft = "";
    this._status = null; // {text, kind, action?: {label, run}}
    this._view = "cart"; // "cart" or "barcodes"
    this._mapDraft = { barcode: "", product: "" }; // the "map a barcode" form
    this._unknownDrafts = new Map(); // barcode -> product ID typed for it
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
    clearTimeout(this._recheckTimer);
    this._stopCamera();
    this._closeNative();
    for (const id of [...this._pendingQty.keys()]) this._flushQuantity(id, true);
    this._images.clear();
  }

  // ---- data -------------------------------------------------------------

  _ws(type, data = {}) {
    return this._hass.callWS({ type, ...data });
  }

  async _load() {
    try {
      this._overview = await this._ws("ebag/overview");
    } catch (err) {
      this._setStatus(`Could not load the data: ${err.message || err}`, "error");
      return;
    }
    const ids = this._overview.accounts.map((a) => a.entry_id);
    if (!ids.includes(this._entryId)) this._entryId = ids[0] ?? null;
    this._syncedAt = new Date();
    // While an account is waiting to retry, look again until it is back.
    clearTimeout(this._recheckTimer);
    if (this._overview.unavailable?.length) {
      this._recheckTimer = setTimeout(() => this._load(), RECHECK_MS);
    }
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

  /* Runs a change with the controls disabled; an error becomes the status message. */
  async _act(action) {
    this._working = true;
    this._render();
    try {
      await action();
    } catch (err) {
      this._status = { text: err.message || String(err), kind: "error" };
    } finally {
      this._working = false;
      this._render();
    }
  }

  /* Fetches the account from eBag right now (not the coordinator's cached copy). */
  async _fetchAccount() {
    const account = this._account;
    const fresh = await this._ws("ebag/refresh", { entry_id: account.entry_id });
    const index = this._overview.accounts.findIndex((a) => a.entry_id === fresh.entry_id);
    if (index >= 0) this._overview.accounts[index] = fresh;
    this._syncedAt = new Date();
  }

  _sync() {
    return this._act(async () => {
      await this._fetchAccount();
      this._status = { text: "Cart refreshed from eBag.", kind: "ok" };
    });
  }

  /* Calls a cart action on the chosen account, then re-reads the cart from eBag. */
  _cartAction(service, data, okText, action = null) {
    return this._act(async () => {
      await this._call(service, { device_id: this._account.device_id, ...data }, { response: false });
      await this._fetchAccount();
      this._status = { text: okText, kind: "ok", action };
    });
  }

  // ---- quantities -------------------------------------------------------

  /* The quantity to show: what the user just chose, or what the cart has. */
  _shownQuantity(item) {
    return this._pendingQty.get(item.product_id)?.quantity ?? item.quantity;
  }

  _bumpQuantity(item, delta) {
    this._queueQuantity(item, Math.max(0, roundQuantity(this._shownQuantity(item) + delta)));
  }

  _setQuantity(item, raw) {
    const quantity = Number(String(raw).replace(",", "."));
    if (!Number.isFinite(quantity) || quantity < 0) {
      this._setStatus("Enter a quantity of 0 or more.", "error");
      return;
    }
    this._queueQuantity(item, roundQuantity(quantity));
  }

  /* Shows the new quantity at once and sends it once the taps stop, so tapping + three
   * times is one request, not three. */
  _queueQuantity(item, quantity) {
    const id = item.product_id;
    clearTimeout(this._pendingQty.get(id)?.timer);
    if (quantity === item.quantity) {
      this._pendingQty.delete(id);
    } else {
      const timer = setTimeout(() => this._flushQuantity(id), QUANTITY_DELAY_MS);
      this._pendingQty.set(id, { quantity, item, timer });
    }
    this._render();
  }

  _flushQuantity(id, now = false) {
    const pending = this._pendingQty.get(id);
    if (!pending) return undefined;
    clearTimeout(pending.timer);
    if (this._working && !now) {
      pending.timer = setTimeout(() => this._flushQuantity(id), 300);
      return undefined;
    }
    this._pendingQty.delete(id);
    const { item, quantity } = pending;
    if (quantity === 0) return this._remove(item);
    return this._cartAction(
      "set_cart_quantity",
      { product_id: id, quantity },
      `${item.name}: quantity set to ${formatQuantity(quantity)}.`
    );
  }

  /* Removes the whole line, with an Undo that puts the same quantity back. */
  _remove(item) {
    clearTimeout(this._pendingQty.get(item.product_id)?.timer);
    this._pendingQty.delete(item.product_id);
    return this._cartAction(
      "remove_from_cart",
      { product_id: item.product_id },
      `Removed ${item.name} (${formatQuantity(item.quantity)}).`,
      {
        label: "Undo",
        run: () =>
          this._cartAction(
            "add_to_cart",
            { product_id: item.product_id, quantity: item.quantity },
            `Put back ${item.name}.`
          ),
      }
    );
  }

  _clear() {
    if (!window.confirm("Remove every product from this cart?")) return undefined;
    return this._cartAction("clear_cart", {}, "The cart is empty.");
  }

  // ---- pictures ---------------------------------------------------------

  /* Pictures come through Home Assistant, from a link it signs for this page, so the request
   * needs no token handling here. The link is the image's address itself (no blob: address,
   * which a content security policy in front of Home Assistant can block). */
  async _signImage(imageId) {
    try {
      const signed = await this._ws("auth/sign_path", {
        path: `/api/ebag/image/${imageId}`,
        expires: IMAGE_LINK_SECONDS,
      });
      return { url: signed.path, at: Date.now() };
    } catch (err) {
      return { error: String(err?.message || err), at: Date.now() };
    }
  }

  /* Asks the address that did not display why, to put the reason in the cart. */
  async _probeImage(imageId, url) {
    let reason = "the browser could not show it";
    try {
      const response = await fetch(url);
      reason = response.ok
        ? `the browser could not show it (${response.headers.get("content-type") || "no type"})`
        : `HTTP ${response.status}`;
    } catch (err) {
      reason = String(err?.message || err);
    }
    this._images.set(imageId, { error: reason, at: Date.now() });
    if (!this._imageError) {
      this._imageError = reason;
      this._render();
    }
  }

  /* The picture with this image id (not a product id: the site answers a product id with a
   * grey placeholder). Without an image id the box stays empty. */
  _thumb(imageId) {
    const box = this._el("div", { class: "thumb" });
    if (!imageId) return box;
    const show = (entry) => {
      if (entry.url) {
        const img = this._el("img", { src: entry.url, alt: "" });
        img.addEventListener("error", () => {
          this._pictures.shown.delete(imageId);
          this._pictures.failed.add(imageId);
          this._updateFooter();
          this._probeImage(imageId, entry.url);
        });
        img.addEventListener("load", () => {
          this._pictures.failed.delete(imageId);
          this._pictures.shown.add(imageId);
          this._updateFooter();
          this._imageError = null;
        });
        box.replaceChildren(img);
      } else if (entry.error) {
        box.replaceChildren(this._el("div", { class: "nopic", textContent: "!", title: entry.error }));
        if (!this._imageError) this._imageError = entry.error;
      }
    };
    let cached = this._images.get(imageId);
    // A link expires, and a failure is tried again after a while, not on every redraw.
    const age = cached && !(cached instanceof Promise) ? Date.now() - cached.at : 0;
    if (cached?.url && age > IMAGE_LINK_SECONDS * 800) cached = undefined;
    if (cached?.error && age > IMAGE_RETRY_MS) cached = undefined;
    if (cached === undefined) {
      cached = this._signImage(imageId).then((entry) => {
        this._images.set(imageId, entry);
        return entry;
      });
      this._images.set(imageId, cached);
    }
    if (cached instanceof Promise) cached.then(show);
    else show(cached);
    return box;
  }

  // ---- adding -----------------------------------------------------------

  /* Looks a product up and opens the "how many?" sheet for it. */
  async _openAdd(productId, { barcode = null, note = null } = {}) {
    const account = this._account;
    if (!account?.device_id) throw new Error("Choose an eBag account first.");
    const product = await this._ws("ebag/product", {
      entry_id: account.entry_id,
      product_id: Number(productId),
    });
    const line = account.items.find((item) => item.product_id === product.product_id);
    this._add = { product, barcode, note, quantity: "1", inCart: line?.quantity ?? 0 };
    this._unknown = null;
    this._status = null;
    this._render();
    this.shadowRoot.querySelector(".sheet")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  _closeAdd() {
    this._add = null;
    this._lastTime = Date.now(); // do not re-read the barcode that is still in front of the camera
    this._render();
    this._resumeScanning();
  }

  _confirmAdd() {
    const { product, quantity } = this._add;
    const amount = Number(String(quantity).replace(",", "."));
    if (!Number.isFinite(amount) || amount <= 0) {
      this._setStatus("Enter a quantity above 0.", "error");
      return undefined;
    }
    this._add = null;
    this._lastTime = Date.now();
    return this._cartAction(
      "add_to_cart",
      { product_id: product.product_id, quantity: amount },
      `Added ${formatQuantity(amount)} × ${product.name}.`
    ).then(() => this._resumeScanning());
  }

  // ---- scanning ---------------------------------------------------------

  async _onCode(raw, format = "") {
    const code = String(raw).trim();
    const now = Date.now();
    if (!code || this._busy || this._add || this._working) return;
    if (now < this._pausedUntil) return;
    if (code === this._lastCode && now - this._lastTime < SAME_CODE_PAUSE_MS) return;
    // Accepted. Everything is claimed here, before the first await, so the next
    // frames of the same barcode find the door shut.
    this._pausedUntil = now + READ_PAUSE_MS;
    this._beep(true);
    navigator.vibrate?.(60);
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
    const found = await this._ws("ebag/lookup_barcode", { barcode: code });
    if (this._view === "barcodes") {
      this._captureCode(found);
      return;
    }
    if (found.problem) {
      // Checked on the server before anything is sent to eBag: a wrong check digit means
      // the camera misread the bars.
      this._beep(false);
      this._setStatus(
        found.problem === "check_digit"
          ? `${found.barcode} was misread (its check digit is wrong). Scan it again.`
          : `${found.barcode} cannot be used as a barcode.`,
        "error"
      );
      this._resumeScanning();
      return;
    }
    if (!found.mapping) {
      this._noteUnknown(found.barcode);
      this._unknown = found.barcode;
      this._setStatus(`${code} is not mapped yet. Choose its product below.`, "");
      return;
    }
    await this._openAdd(found.mapping.product_id, { barcode: found.barcode });
  }

  /* On the barcodes page a scan does not touch the cart: it fills in the form. */
  _captureCode(found) {
    if (found.problem) {
      this._beep(false);
      this._setStatus(
        found.problem === "check_digit"
          ? `${found.barcode} was misread (its check digit is wrong). Scan it again.`
          : `${found.barcode} cannot be used as a barcode.`,
        "error"
      );
      return;
    }
    if (found.mapping) {
      this._setStatus(`${found.barcode} is already mapped to ${found.mapping.name}.`, "");
      return;
    }
    this._noteUnknown(found.barcode);
    this._mapDraft.barcode = found.barcode;
    this._setStatus(`Scanned ${found.barcode}. Choose its product to map it.`, "ok");
  }

  /* Keeps the list of codes waiting to be mapped up to date without asking again. */
  _noteUnknown(barcode) {
    const list = (this._overview.unknown ??= []);
    const known = list.find((item) => item.barcode === barcode);
    if (known) known.count += 1;
    else list.unshift({ barcode, seen: new Date().toISOString(), count: 1 });
  }

  async _forgetUnknown(barcode) {
    await this._ws("ebag/forget_unknown", { barcode });
    this._unknownDrafts.delete(barcode);
    await this._load();
  }

  async _showView(view) {
    if (this._view === view) return;
    this._view = view;
    this._unknown = null;
    this._status = null;
    if (view === "barcodes") {
      this._render();
      await this._load(); // codes scanned elsewhere (automations, other devices)
    } else {
      this._render();
    }
  }

  async _map(barcode, productId) {
    const result = await this._call("map_barcode", { barcode, product_id: Number(productId) });
    this._unknown = null;
    if (this._mapDraft.barcode === result.barcode) this._mapDraft = { barcode: "", product: "" };
    this._unknownDrafts.delete(result.barcode);
    this._status = { text: `Mapped ${result.barcode} to ${result.name}`, kind: "ok" };
    await this._load();
    return result;
  }

  async _mapAndAdd(barcode, productId) {
    const result = await this._map(barcode, productId);
    await this._openAdd(productId, { barcode: result.barcode, note: `Mapped ${result.barcode} to this product.` });
  }

  async _unmap(barcode) {
    await this._call("unmap_barcode", { barcode });
    this._status = { text: `Removed ${barcode}`, kind: "ok" };
    await this._load();
  }

  // ---- the app's own scanner (Home Assistant app) -------------------------

  /* The Home Assistant app can open its own full-screen scanner, which handles the
   * camera permission, focus, light and on-screen guidance itself. */
  get _native() {
    const external = this._hass?.auth?.external;
    return external?.config?.hasBarCodeScanner ? external : null;
  }

  _openNative() {
    const external = this._native;
    if (!external) return;
    this._stopCamera();
    this._hookBus();
    this._nativeOpen = true;
    this._lastSource = "native";
    external.fireMessage({
      type: "bar_code/scan",
      payload: {
        title: "Scan a product",
        description: "Hold the phone 15–25 cm from the barcode on the package. It is read automatically.",
        alternative_option_label: "Type the code instead",
      },
    });
    this._render();
  }

  _closeNative() {
    if (!this._nativeOpen) return;
    this._nativeOpen = false;
    this._native?.fireMessage({ type: "bar_code/close" });
    this._unhookBus();
  }

  /* The app answers through window.externalBus, which the frontend owns. Look at the scanner's
   * answers on the way past and hand every message on unchanged. */
  _hookBus() {
    if (this._busWrapper) return;
    const original = window.externalBus;
    const wrapper = (msg) => {
      if (this._nativeOpen && msg?.type === "command") {
        if (msg.command === "bar_code/scan_result") this._onNativeResult(msg.payload);
        else if (msg.command === "bar_code/aborted") this._onNativeAborted(msg.payload);
      }
      return original?.(msg);
    };
    window.externalBus = wrapper;
    this._busWrapper = wrapper;
    this._busOriginal = original;
  }

  _unhookBus() {
    if (this._busWrapper && window.externalBus === this._busWrapper) {
      window.externalBus = this._busOriginal;
    }
    this._busWrapper = null;
    this._busOriginal = null;
  }

  _onNativeResult(payload) {
    this._closeNative();
    this._lastCode = ""; // the user scanned on purpose
    this._onCode(payload?.rawValue ?? "", payload?.format ?? "");
  }

  _onNativeAborted(payload) {
    this._nativeOpen = false;
    this._unhookBus();
    if (payload?.reason === "alternative_options") this._focusManual = true;
    this._render();
  }

  /* After an item is dealt with, open the app's scanner again for the next one. */
  _resumeScanning() {
    if (
      this._keepScanning &&
      this._lastSource === "native" &&
      this._native &&
      !this._nativeOpen &&
      this._view === "cart" &&
      !this._add &&
      !this._unknown &&
      !this._working
    ) {
      setTimeout(() => this._openNative(), 300);
    }
  }

  // ---- camera in the page -----------------------------------------------

  async _startCamera() {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      this._setStatus(
        "The camera needs a secure connection. Open Home Assistant through its https address, or use Take photo.",
        "error"
      );
      return;
    }
    this._closeNative();
    this._lastSource = "camera";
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
    await this._configureTrack();
    this._status = null;
    this._tick = 0;
    this._frames = 0;
    this._dark = false;
    this._quietSince = Date.now();
    this._render();
    const video = this.shadowRoot.querySelector("video");
    video.srcObject = this._stream;
    await video.play();
    this._loop(video, this._stream);
  }

  /* Continuous focus, and find out whether this camera has a light and zoom. Browsers
   * on iPhone offer neither to web pages, so both are optional. */
  async _configureTrack() {
    const track = this._stream?.getVideoTracks()[0];
    const capabilities = track?.getCapabilities?.() ?? {};
    this._torchOn = false;
    this._torchSupported = Boolean(capabilities.torch);
    this._zoom = capabilities.zoom
      ? {
          min: capabilities.zoom.min,
          max: capabilities.zoom.max,
          step: capabilities.zoom.step || 0.1,
          value: track.getSettings?.().zoom ?? capabilities.zoom.min,
        }
      : null;
    try {
      if (capabilities.focusMode?.includes("continuous")) {
        await track.applyConstraints({ advanced: [{ focusMode: "continuous" }] });
      }
    } catch (_) {
      // not every camera lets the page choose the focus mode
    }
  }

  async _toggleTorch() {
    if (!this._torchSupported) {
      this._setStatus(
        "This browser cannot switch the phone's light on from a web page. In the Home Assistant app use “Scan with the app”, or use “Take photo” (the camera has a flash), or add light to the room.",
        ""
      );
      return;
    }
    const track = this._stream?.getVideoTracks()[0];
    try {
      await track.applyConstraints({ advanced: [{ torch: !this._torchOn }] });
      this._torchOn = !this._torchOn;
    } catch (err) {
      this._setStatus(`Could not switch the light: ${err.message || err}`, "error");
      return;
    }
    this._render();
  }

  async _applyZoom(value) {
    const track = this._stream?.getVideoTracks()[0];
    try {
      await track.applyConstraints({ advanced: [{ zoom: Number(value) }] });
      this._zoom.value = Number(value);
    } catch (_) {
      // keep the previous zoom
    }
  }

  _stopCamera() {
    this._stream?.getTracks().forEach((track) => track.stop());
    this._stream = null;
    this._torchOn = false;
    this._liveEl = null;
    this._guideEl = null;
    this._coachEl = null;
  }

  async _loop(video, stream) {
    // `stream` identifies this run: stopping or restarting the camera ends the loop.
    while (this._stream === stream) {
      await this._scanFrame(video);
      await new Promise((resolve) => setTimeout(resolve, FRAME_GAP_MS));
    }
  }

  async _scanFrame(video) {
    if (this._busy || this._add || this._working || !video.videoWidth) return;
    if (Date.now() < this._pausedUntil) return; // just read a code: wait before the next
    const plan = LIVE_PLANS[this._tick++ % LIVE_PLANS.length];
    const started = performance.now();
    let found = null;
    let failure = null;
    try {
      found = await this._decoder.decode(video, plan);
      if (this._frames % 6 === 0) this._dark = this._decoder.brightness(video) < DARK_LEVEL;
    } catch (err) {
      failure = err;
    }
    this._frames++;
    const ms = Math.round(performance.now() - started);
    const quiet = Date.now() - this._quietSince;
    let text = `${video.videoWidth}×${video.videoHeight} · ${this._decoder.name} · ${this._frames} tries · ${ms} ms`;
    if (failure) text += ` · error: ${failure.message || failure}`;
    this._setLive(text);
    this._setCoach(found, quiet);
    if (found) {
      this._quietSince = Date.now();
      this._flash();
      await this._onCode(found.text, found.format);
    }
  }

  // ---- photo ------------------------------------------------------------

  async _scanPhoto(file) {
    this._lastSource = "camera";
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

  /* The one line that tells the user what to do now. */
  _setCoach(found, quiet) {
    const el = this._coachEl;
    if (!el) return;
    let text = "Point the camera at the barcode. Hold the phone 15–25 cm away and keep it steady.";
    let tone = "";
    if (found) {
      text = `✓ Read ${found.text}`;
      tone = "ok";
    } else if (this._dark) {
      text = this._torchSupported
        ? "It is dark. Tap “Light on” below."
        : "It is dark. This browser cannot switch the light on: add light, or use “Take photo”.";
      tone = "dark";
    } else if (quiet > HINT_AFTER_MS) {
      text = "Nothing read yet. Move closer so the barcode fills the frame; keep it flat and sharp.";
    }
    el.textContent = text;
    el.className = `coach ${tone}`;
  }

  /* The audio context may only start after a tap; every button tap calls this. */
  _unlockAudio() {
    try {
      this._audio ??= new (window.AudioContext || window.webkitAudioContext)();
      this._audio.resume?.();
    } catch (_) {
      this._audio = null; // no sound, the green frame and the vibration remain
    }
  }

  /* A short high beep for a code that was taken, a low one for a misread. */
  _beep(accepted) {
    const context = this._audio;
    if (!context || context.state === "closed") return;
    try {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.frequency.value = accepted ? 1200 : 260;
      gain.gain.value = 0.15;
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start();
      oscillator.stop(context.currentTime + (accepted ? 0.12 : 0.3));
    } catch (_) {
      // a beep is a courtesy
    }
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

  _setStatus(text, kind, action = null) {
    this._status = { text, kind, action };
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

  /* A button; disabled while a change runs, unless `always` (cancel, stepper, stop camera). */
  _button(label, onClick, cls = "", always = false) {
    return this._el("button", {
      class: cls,
      type: "button",
      textContent: label,
      disabled: this._working && !always,
      onclick: () => {
        this._unlockAudio(); // a tap is what lets iOS play the beep later
        const result = onClick();
        if (result && typeof result.catch === "function") {
          result.catch((err) => this._setStatus(err.message || String(err), "error"));
        }
      },
    });
  }

  _render() {
    // Keep the running video element when only the lists change.
    const keepVideo = this._stream ? this.shadowRoot.querySelector("video") : null;
    const root = this.shadowRoot;
    root.replaceChildren(this._el("style", { textContent: STYLE }));
    root.append(this._el("h1", { textContent: "eBag cart" }));

    if (!this._overview) {
      root.append(this._el("div", { class: "status", textContent: this._status?.text ?? "Loading…" }));
      return;
    }
    const unavailable = this._unavailableCards();
    if (!this._overview.accounts.length) {
      if (unavailable.length) root.append(...unavailable);
      else root.append(this._el("div", { class: "status", textContent: "No eBag account is set up. Add one under Settings → Devices & services." }));
      return;
    }
    root.append(this._headerCard(), ...unavailable, this._staleBanner(), this._tabs());
    if (this._status) root.append(this._statusBar());
    if (this._imageError) {
      root.append(this._el("div", { class: "hint", textContent: `Some pictures could not be loaded (${this._imageError}).` }));
    }
    if (this._view === "barcodes") {
      root.append(
        this._scanCard(keepVideo),
        this._mapCard(),
        this._unknownCard(),
        this._unmappedItemsCard(),
        this._mappingsCard()
      );
    } else {
      if (this._add) root.append(this._addSheet());
      root.append(this._scanCard(keepVideo), this._productCard(), this._cartCard());
    }
    root.append(this._footer());
    // Moving a video element in the DOM pauses it.
    keepVideo?.play().catch(() => {});
  }

  /* A card for each account that is not loaded: why, and a button to try again now. */
  _unavailableCards() {
    const states = {
      setup_retry: "waiting to try again",
      setup_error: "setup failed",
      not_loaded: "not loaded",
      migration_error: "needs a migration",
      failed_unload: "could not be unloaded",
    };
    return (this._overview.unavailable ?? []).map((entry) =>
      this._el("div", { class: "card" },
        this._el("div", { class: "name", textContent: `${entry.title} is not available: ${states[entry.state] ?? entry.state}` }),
        this._el("div", { class: "meta", textContent: entry.reason || "No reason was given." }),
        this._el("div", { class: "hint", textContent: "Home Assistant tries again by itself, and this page checks every 15 seconds." }),
        this._el("div", { class: "row" }, this._button("Try again now", () => this._retry(entry.entry_id), "primary"))
      )
    );
  }

  _retry(entryId) {
    return this._act(async () => {
      await this._ws("ebag/retry", { entry_id: entryId });
      await this._load();
    });
  }

  /* The version of the script this page runs: the `?v=` of its address, which is a
   * fingerprint of the panel's files (null when the browser does not say). */
  _scriptVersion() {
    try {
      const entry = performance
        .getEntriesByType("resource")
        .find((item) => /\/ebag-scanner\.js(\?|$)/.test(item.name));
      return entry ? new URL(entry.name, location.href).searchParams.get("v") : null;
    } catch (_) {
      return null;
    }
  }

  /* A page that kept an old script (a cached app, a tab left open) says so and offers a reload. */
  _staleBanner() {
    const mine = this._scriptVersion();
    const current = this._overview?.assets_version;
    if (!mine || !current || mine === current) return this._el("div");
    return this._el("div", { class: "status error" },
      "This page runs an older version of the eBag panel. ",
      this._el("button", { type: "button", textContent: "Reload", onclick: () => location.reload() })
    );
  }

  _footer() {
    this._footerEl = this._el("div", { class: "hint" });
    this._updateFooter();
    return this._footerEl;
  }

  /* Pictures load after the page is drawn, so the counts are updated in place. */
  _updateFooter() {
    if (!this._footerEl) return;
    const { shown, failed } = this._pictures;
    const history = this._overview?.history;
    const parts = [
      `Panel ${this._scriptVersion() ?? "version unknown"}`,
      `pictures: ${shown.size} shown, ${failed.size} failed`,
    ];
    if (history) {
      parts.push(
        history.importing
          ? `price history: reading orders… (${history.orders} read)`
          : `price history: ${history.orders} orders, ${history.products} products`
      );
    }
    this._footerEl.textContent = parts.join(" · ");
  }

  _tabs() {
    const waiting = this._overview.unknown?.length ?? 0;
    const tab = (view, label) => {
      const button = this._button(label, () => this._showView(view), this._view === view ? "active" : "", true);
      return button;
    };
    return this._el("div", { class: "tabs" },
      tab("cart", `Cart (${this._account.items.length})`),
      tab("barcodes", `Barcodes (${this._overview.mappings.length}${waiting ? ` · ${waiting} new` : ""})`)
    );
  }

  _statusBar() {
    const { text, kind, action } = this._status;
    const bar = this._el("div", { class: `status ${kind || ""}`, textContent: text });
    if (action) {
      bar.append(
        this._el("button", {
          type: "button",
          textContent: action.label,
          onclick: () => {
            this._status = null;
            action.run();
          },
        })
      );
    }
    return bar;
  }

  /* Lines, number of items and the total of the cart. */
  _summary(account) {
    const items = account.items.reduce((sum, item) => sum + this._shownQuantity(item), 0);
    let total = account.total_eur;
    if (total === null || total === undefined) {
      total = account.items.reduce((sum, item) => sum + Number(item.line_total_eur || 0), 0).toFixed(2);
    }
    return { lines: account.items.length, items: roundQuantity(items), total };
  }

  _headerCard() {
    const card = this._el("div", { class: "card" });
    const accounts = this._overview.accounts;
    const select = this._el("select", {
      disabled: this._working,
      onchange: (ev) => {
        this._entryId = ev.target.value;
        this._add = null;
        this._status = null;
        this._pendingQty.clear();
        this._sync();
      },
    });
    for (const a of accounts) {
      select.append(
        this._el("option", { value: a.entry_id, textContent: a.title, selected: a.entry_id === this._entryId })
      );
    }
    const { lines, items, total } = this._summary(this._account);
    const avatar = this._avatarUrl();
    const synced = this._syncedAt ? `Updated ${this._syncedAt.toLocaleTimeString()}` : "";
    card.append(
      this._el(
        "div",
        { class: "row" },
        ...(avatar ? [this._el("img", { class: "avatar", src: avatar, alt: "" })] : []),
        this._el("label", { textContent: "eBag account" }),
        select
      ),
      this._el("div", { class: "summary", textContent: `${formatQuantity(items)} items · ${lines} lines` }),
      this._el("div", { class: "summary", textContent: `Total ${total} EUR` }),
      this._el("div", { class: "hint", textContent: "Delivery is not included in the total." }),
      this._el(
        "div",
        { class: "row" },
        this._button(this._working ? "Working…" : "Refresh from eBag", () => this._sync(), "primary"),
        this._el("span", { class: "hint", textContent: synced })
      )
    );
    return card;
  }

  /* The account's profile picture: Home Assistant keeps it in an image entity and hands
   * out a short-lived link to it, which the page reads from the entity. */
  _avatarUrl() {
    const id = this._account?.avatar_entity_id;
    return (id && this._hass?.states?.[id]?.attributes?.entity_picture) || null;
  }

  /* Says whether the current price is higher or lower than when the product was last
   * bought. The current price is always eBag's; the earlier one is from the order history. */
  _trendLine(trend) {
    if (!trend) return null;
    const diff = Math.abs(Number(trend.diff_eur)).toFixed(2);
    const since = `${trend.last_paid_eur} EUR on ${trend.last_paid_date}`;
    const text = {
      higher: `▲ ${diff} EUR dearer than last time (${since})`,
      lower: `▼ ${diff} EUR cheaper than last time (${since})`,
      same: `Same price as last time (${since})`,
    }[trend.direction];
    const percent = trend.direction === "same" ? "" : ` (${trend.diff_percent > 0 ? "+" : ""}${trend.diff_percent}%)`;
    return this._el("div", {
      class: `trend ${trend.direction}`,
      textContent: text + percent,
      title: `Lowest known ${trend.lowest_eur} EUR, highest ${trend.highest_eur} EUR`,
    });
  }

  _addSheet() {
    const { product, quantity, inCart, barcode, note } = this._add;
    const card = this._el("div", { class: "card sheet" });
    const meta = [product.price_eur ? `${product.price_eur} EUR` : null, product.unit_weight_text]
      .filter(Boolean)
      .join(" · ");
    const info = this._el("div", { class: "info" },
      this._el("div", { class: "name", textContent: `${product.product_id} · ${product.name}` }),
      this._el("div", { class: "meta", textContent: meta })
    );
    const trend = this._trendLine(product.price_trend);
    if (trend) info.append(trend);
    if (!product.available) {
      info.append(this._el("div", { class: "unavailable", textContent: "Currently not available at eBag" }));
    }
    if (inCart) info.append(this._el("div", { class: "meta", textContent: `Already in the cart: ${formatQuantity(inCart)}` }));
    if (barcode) info.append(this._el("div", { class: "meta", textContent: `Barcode ${barcode}` }));
    if (note) info.append(this._el("div", { class: "meta", textContent: note }));

    const input = this._el("input", {
      type: "text",
      inputMode: "decimal",
      value: String(quantity),
      oninput: (ev) => {
        this._add.quantity = ev.target.value;
      },
    });
    input.addEventListener("keydown", (ev) => ev.key === "Enter" && this._confirmAdd());
    const step = (delta) => () => {
      const current = Number(String(this._add.quantity).replace(",", ".")) || 0;
      this._add.quantity = String(Math.max(1, roundQuantity(current + delta)));
      this._render();
    };
    card.append(
      this._el("div", { class: "item" }, this._thumb(product.image_id), info),
      this._el("h2", { textContent: "How many?" }),
      this._el("div", { class: "row stepper" }, this._button("−", step(-1), "", true), input, this._button("+", step(1), "", true)),
      this._el(
        "div",
        { class: "row" },
        this._button("Add to cart", () => this._confirmAdd(), "primary"),
        this._button("Cancel", () => this._closeAdd(), "", true)
      )
    );
    return card;
  }

  _scanCard(keepVideo) {
    const card = this._el("div", { class: "card" }, this._el("h2", {
      textContent: this._view === "barcodes" ? "Scan a barcode to map it" : "Scan a barcode",
    }));
    const native = this._native;

    if (this._stream) {
      const video = keepVideo ?? this._el("video", { playsInline: true, muted: true, autoplay: true });
      video.setAttribute("playsinline", "");
      this._guideEl = this._el("div", { class: "guide" });
      this._coachEl = this._el("div", { class: "coach", textContent: "Starting the camera…" });
      this._liveEl = this._el("div", { class: "live", textContent: "Starting…" });
      const controls = this._el(
        "div",
        { class: "row" },
        this._button(this._torchOn ? "Light off" : "Light on", () => this._toggleTorch(), this._torchOn ? "primary" : "", true)
      );
      if (this._zoom) {
        controls.append(
          this._el("input", {
            type: "range",
            min: this._zoom.min,
            max: this._zoom.max,
            step: this._zoom.step,
            value: this._zoom.value,
            oninput: (ev) => this._applyZoom(ev.target.value),
          })
        );
      }
      controls.append(
        this._button("Stop camera", () => {
          this._stopCamera();
          this._render();
        }, "", true)
      );
      card.append(
        this._el("div", { class: "viewfinder" }, video, this._guideEl, this._coachEl),
        this._liveEl,
        controls
      );
    } else {
      const row = this._el("div", { class: "row" });
      if (native) {
        row.append(
          this._button(this._nativeOpen ? "Scanner open…" : "Scan with the app", () => this._openNative(), "primary"),
          this._button("Use the page camera", () => this._startCamera())
        );
      } else {
        row.append(this._button("Start camera", () => this._startCamera(), "primary"));
      }
      card.append(row);
      if (native) {
        card.append(
          this._el("label", { class: "check" },
            this._el("input", {
              type: "checkbox",
              checked: this._keepScanning,
              onchange: (ev) => {
                this._keepScanning = ev.target.checked;
              },
            }),
            " Open the scanner again after each item"
          )
        );
      }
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
        }, "", true))
      );
    }

    const input = this._el("input", {
      placeholder: "Type or scan a barcode",
      inputMode: "numeric",
      value: this._codeDraft,
      oninput: (ev) => {
        this._codeDraft = ev.target.value;
      },
    });
    if (this._focusManual) {
      this._focusManual = false;
      setTimeout(() => input.focus());
    }
    const submit = () => {
      const value = input.value.trim();
      input.value = "";
      this._codeDraft = "";
      this._lastCode = ""; // a typed code is always intended
      this._onCode(value);
    };
    input.addEventListener("keydown", (ev) => ev.key === "Enter" && submit());
    card.append(this._el("div", { class: "row" }, input, this._button("Use", submit)));

    if (this._unknown && this._view === "cart") card.append(this._unknownChooser());
    return card;
  }

  _unknownChooser() {
    const barcode = this._unknown;
    const box = this._el("div", {}, this._el("h2", { textContent: `Map ${barcode} to:` }));
    for (const item of this._account?.items ?? []) {
      box.append(this._el("div", { class: "row" }, this._button(item.name, () => this._mapAndAdd(barcode, item.product_id))));
    }
    const id = this._el("input", { placeholder: "or a product ID, e.g. 414458", inputMode: "numeric" });
    box.append(
      this._el("div", { class: "row" }, id, this._button("Map", () => id.value && this._mapAndAdd(barcode, id.value), "primary")),
      this._el("div", { class: "hint", textContent: "Not now? It stays on the Barcodes page to be mapped later." }),
      this._el("div", { class: "row" }, this._button("Map later", () => {
        this._unknown = null;
        this._render();
        this._resumeScanning();
      }, "", true))
    );
    return box;
  }

  _productCard() {
    const input = this._el("input", {
      placeholder: "Product ID, e.g. 414458",
      inputMode: "numeric",
      value: this._productDraft,
      oninput: (ev) => {
        this._productDraft = ev.target.value;
      },
    });
    const lookup = () => {
      const id = this._productDraft.trim();
      if (!/^\d+$/.test(id)) return this._setStatus("A product ID is a number.", "error");
      this._productDraft = "";
      return this._act(() => this._openAdd(id));
    };
    input.addEventListener("keydown", (ev) => ev.key === "Enter" && lookup());
    return this._el("div", { class: "card" },
      this._el("h2", { textContent: "Add a product by ID" }),
      this._el("div", { class: "row" }, input, this._button("Find", lookup))
    );
  }

  _cartCard() {
    const account = this._account;
    const card = this._el("div", { class: "card" }, this._el("h2", { textContent: `Cart (${account.items.length})` }));
    if (!account.items.length) card.append(this._el("div", { class: "hint", textContent: "The cart is empty." }));
    else card.append(this._el("div", { class: "hint", textContent: "Swipe a line to the left to remove all of it." }));
    for (const item of account.items) card.append(this._swipeRow(this._cartLine(item), () => this._remove(item)));
    if (account.items.length) {
      card.append(this._el("div", { class: "row" }, this._button("Clear cart", () => this._clear(), "danger")));
    }
    return card;
  }

  /* Wraps a line so dragging it to the left far enough removes it.
   *
   * Touch screens use touch events, which iOS handles reliably (it cancels pointer events
   * as soon as it decides to scroll, which ended every swipe there); the mouse uses pointer
   * events. Both feed the same three steps. */
  _swipeRow(content, onRemove) {
    const background = this._el("div", { class: "swipe-bg", textContent: "Remove" });
    const front = this._el("div", { class: "swipe-fg" }, content);
    let startX = 0;
    let startY = 0;
    let offset = 0;
    let tracking = false;
    let axis = null;

    const begin = (target, x, y) => {
      if (this._working || target?.closest?.("input,button")) return false;
      tracking = true;
      axis = null;
      offset = 0;
      startX = x;
      startY = y;
      return true;
    };
    /* Follows the finger; returns true while the drag is a horizontal swipe. */
    const move = (x, y) => {
      if (!tracking) return false;
      const dx = x - startX;
      const dy = y - startY;
      if (axis === null && (Math.abs(dx) > SWIPE_START_PX || Math.abs(dy) > SWIPE_START_PX)) {
        axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
        if (axis === "x") front.classList.add("dragging");
        else tracking = false; // a vertical drag is the page scrolling
      }
      if (axis !== "x") return false;
      offset = Math.min(0, dx);
      front.style.transform = `translateX(${offset}px)`;
      return true;
    };
    const finish = () => {
      const swiped = axis === "x";
      tracking = false;
      axis = null;
      if (!swiped) return;
      front.classList.remove("dragging");
      if (offset < -Math.max(SWIPE_MIN_PX, front.offsetWidth * 0.35)) {
        front.style.transform = "translateX(-110%)";
        setTimeout(onRemove, 180);
      } else {
        front.style.transform = "";
      }
    };

    // Touch.
    front.addEventListener("touchstart", (ev) => {
      const touch = ev.touches[0];
      begin(ev.target, touch.clientX, touch.clientY);
    }, { passive: true });
    front.addEventListener("touchmove", (ev) => {
      const touch = ev.touches[0];
      // Stop the page from scrolling sideways or bouncing while the line is dragged.
      if (move(touch.clientX, touch.clientY) && ev.cancelable) ev.preventDefault();
    }, { passive: false });
    front.addEventListener("touchend", finish);
    front.addEventListener("touchcancel", finish);

    // Mouse (touch also sends pointer events; those are left to the touch handlers).
    front.addEventListener("pointerdown", (ev) => {
      if (ev.pointerType === "mouse") begin(ev.target, ev.clientX, ev.clientY);
    });
    front.addEventListener("pointermove", (ev) => {
      if (ev.pointerType === "mouse" && move(ev.clientX, ev.clientY)) front.setPointerCapture?.(ev.pointerId);
    });
    front.addEventListener("pointerup", (ev) => ev.pointerType === "mouse" && finish());
    front.addEventListener("pointercancel", (ev) => ev.pointerType === "mouse" && finish());
    return this._el("div", { class: "swipe" }, background, front);
  }

  _cartLine(item) {
    const shown = this._shownQuantity(item);
    const unit = item.unit_price_eur === null ? null : Number(item.unit_price_eur);
    const lineTotal = unit === null ? item.line_total_eur : (unit * shown).toFixed(2);
    const meta = [unit === null ? null : `${item.unit_price_eur} EUR each`, lineTotal ? `${lineTotal} EUR` : null, item.unit_weight_text]
      .filter(Boolean)
      .join(" · ");
    const info = this._el("div", { class: "info" },
      this._el("div", { class: "name", textContent: `${item.product_id} · ${item.name}` }),
      this._el("div", { class: "meta", textContent: meta }),
      this._el("div", { class: "meta", textContent: item.barcode ? `Barcode ${item.barcodes.join(", ")}` : "No barcode" })
    );
    const trend = this._trendLine(item.price_trend);
    if (trend) info.append(trend);
    if (!item.available) info.append(this._el("div", { class: "unavailable", textContent: "Not available" }));

    const quantity = this._el("input", {
      class: "qty",
      type: "text",
      inputMode: "decimal",
      value: formatQuantity(shown),
    });
    quantity.addEventListener("change", () => this._setQuantity(item, quantity.value));
    info.append(
      this._el(
        "div",
        { class: "row stepper" },
        this._button("−", () => this._bumpQuantity(item, -1), "", true),
        quantity,
        this._button("+", () => this._bumpQuantity(item, 1), "", true),
        this._button("Remove", () => this._remove(item), "danger"),
        this._button(item.barcode ? "Add code" : "Scan code", () => this._scanFor(item))
      )
    );
    return this._el("div", { class: "item" }, this._thumb(item.image_id), info);
  }

  /* "Map a barcode": a barcode (typed, or scanned with the camera above) and a product. */
  _mapCard() {
    const draft = this._mapDraft;
    const barcode = this._el("input", {
      placeholder: "Barcode",
      inputMode: "numeric",
      value: draft.barcode,
      oninput: (ev) => {
        draft.barcode = ev.target.value;
      },
    });
    const product = this._el("input", {
      placeholder: "Product ID, e.g. 414458",
      inputMode: "numeric",
      value: draft.product,
      oninput: (ev) => {
        draft.product = ev.target.value;
      },
    });
    const submit = () => {
      const code = draft.barcode.trim();
      const id = draft.product.trim();
      if (!code) return this._setStatus("Scan or type a barcode first.", "error");
      if (!/^\d+$/.test(id)) return this._setStatus("A product ID is a number.", "error");
      return this._act(() => this._map(code, id));
    };
    for (const input of [barcode, product]) input.addEventListener("keydown", (ev) => ev.key === "Enter" && submit());
    const card = this._el("div", { class: "card" },
      this._el("h2", { textContent: "Map a barcode" }),
      this._el("div", { class: "row" }, barcode),
      this._el("div", { class: "row" }, product, this._cartPicker((id) => {
        draft.product = String(id);
        this._render();
      })),
      this._el("div", { class: "row" }, this._button("Map", submit, "primary"))
    );
    return card;
  }

  /* A drop-down of the cart's products, to fill in a product ID without typing it. */
  _cartPicker(onPick) {
    const items = this._account?.items ?? [];
    const select = this._el("select", {
      disabled: this._working || !items.length,
      onchange: (ev) => ev.target.value && onPick(Number(ev.target.value)),
    });
    select.append(this._el("option", { value: "", textContent: "or pick from the cart" }));
    for (const item of items) select.append(this._el("option", { value: String(item.product_id), textContent: item.name }));
    return select;
  }

  /* Codes that were scanned but have no product yet. */
  _unknownCard() {
    const unknown = this._overview.unknown ?? [];
    const card = this._el("div", { class: "card" }, this._el("h2", { textContent: `Waiting to be mapped (${unknown.length})` }));
    if (!unknown.length) {
      card.append(this._el("div", { class: "hint", textContent: "Codes that are scanned but not mapped show up here." }));
    }
    for (const item of unknown) {
      const input = this._el("input", {
        placeholder: "Product ID",
        inputMode: "numeric",
        value: this._unknownDrafts.get(item.barcode) ?? "",
        oninput: (ev) => this._unknownDrafts.set(item.barcode, ev.target.value),
      });
      const map = () => {
        const id = (this._unknownDrafts.get(item.barcode) ?? "").trim();
        if (!/^\d+$/.test(id)) return this._setStatus("A product ID is a number.", "error");
        return this._act(() => this._map(item.barcode, id));
      };
      input.addEventListener("keydown", (ev) => ev.key === "Enter" && map());
      const seen = new Date(item.seen);
      const when = Number.isNaN(seen.getTime()) ? "" : ` · last ${seen.toLocaleString()}`;
      card.append(this._el("div", { class: "item" },
        this._el("div", { class: "info" },
          this._el("div", { class: "name code", textContent: item.barcode }),
          this._el("div", { class: "meta", textContent: `Scanned ${item.count}×${when}` }),
          this._el("div", { class: "row" }, input, this._cartPicker((id) => {
            this._unknownDrafts.set(item.barcode, String(id));
            this._render();
          })),
          this._el("div", { class: "row" },
            this._button("Map", map, "primary"),
            this._button("Dismiss", () => this._forgetUnknown(item.barcode), "danger")
          )
        )
      ));
    }
    return card;
  }

  /* Products in the cart that no barcode is mapped to yet: scan one to map it. */
  _unmappedItemsCard() {
    const items = (this._account?.items ?? []).filter((item) => !item.barcode);
    if (!items.length) return this._el("div");
    const card = this._el("div", { class: "card" }, this._el("h2", { textContent: "Cart items without a barcode" }));
    for (const item of items) {
      card.append(this._el("div", { class: "item" },
        this._thumb(item.image_id),
        this._el("div", { class: "info" },
          this._el("div", { class: "name", textContent: item.name }),
          this._el("div", { class: "meta", textContent: `Product ${item.product_id}` })
        ),
        this._button("Scan code", () => this._scanFor(item))
      ));
    }
    return card;
  }

  /* The next scan maps to this product. */
  _scanFor(item) {
    this._pendingMap = { product_id: item.product_id, name: item.name };
    this._unknown = null;
    this._status = null;
    this._render();
    if (this._native) this._openNative();
    else if (!this._stream) this._startCamera();
  }

  _mappingsCard() {
    const mappings = this._overview.mappings;
    const card = this._el("div", { class: "card" }, this._el("h2", { textContent: `Mapped barcodes (${mappings.length})` }));
    if (!mappings.length) card.append(this._el("div", { class: "hint", textContent: "Nothing mapped yet." }));
    for (const m of mappings) {
      card.append(this._el("div", { class: "item" },
        this._thumb(m.image_id ?? null),
        this._el("div", { class: "info" },
          this._el("div", { class: "name", textContent: m.name }),
          this._el("div", { class: "meta" }, this._el("span", { class: "code", textContent: m.barcode }), ` → product ${m.product_id}`)
        ),
        this._button("Remove", () => this._unmap(m.barcode), "danger")
      ));
    }
    return card;
  }
}

customElements.define("ebag-scanner", EbagScanner);
