/*
 * eBag cart panel: look at and change the cart of an eBag account, and scan barcodes
 * (with the app's scanner or the phone camera) to add products or map them. Works in the
 * Home Assistant app and in a browser; the page camera needs a secure (https) address.
 *
 * `EbagApp` holds the state and does the work (data, scanning, cart changes); the pages
 * and components only draw what it holds.
 */

import { PAGE_SIZE } from "./lib/catalog.js";
import { findOrder } from "./lib/orders.js";
import { mappedMessage } from "./lib/mappings.js";
import { SEARCH_DELAY_MS, canSearch, cleanQuery, newFinder } from "./lib/search.js";
import { STATE, ScanFlow } from "./lib/scan-flow.js";
import { DEFAULT_VIEW } from "./lib/cart-view.js";
import { el } from "./components/dom.js";
import { attachPriceHistory, pricePopover } from "./components/price-popover.js";
import { appBar, conflictCard, footer, navTabs, staleBanner, statusBar, unavailableCards } from "./components/shell.js";
import {
  DARK_LEVEL,
  FRAME_GAP_MS,
  HINT_AFTER_MS,
  IMAGE_LINK_SECONDS,
  IMAGE_RETRY_MS,
  PRICE_CACHE_MS,
  QUANTITY_DELAY_MS,
  READ_PAUSE_MS,
  RECHECK_MS,
  SAME_CODE_PAUSE_MS,
} from "./lib/constants.js";
import { Decoder, LIVE_PLANS, PHOTO_PLANS } from "./lib/decoder.js";
import { formatQuantity, roundQuantity } from "./lib/format.js";
import { readPriceSize, writePriceSize } from "./lib/price-size.js";
import { restoreScroll, saveScroll } from "./lib/scroll.js";
import { barcodesPage } from "./pages/barcodes.js";
import { cartCard } from "./pages/cart.js";
import { overviewPage } from "./pages/overview.js";
import { confirmationParts, scanCard } from "./pages/scanner.js";
import { STYLE } from "./styles.js";

// The boxes of the panel that scroll by themselves; their position is kept when it is drawn again.
const SCROLL_BOXES = ".past-lines, .price-pop, .table-wrap";

export class EbagApp extends HTMLElement {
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
    this._flow = new ScanFlow(); // the scan-to-cart flow: what is being identified, confirmed or added
    this._mapBusy = false; // a scan that only maps a barcode is being handled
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
    this._working = false; // a change or refresh is running
    this._syncedAt = null;
    this._codeDraft = "";
    this._status = null; // {text, kind, action?: {label, run}}
    this._cartUi = { ...DEFAULT_VIEW }; // search, sort and filter of the cart page
    this._prices = null; // the product whose price history is open: {productId, name, pinned, rect}
    this._priceSize = readPriceSize(); // {w, h} the person gave the price history, or null
    this._priceCache = new Map(); // product id -> {status, points, error, at}
    this._spend = null; // what was spent per month: {status, months, error}
    this._spendOpen = false; // the spending graph is shown in the popup
    this._spendRange = "12"; // "12" months or "all" in the graph
    this._priceOff = null; // removes the listeners that close an open price history
    this._finders = {}; // product searches by name ("cart", "map"): text, results, answer in flight
    this._view = "overview"; // "overview", "cart" or "barcodes"
    this._mapDraft = { barcode: "", product: "" }; // the "map a barcode" form
    this._unknownDrafts = new Map(); // barcode -> product ID typed for it
    this._conflict = null; // a barcode that belongs to another product, waiting for a decision
    this._mappingUi = { query: "", filter: "all", editing: null, removing: null, draft: { barcode: "", product: "" } };
    // The products bought before, as the Barcodes page lists them (loaded a page at a time).
    this._orderList = { orders: [], unlinked: 0, loaded: false }; // orders to group the products by
    // The Overview's past orders: the one chosen, what was read of each (by key), and what a reorder did.
    this._pastOrders = { selected: "", details: new Map(), confirming: false, reordering: false, result: null };
    this._catalog = { order: "", orderText: "", query: "", filter: "unmapped", page: null, loading: false, error: null, drafts: new Map(), paint: null, timer: null, ticket: 0 };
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
    this._removePriceListeners();
    if (this._spendKeys) document.removeEventListener("keydown", this._spendKeys);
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
    this._loadLatestOrder();
    if (!this._orderList.loaded) this._ordersLoad();
    this._loadSpend();
  }

  /* Reads what the delivered orders cost per month (answered from the saved history). */
  async _loadSpend() {
    if (!this._spend?.months) this._spend = { status: "loading", months: [], error: null };
    try {
      const answer = await this._ws("ebag/spend");
      this._spend = { status: "ok", months: answer.months ?? [], error: null };
    } catch (err) {
      this._spend = { status: "error", months: this._spend?.months ?? [], error: err.message || String(err) };
    }
    this._render();
  }

  /* Shows the spending graph in the popup, in place of any price history. */
  _openSpend() {
    if (this._prices) this._closePrices();
    this._spendOpen = true;
    this._spendKeys ??= (event) => {
      if (event.key === "Escape" && this._spendOpen) this._closeSpend();
    };
    document.addEventListener("keydown", this._spendKeys);
    this._render();
    this.shadowRoot.getElementById("ebag-price-close")?.focus();
    if (this._spend?.status !== "ok") this._loadSpend();
  }

  _closeSpend() {
    if (!this._spendOpen) return;
    this._spendOpen = false;
    document.removeEventListener("keydown", this._spendKeys);
    this._render();
    this.shadowRoot.getElementById("ebag-show-spend")?.focus?.({ preventScroll: true });
  }

  _setSpendRange(range) {
    this._spendRange = range;
    this._render();
  }

  /* Reads the products of the account's latest order, for the Overview. */
  _loadLatestOrder() {
    const key = this._account?.latest_order?.key;
    if (key && this._account.latest_order.delivered) this._loadOrder(key);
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
  _thumb(imageId, product = null) {
    const box = this._picture(imageId);
    return product ? attachPriceHistory(this, box, product) : box;
  }

  _picture(imageId) {
    const box = el("div", { class: "thumb" });
    if (!imageId) return box;
    const show = (entry) => {
      if (entry.url) {
        const img = el("img", { src: entry.url, alt: "" });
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
        box.replaceChildren(el("div", { class: "nopic", textContent: "!", title: entry.error }));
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

  // ---- the scan flow ----------------------------------------------------
  // The rules (nothing reaches the cart without a confirmation, no retry by itself, one
  // product at a time, late answers ignored) are in lib/scan-flow.js. This part carries out
  // what the flow asks for and shows what it holds.

  /* The "how many?" sheet, or null. */
  get _add() {
    return this._flow.sheet;
  }

  /* The scanned barcode that is waiting for a product, or null. */
  get _unknown() {
    return this._flow.unmappedBarcode;
  }

  get _busy() {
    return this._flow.state === STATE.IDENTIFYING;
  }

  /* Gives the flow an event and does what it asks for. Nothing else adds to the cart. */
  _flowEvent(event) {
    for (const effect of this._flow.dispatch(event)) {
      if (effect.type === "identify") this._identify(effect);
      else if (effect.type === "add") this._performAdd(effect);
    }
    this._render();
  }

  /* Looks up a barcode or a product. Only reports what it found: it never adds. */
  async _identify({ requestId, by, code, productId, barcode }) {
    const account = this._account;
    const current = () => this._flow.isCurrent(requestId);
    try {
      let id = productId;
      let found = barcode;
      if (by === "barcode") {
        const lookup = await this._ws("ebag/lookup_barcode", { barcode: code });
        if (!current()) return;
        if (lookup.problem) {
          // Checked on the server before anything is sent to eBag: a wrong check digit means
          // the camera misread the bars.
          this._beep(false);
          const message =
            lookup.problem === "check_digit"
              ? `${lookup.barcode} was misread (its check digit is wrong). Scan it again.`
              : `${lookup.barcode} cannot be used as a barcode.`;
          this._status = { text: message, kind: "error" };
          this._flowEvent({ type: "IDENTIFY_FAILED", requestId, message, kind: "misread" });
          this._resumeScanning();
          return;
        }
        if (!lookup.mapping) {
          this._noteUnknown(lookup.barcode);
          this._status = { text: `${code} is not mapped yet. Choose its product below.`, kind: "" };
          this._flowEvent({ type: "NOT_MAPPED", requestId, code: lookup.barcode });
          return;
        }
        id = lookup.mapping.product_id;
        found = lookup.barcode;
      }
      if (!account?.device_id) throw new Error("Choose an eBag account first.");
      const product = await this._ws("ebag/product", { entry_id: account.entry_id, product_id: Number(id) });
      if (!current()) return;
      const line = account.items.find((item) => item.product_id === product.product_id);
      this._status = null;
      this._flowEvent({ type: "IDENTIFIED", requestId, product, inCart: line?.quantity ?? 0, barcode: found });
      this.shadowRoot.querySelector(".sheet")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    } catch (err) {
      if (!current()) return;
      this._flowEvent({ type: "IDENTIFY_FAILED", requestId, message: err.message || String(err) });
    }
  }

  /* Sends the add the person confirmed. Its result goes back into the flow; a failure is
   * shown with "Try again", and is never repeated by itself. */
  async _performAdd({ requestId, productId, quantity }) {
    const account = this._account;
    const product = this._flow.context.product;
    this._working = true;
    this._render();
    let added = false;
    try {
      await this._call(
        "add_to_cart",
        { device_id: account.device_id, product_id: productId, quantity },
        { response: false }
      );
      added = true;
      if (this._entryId === account.entry_id) await this._fetchAccount();
      else await this._load();
      this._status = { text: `Added ${formatQuantity(quantity)} × ${product?.name ?? productId}.`, kind: "ok" };
    } catch (err) {
      const message = err.message || String(err);
      if (added) {
        this._status = { text: `Added, but the cart could not be read again: ${message}`, kind: "error" };
      } else {
        this._status = null;
        this._flow.dispatch({ type: "ADD_FAILED", requestId, message });
      }
    } finally {
      this._working = false;
    }
    if (added) this._flow.dispatch({ type: "ADD_OK", requestId });
    this._lastTime = Date.now(); // do not re-read the barcode that is still in front of the camera
    this._render();
    this._resumeScanning();
  }

  /* The person looked a product up by its ID. */
  _lookupProduct(productId) {
    if (!this._flow.accepts({ type: "LOOKUP_PRODUCT", productId })) {
      this._setStatus("Finish or cancel the product that is waiting first.", "error");
      return;
    }
    this._status = null;
    this._flowEvent({ type: "LOOKUP_PRODUCT", productId });
  }

  _setAddQuantity(value, { render = false } = {}) {
    this._flow.dispatch({ type: "SET_QUANTITY", value });
    if (render) this._render();
  }

  /* "Add to cart" on the sheet. The flow checks the quantity and is the only way to an add. */
  _confirmAdd() {
    this._flowEvent({ type: "CONFIRM" });
  }

  /* Cancel on the sheet, "Map later", or dismissing a failure: nothing is added. */
  _cancelFlow() {
    this._flowEvent({ type: "CANCEL" });
    this._lastTime = Date.now(); // do not re-read the barcode that is still in front of the camera
    this._resumeScanning();
  }

  /* After a failure: ask again (an add asks for confirmation again, a lookup scans again). */
  _retryFlow() {
    this._flowEvent({ type: "RETRY" });
  }

  // ---- scanning ---------------------------------------------------------

  async _onCode(raw, format = "") {
    const code = String(raw).trim();
    const now = Date.now();
    if (!code || this._working) return;
    if (now < this._pausedUntil) return;
    if (code === this._lastCode && now - this._lastTime < SAME_CODE_PAUSE_MS) return;
    // A scan that only maps a barcode never touches the cart; everything else goes
    // through the flow, which ignores a code while a product is still being dealt with.
    const mapOnly = this._view === "barcodes" || this._pendingMap;
    if (mapOnly ? this._mapBusy : !this._flow.accepts({ type: "CODE", code })) return;
    // Accepted. Everything is claimed here, before the first await, so the next
    // frames of the same barcode find the door shut.
    this._pausedUntil = now + READ_PAUSE_MS;
    this._beep(true);
    navigator.vibrate?.(60);
    this._setRead(code, format);
    this._lastCode = code;
    this._lastTime = now;
    if (!mapOnly) {
      this._flowEvent({ type: "CODE", code });
      return;
    }
    this._mapBusy = true;
    try {
      await this._handleMapCode(code);
    } catch (err) {
      this._setStatus(err.message || String(err), "error");
    } finally {
      this._mapBusy = false;
    }
  }

  async _handleMapCode(code) {
    if (this._pendingMap) {
      await this._map(code, this._pendingMap.product_id);
      this._pendingMap = null;
      return;
    }
    this._captureCode(await this._ws("ebag/lookup_barcode", { barcode: code }));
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

  /* Goes to a section. Leaving the scanner closes the camera and drops what is waiting to be
   * confirmed: nothing that was only scanned or looked up reaches the cart. */
  async _showView(view) {
    if (this._view === view) return;
    this._leaveScanning();
    this._view = view;
    this._status = null;
    this._render();
    if (view === "barcodes") {
      this._catalogLoad(); // orders read in the meantime
      this._ordersLoad();
      await this._load(); // codes scanned elsewhere (automations, other devices)
    }
  }

  _leaveScanning() {
    this._conflict = null;
    this._stopCamera();
    this._closeNative();
    this._flow.dispatch({ type: "RESET" });
    this._pendingMap = null;
  }

  /* Chooses the account to work with. Quantity changes still waiting to be sent belong to
   * the account they were made on: they are dropped, and the status says so. */
  _selectAccount(entryId) {
    const dropped = this._pendingQty.size;
    for (const pending of this._pendingQty.values()) clearTimeout(pending.timer);
    this._pendingQty.clear();
    this._leaveScanning();
    this._entryId = entryId;
    this._cartUi = { ...DEFAULT_VIEW };
    this._finders = {};
    this._status = dropped
      ? { text: "Quantity changes that were not sent yet were discarded.", kind: "" }
      : null;
    Object.assign(this._pastOrders, { selected: "", confirming: false, result: null });
    this._loadLatestOrder();
    this._sync();
  }

  /* The next scan maps to this product. `view` is the page to show it on. */
  _scanFor(item, view = null) {
    this._pendingMap = { product_id: item.product_id, name: item.name };
    this._flow.dispatch({ type: "RESET" });
    this._status = null;
    if (view) this._view = view;
    this._render();
    if (this._native) this._openNative();
    else if (!this._stream) this._startCamera();
  }

  /* Loads the list of products bought before. `more` adds the next page; otherwise the
   * list starts again (a new search or filter). Only the newest answer is used. */
  _catalogLoad({ more = false, delay = 0 } = {}) {
    const state = this._catalog;
    clearTimeout(state.timer);
    const run = async () => {
      const ticket = ++state.ticket;
      state.loading = true;
      state.error = null;
      state.paint?.();
      const offset = more && state.page ? state.page.items.length : 0;
      try {
        const page = await this._ws("ebag/known_products", {
          query: state.query.trim(),
          filter: state.filter,
          offset,
          limit: PAGE_SIZE,
          ...(state.order ? { order: state.order } : {}),
        });
        if (ticket !== state.ticket) return;
        state.page = more && state.page ? { ...page, items: [...state.page.items, ...page.items] } : page;
      } catch (err) {
        if (ticket !== state.ticket) return;
        state.error = err.message || String(err);
      } finally {
        if (ticket === state.ticket) {
          state.loading = false;
          state.paint?.();
        }
      }
    };
    if (delay) state.timer = setTimeout(run, delay);
    else run();
  }

  // ---- price history of a product ----------------------------------------

  _priceEntry(productId) {
    return this._priceCache.get(productId) ?? null;
  }

  /* Reads the prices of a product (kept for a short while), then draws what is open. */
  async _loadPrices(productId, force = false) {
    const entry = this._priceCache.get(productId);
    if (!force && entry && (entry.status === "loading" || Date.now() - entry.at < PRICE_CACHE_MS)) return;
    this._priceCache.set(productId, { status: "loading", points: [], error: null, at: Date.now() });
    try {
      const answer = await this._ws("ebag/price_history", { product_id: productId });
      this._priceCache.set(productId, { status: "ok", points: answer.points ?? [], error: null, at: Date.now() });
    } catch (err) {
      this._priceCache.set(productId, { status: "error", points: [], error: err.message || String(err), at: Date.now() });
    }
    if (this._prices?.productId === productId) this._render();
  }

  /* Opens the history of a product. `pinned` is a dialog that stays until closed; otherwise
   * it is a popover for as long as the pointer is over the picture or the popover. */
  _showPrices(product, { pinned, anchor }) {
    const open = this._prices;
    if (open && open.productId === product.productId && open.pinned && pinned) {
      this._closePrices();
      return;
    }
    if (open && open.productId === product.productId && open.pinned && !pinned) return;
    this._removePriceListeners();
    this._prices = {
      productId: product.productId,
      name: product.name,
      pinned,
      rect: anchor.getBoundingClientRect(),
    };
    this._addPriceListeners();
    this._loadPrices(product.productId);
    this._render();
    if (pinned) this.shadowRoot.getElementById("ebag-price-close")?.focus();
  }

  /* Remembers the size the person gave the price history (not drawn again: it is already that size). */
  _setPriceSize(size, { render = false } = {}) {
    this._priceSize = size;
    writePriceSize(size);
    if (render) this._render();
  }

  _closePrices() {
    const open = this._prices;
    if (!open) return;
    this._removePriceListeners();
    this._prices = null;
    this._render();
    if (open.pinned) {
      // Back to where the person was.
      this.shadowRoot.querySelector(`[data-price-product="${open.productId}"]`)?.focus?.({ preventScroll: true });
    }
  }

  _addPriceListeners() {
    const inside = (event) =>
      event.composedPath().some((node) => node.classList?.contains("price-pop") || node.dataset?.priceProduct === String(this._prices?.productId));
    const move = (event) => {
      if (this._prices && !this._prices.pinned && !inside(event)) this._closePrices();
    };
    const key = (event) => {
      if (event.key === "Escape" && this._prices) this._closePrices();
    };
    const scroll = () => {
      if (this._prices && !this._prices.pinned) this._closePrices();
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("keydown", key);
    document.addEventListener("scroll", scroll, true);
    this._priceOff = () => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("keydown", key);
      document.removeEventListener("scroll", scroll, true);
    };
  }

  _removePriceListeners() {
    this._priceWatcher?.disconnect();
    this._priceOff?.();
    this._priceOff = null;
  }

  /* Starts adding a product from any page: it is looked up and the "How many?" sheet is
   * shown on the Cart page. Nothing is added until it is confirmed there. */
  async _addProduct(productId) {
    await this._showView("cart");
    this._lookupProduct(productId);
  }

  /* The state of the product search called `name`. */
  _finder(name) {
    return (this._finders[name] ??= newFinder());
  }

  /* Searches for products: first what was bought before (answered from the saved history
   * at once), then eBag's own search too. Only the newest search is used, and eBag being
   * out of reach leaves the first part on show. */
  _findLoad(name, text, delay = SEARCH_DELAY_MS) {
    const state = this._finder(name);
    clearTimeout(state.timer);
    const query = cleanQuery(text);
    const ticket = ++state.ticket;
    state.query = query;
    state.error = null;
    if (state.result?.query !== query) state.result = null;
    if (!canSearch(query)) {
      Object.assign(state, { result: null, loading: false });
      state.paint?.();
      return;
    }
    const run = async () => {
      const stale = () => ticket !== state.ticket;
      state.loading = true;
      state.paint?.();
      try {
        const bought = await this._ws("ebag/search_products", { query });
        if (stale()) return;
        state.result = bought;
        state.paint?.();
        const found = await this._ws("ebag/search_products", { query, live: true });
        if (stale()) return;
        state.result = found;
      } catch (err) {
        if (stale()) return;
        if (!state.result) state.error = err.message || String(err);
      } finally {
        if (!stale()) {
          state.loading = false;
          state.paint?.();
        }
      }
    };
    if (delay) state.timer = setTimeout(run, delay);
    else run();
  }

  /* What was read of an order: {status: "loading"|"ok"|"error", detail, error, checking}. */
  _orderEntry(key) {
    return this._pastOrders.details.get(key) ?? null;
  }

  /* Reads the products of an order with what was paid, once; `current` also asks eBag for
   * today's prices and whether each product can be bought (a request per product). */
  async _loadOrder(key, { current = false } = {}) {
    const state = this._pastOrders;
    const before = state.details.get(key);
    if (!current && before && before.status !== "error") return;
    if (before?.checking) return;
    state.details.set(key, { ...(before ?? { detail: null, error: null }), status: before?.detail ? "ok" : "loading", checking: current });
    this._render();
    try {
      const detail = await this._ws("ebag/order", { order: key, entry_id: this._entryId, current });
      state.details.set(key, { status: "ok", detail, error: null, checking: false });
    } catch (err) {
      const text = err.message || String(err);
      state.details.set(key, { status: before?.detail ? "ok" : "error", detail: before?.detail ?? null, error: text, checking: false });
    }
    this._render();
  }

  _selectPastOrder(key) {
    const state = this._pastOrders;
    state.selected = key;
    state.confirming = false;
    state.result = null;
    this._render();
    if (key) this._loadOrder(key);
  }

  /* Puts the products of the order in the cart, those that can be bought; says what was left. */
  async _reorder(key, productIds = null) {
    const state = this._pastOrders;
    state.confirming = false;
    state.reordering = true;
    this._render();
    try {
      const answer = await this._ws("ebag/reorder", {
        entry_id: this._entryId,
        order: key,
        ...(productIds ? { product_ids: productIds } : {}),
      });
      state.result = { order: key, results: answer.results };
      // The products are in the cart already; if the cart cannot be read now, say that, not
      // that the reorder failed.
      await this._fetchAccount().catch((err) => {
        state.result.refreshError = err.message || String(err);
      });
    } catch (err) {
      state.result = { order: key, results: [], error: err.message || String(err) };
    } finally {
      state.reordering = false;
      this._render();
    }
  }

  /* Reads the list of orders the products can be grouped by. */
  async _ordersLoad() {
    try {
      const answer = await this._ws("ebag/orders");
      this._orderList = { orders: answer.orders ?? [], unlinked: answer.unlinked ?? 0, loaded: true };
    } catch (_) {
      this._orderList = { ...this._orderList, loaded: true };
    }
    this._catalog.paint?.();
    if (this._view === "overview") this._render();
  }

  /* Shows only the products of the order the text names (all products when it is empty). A
   * text that names no order changes nothing but is said so. */
  _chooseOrder(text) {
    const state = this._catalog;
    state.orderText = text;
    const order = findOrder(this._orderList.orders, text);
    if (!text.trim()) state.order = "";
    else if (order) {
      state.order = order.key;
      state.filter = "all"; // all of the order's products, to see which have a barcode
    } else {
      state.paint?.();
      return;
    }
    this._catalogLoad();
  }

  /* Maps a barcode to a product. A barcode that belongs to another product is not
   * replaced: the person is asked first (see `_conflict`), and `after` runs once it is saved. */
  _map(barcode, productId, { after = null } = {}) {
    return this._applyMapping(
      (replace) =>
        this._ws("ebag/map_barcode", { barcode, product_id: Number(productId), replace }),
      after
    );
  }

  /* Changes the code or the product of a mapping; the same rule about replacing. */
  _editMapping(barcode, { newBarcode = null, productId = null } = {}) {
    return this._applyMapping((replace) => {
      const request = { barcode, replace };
      if (newBarcode) request.new_barcode = newBarcode;
      if (productId) request.product_id = Number(productId);
      return this._ws("ebag/edit_mapping", request);
    });
  }

  async _applyMapping(call, after = null) {
    const result = await call(false);
    if (result.status === "conflict") {
      // Nothing was changed. The question stays on screen until it is answered.
      this._conflict = {
        existing: result.existing,
        requested: result.requested,
        run: async () => {
          const settled = await this._settleMapping(await call(true), after);
          return settled;
        },
      };
      this._status = null;
      this._render();
      // The question may be above what the person is looking at: bring it into view, and
      // put the keyboard on the safe answer.
      const dialog = this.shadowRoot.querySelector('[role="alertdialog"]');
      dialog?.scrollIntoView?.({ block: "center", behavior: "smooth" });
      this.shadowRoot.getElementById("ebag-conflict-keep")?.focus({ preventScroll: true });
      return null;
    }
    return this._settleMapping(result, after);
  }

  async _settleMapping(result, after) {
    const { mapping } = result;
    this._conflict = null;
    this._mappingUi.editing = null;
    if (this._mapDraft.barcode === mapping.barcode) this._mapDraft = { barcode: "", product: "" };
    this._unknownDrafts.delete(mapping.barcode);
    this._status = { text: mappedMessage(result), kind: "ok" };
    this._catalogLoad();
    await this._load();
    await after?.(mapping);
    return mapping;
  }

  /* The answer to "this barcode is already mapped". */
  async _resolveConflict(replace) {
    const conflict = this._conflict;
    if (!conflict) return;
    if (!replace) {
      this._conflict = null;
      this._render();
      return;
    }
    await this._act(async () => {
      this._conflict = null;
      await conflict.run();
    });
  }

  /* A product's name, from what the page already has; null when it has not. */
  _productName(productId) {
    const known =
      this._account?.items.find((item) => item.product_id === productId) ??
      this._catalog.page?.items.find((item) => item.product_id === productId);
    return known?.name ?? null;
  }

  async _mapAndAdd(barcode, productId) {
    await this._map(barcode, productId, {
      after: (mapping) => {
        // Only if the person has not backed out of this barcode in the meantime.
        if (this._flow.unmappedBarcode !== barcode) return;
        this._flowEvent({
          type: "LOOKUP_PRODUCT",
          productId,
          barcode: mapping.barcode,
          note: `Mapped ${mapping.barcode} to this product.`,
        });
      },
    });
  }

  async _unmap(barcode) {
    await this._call("unmap_barcode", { barcode });
    this._status = { text: `Removed ${barcode}`, kind: "ok" };
    this._mappingUi.removing = null;
    this._catalogLoad();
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
    this._flow.dispatch({ type: "START" });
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
    this._flow.dispatch({ type: "START" });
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
    this._flow.dispatch({ type: "STOP" });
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

  /* A button; disabled while a change runs, unless `always` (cancel, stepper, stop camera). */
  _button(label, onClick, cls = "", always = false) {
    return el("button", {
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

  /* A card for each account that is not loaded: why, and a button to try again now. */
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

  /* Lines, number of items and the total of the cart. */
  _summary(account) {
    const items = account.items.reduce((sum, item) => sum + this._shownQuantity(item), 0);
    let total = account.total_eur;
    if (total === null || total === undefined) {
      total = account.items.reduce((sum, item) => sum + Number(item.line_total_eur || 0), 0).toFixed(2);
    }
    return { lines: account.items.length, items: roundQuantity(items), total };
  }

  /* The account's profile picture: Home Assistant keeps it in an image entity and hands
   * out a short-lived link to it, which the page reads from the entity. */
  _avatarUrl() {
    const id = this._account?.avatar_entity_id;
    return (id && this._hass?.states?.[id]?.attributes?.entity_picture) || null;
  }

  /* Says whether the current price is higher or lower than when the product was last
   * bought. The current price is always eBag's; the earlier one is from the order history. */
  /* Wraps a line so dragging it to the left far enough removes it.
   *
   * Touch screens use touch events, which iOS handles reliably (it cancels pointer events
   * as soon as it decides to scroll, which ended every swipe there); the mouse uses pointer
   * events. Both feed the same three steps. */
  /* "Map a barcode": a barcode (typed, or scanned with the camera above) and a product. */
  /* A drop-down of the cart's products, to fill in a product ID without typing it. */
  /* Codes that were scanned but have no product yet. */
  /* Products in the cart that no barcode is mapped to yet: scan one to map it. */
  /* The next scan maps to this product. */

  /* Draws the panel again, with the page left where it was scrolled. */
  _render() {
    const saved = saveScroll(this, this.shadowRoot, SCROLL_BOXES);
    this._draw();
    restoreScroll(saved, this.shadowRoot, SCROLL_BOXES);
  }

  _draw() {
    // Keep the running video element when only the lists change.
    const keepVideo = this._stream ? this.shadowRoot.querySelector("video") : null;
    const root = this.shadowRoot;
    const focus = this._focusState();
    root.replaceChildren(el("style", { textContent: STYLE }));

    if (!this._overview) {
      root.append(el("div", { class: "status", role: "status", textContent: this._status?.text ?? "Loading…" }));
      return;
    }
    const unavailable = unavailableCards(this);
    if (!this._overview.accounts.length) {
      if (unavailable.length) root.append(el("h1", { textContent: "eBag" }), ...unavailable);
      else {
        root.append(
          el("h1", { textContent: "eBag" }),
          el("div", { class: "status", textContent: "No eBag account is set up. Add one under Settings → Devices & services." })
        );
      }
      return;
    }
    const page = {
      overview: () => overviewPage(this),
      cart: () => [...confirmationParts(this), scanCard(this, keepVideo), cartCard(this)],
      barcodes: () => barcodesPage(this, keepVideo),
    }[this._view]();
    const notices = [...unavailable, staleBanner(this)];
    const conflict = conflictCard(this);
    if (conflict) notices.push(conflict);
    if (this._status) notices.push(statusBar(this));
    if (this._imageError) {
      notices.push(el("div", { class: "hint", textContent: `Some pictures could not be loaded (${this._imageError}).` }));
    }
    root.append(
      el("div", { class: "shell" }, appBar(this), navTabs(this), el("main", { class: "page" }, ...notices, ...page)),
      footer(this)
    );
    const prices = pricePopover(this);
    if (prices) root.append(prices);
    // Moving a video element in the DOM pauses it.
    keepVideo?.play().catch(() => {});
    this._restoreFocus(focus);
  }

  /* A full render builds new elements. A person typing in a field, or using a control with
   * the keyboard, must not lose their place, so the focused element is found again by id. */
  _focusState() {
    const active = this.shadowRoot.activeElement;
    if (!active?.id) return null;
    const { selectionStart, selectionEnd } = active;
    return { id: active.id, selectionStart, selectionEnd };
  }

  _restoreFocus(state) {
    if (!state) return;
    const node = this.shadowRoot.getElementById(state.id);
    if (!node) return;
    node.focus({ preventScroll: true });
    if (state.selectionStart !== null && state.selectionStart !== undefined) {
      try {
        node.setSelectionRange(state.selectionStart, state.selectionEnd);
      } catch (_) {
        /* not a text field */
      }
    }
  }
}

