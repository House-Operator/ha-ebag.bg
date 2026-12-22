/*
 * eBag scanner panel: scan a barcode with the phone camera to add its product to the
 * cart, or map an unknown barcode to a product. Works in the Home Assistant app and in
 * a browser; the camera needs a secure (https) address.
 */

const ZXING_URL = "/ebag_static/zxing.min.js";
const FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "itf", "qr_code"];
const SAME_CODE_PAUSE_MS = 3000;
const SCAN_INTERVAL_MS = 120;

const STYLE = `
  :host { display: block; padding: 16px; max-width: 720px; margin: 0 auto;
    color: var(--primary-text-color); font-family: var(--paper-font-body1_-_font-family, sans-serif); }
  h1 { font-size: 22px; margin: 0 0 12px; }
  h2 { font-size: 16px; margin: 20px 0 8px; }
  .card { background: var(--card-background-color, #fff); border-radius: 12px; padding: 12px;
    box-shadow: var(--ha-card-box-shadow, 0 1px 3px rgba(0,0,0,.2)); margin-bottom: 12px; }
  video { width: 100%; max-height: 50vh; background: #000; border-radius: 8px; object-fit: cover; }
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

class EbagScanner extends HTMLElement {
  constructor() {
    super();
    this._hass = null;
    this._overview = null;
    this._entryId = null;
    this._stream = null;
    this._timer = null;
    this._detector = null;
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

  async _onCode(raw) {
    const code = String(raw).trim();
    const now = Date.now();
    if (!code || this._busy) return;
    if (code === this._lastCode && now - this._lastTime < SAME_CODE_PAUSE_MS) return;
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
        "The camera needs a secure connection. Open Home Assistant through its https address.",
        "error"
      );
      return;
    }
    try {
      this._detector = await this._createDetector();
      this._stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
    } catch (err) {
      const denied = err && (err.name === "NotAllowedError" || err.name === "SecurityError");
      this._setStatus(
        denied
          ? "Camera access was denied. Allow it for the Home Assistant app in the phone's settings."
          : `Could not start the camera: ${err.message || err}`,
        "error"
      );
      return;
    }
    this._render();
    const video = this.shadowRoot.querySelector("video");
    video.srcObject = this._stream;
    await video.play();
    this._timer = setInterval(() => this._scanFrame(video), SCAN_INTERVAL_MS);
  }

  _stopCamera() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
    this._stream?.getTracks().forEach((track) => track.stop());
    this._stream = null;
  }

  async _createDetector() {
    if (window.BarcodeDetector) {
      const supported = await window.BarcodeDetector.getSupportedFormats();
      const formats = FORMATS.filter((format) => supported.includes(format));
      if (formats.length) {
        const detector = new window.BarcodeDetector({ formats });
        return async (video) => (await detector.detect(video))[0]?.rawValue ?? null;
      }
    }
    // Safari and the iOS app have no BarcodeDetector: decode the frames with ZXing.
    await this._loadScript(ZXING_URL);
    const Z = window.ZXing;
    const reader = new Z.MultiFormatReader();
    const hints = new Map();
    hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, [
      Z.BarcodeFormat.EAN_13,
      Z.BarcodeFormat.EAN_8,
      Z.BarcodeFormat.UPC_A,
      Z.BarcodeFormat.UPC_E,
      Z.BarcodeFormat.CODE_128,
      Z.BarcodeFormat.CODE_39,
      Z.BarcodeFormat.ITF,
      Z.BarcodeFormat.QR_CODE,
    ]);
    hints.set(Z.DecodeHintType.TRY_HARDER, true);
    reader.setHints(hints);
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { willReadFrequently: true });
    return async (video) => {
      if (!video.videoWidth) return null;
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      context.drawImage(video, 0, 0);
      const bitmap = new Z.BinaryBitmap(
        new Z.HybridBinarizer(new Z.HTMLCanvasElementLuminanceSource(canvas))
      );
      try {
        return reader.decode(bitmap).getText();
      } catch (err) {
        if (err instanceof Z.NotFoundException) return null;
        throw err;
      }
    };
  }

  _loadScript(url) {
    if (window.ZXing) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = url;
      script.onload = resolve;
      script.onerror = () => reject(new Error("Could not load the barcode decoder"));
      document.head.appendChild(script);
    });
  }

  async _scanFrame(video) {
    if (this._scanning || this._busy) return;
    this._scanning = true;
    try {
      const code = await this._detector(video);
      if (code) await this._onCode(code);
    } catch (_) {
      // a frame that cannot be decoded is skipped
    } finally {
      this._scanning = false;
    }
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
      card.append(video, this._el("div", { class: "row" }, this._button("Stop camera", () => {
        this._stopCamera();
        this._render();
      })));
    } else {
      card.append(this._el("div", { class: "row" }, this._button("Start camera", () => this._startCamera(), "primary")));
    }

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
