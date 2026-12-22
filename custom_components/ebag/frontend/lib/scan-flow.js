/* The scan-to-cart flow as an explicit state machine.
 *
 *   idle ─ scanning ─ identifying ─┬─ awaiting_confirmation ─ adding ─┬─ success
 *                                  ├─ unmapped                        └─ failed
 *                                  └─ failed
 *   cancelled: the person backed out; failed: something went wrong.
 *
 * The machine is pure: `transition(snapshot, event)` returns the next snapshot and the
 * effects the app must perform. It never performs anything itself. The rules that keep the
 * cart safe live here, so they can be tested without a browser:
 *
 *  - Only CONFIRM, from awaiting_confirmation, produces the `add` effect. Identifying a
 *    barcode or a product never goes straight to adding.
 *  - Cancelling, failing, resetting or timing out never produce an `add`.
 *  - A failed add is not retried by itself. RETRY goes back to awaiting_confirmation, so the
 *    person confirms again.
 *  - While something is being identified, waiting for confirmation or being added, further
 *    scanned codes are ignored: one product at a time.
 *  - Answers carry the id of the request they belong to. An answer to a request that was
 *    cancelled or replaced is ignored.
 *  - A request that is already on its way to eBag (adding) cannot be cancelled or reset;
 *    its result is shown when it arrives.
 */

export const STATE = Object.freeze({
  IDLE: "idle",
  SCANNING: "scanning",
  IDENTIFYING: "identifying",
  UNMAPPED: "unmapped",
  AWAITING: "awaiting_confirmation",
  ADDING: "adding",
  SUCCESS: "success",
  FAILED: "failed",
  CANCELLED: "cancelled",
});

/* States in which nothing is pending, so a new scan or lookup may start. */
const READY = new Set([STATE.IDLE, STATE.SCANNING, STATE.SUCCESS, STATE.FAILED, STATE.CANCELLED]);
/* States that hold something the person has not decided about yet. */
const PENDING = new Set([STATE.IDENTIFYING, STATE.UNMAPPED, STATE.AWAITING]);

const EMPTY = Object.freeze({
  code: null,
  barcode: null,
  product: null,
  inCart: 0,
  note: null,
  quantity: "1",
  error: null, // { message, kind }
  failedWhile: null, // "identify" or "add"
  requestId: 0,
});

export function initialSnapshot() {
  return { state: STATE.IDLE, context: { ...EMPTY }, lastId: 0 };
}

/* "1,5" and "1.5" both mean one and a half. Returns null if it is not a quantity above 0. */
export function parseQuantity(raw) {
  const text = String(raw ?? "").trim().replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  const amount = Number(text);
  return Number.isFinite(amount) && amount > 0 ? amount : null;
}

const stay = (snapshot) => ({ snapshot, effects: [], ignored: true });
const go = (snapshot, state, context, effects = [], lastId = snapshot.lastId) => ({
  snapshot: { state, context, lastId },
  effects,
  ignored: false,
});

function begin(snapshot, request) {
  const id = snapshot.lastId + 1;
  const context = { ...EMPTY, requestId: id, code: request.code ?? null, barcode: request.barcode ?? null, note: request.note ?? null };
  return go(snapshot, STATE.IDENTIFYING, context, [{ type: "identify", requestId: id, ...request }], id);
}

const answers = (snapshot, event) =>
  snapshot.state === STATE.IDENTIFYING && event.requestId === snapshot.context.requestId;

export function transition(snapshot, event) {
  const { state, context } = snapshot;
  switch (event.type) {
    case "START":
      return READY.has(state) ? go(snapshot, STATE.SCANNING, { ...EMPTY }) : stay(snapshot);

    case "STOP":
      return state === STATE.SCANNING ? go(snapshot, STATE.IDLE, { ...EMPTY }) : stay(snapshot);

    case "CODE": {
      const code = String(event.code ?? "").trim();
      if (!code || !READY.has(state)) return stay(snapshot);
      return begin(snapshot, { by: "barcode", code, barcode: code });
    }

    case "LOOKUP_PRODUCT": {
      const productId = Number(event.productId);
      if (!Number.isInteger(productId) || productId <= 0) return stay(snapshot);
      if (!READY.has(state) && state !== STATE.UNMAPPED) return stay(snapshot);
      return begin(snapshot, { by: "product", productId, barcode: event.barcode ?? null, note: event.note ?? null });
    }

    case "IDENTIFIED":
      if (!answers(snapshot, event) || !event.product) return stay(snapshot);
      return go(snapshot, STATE.AWAITING, {
        ...context,
        barcode: event.barcode ?? context.barcode,
        product: event.product,
        inCart: event.inCart ?? 0,
        quantity: "1",
      });

    case "NOT_MAPPED":
      if (!answers(snapshot, event) || context.barcode === null) return stay(snapshot);
      return go(snapshot, STATE.UNMAPPED, { ...context, barcode: event.code ?? context.barcode });

    case "IDENTIFY_FAILED":
      if (!answers(snapshot, event)) return stay(snapshot);
      return go(snapshot, STATE.FAILED, {
        ...context,
        failedWhile: "identify",
        error: { message: event.message || "Could not identify the product.", kind: event.kind ?? "lookup" },
      });

    case "SET_QUANTITY":
      return state === STATE.AWAITING
        ? go(snapshot, state, { ...context, quantity: String(event.value ?? ""), error: null })
        : stay(snapshot);

    case "CONFIRM": {
      if (state !== STATE.AWAITING || !context.product) return stay(snapshot);
      // eBag refuses a product that is not in stock; it is not even sent.
      if (context.product.available === false) {
        return go(snapshot, state, { ...context, error: { message: "This product is not in stock at eBag right now.", kind: "unavailable" } });
      }
      const amount = parseQuantity(context.quantity);
      if (amount === null) {
        return go(snapshot, state, { ...context, error: { message: "Enter a quantity above 0.", kind: "input" } });
      }
      const id = snapshot.lastId + 1;
      return go(
        snapshot,
        STATE.ADDING,
        { ...context, error: null, requestId: id },
        [{ type: "add", requestId: id, productId: context.product.product_id, quantity: amount, barcode: context.barcode }],
        id
      );
    }

    case "ADD_OK":
      if (state !== STATE.ADDING || event.requestId !== context.requestId) return stay(snapshot);
      return go(snapshot, STATE.SUCCESS, { ...context, error: null });

    case "ADD_FAILED":
      if (state !== STATE.ADDING || event.requestId !== context.requestId) return stay(snapshot);
      return go(snapshot, STATE.FAILED, {
        ...context,
        failedWhile: "add",
        error: { message: event.message || "The product could not be added.", kind: "add" },
      });

    case "RETRY":
      if (state !== STATE.FAILED) return stay(snapshot);
      // A failed add asks again before anything is sent; it is never repeated by itself.
      if (context.failedWhile === "add" && context.product) {
        return go(snapshot, STATE.AWAITING, { ...context, error: null, failedWhile: null });
      }
      return go(snapshot, STATE.SCANNING, { ...EMPTY });

    case "CANCEL":
      if (PENDING.has(state) || state === STATE.FAILED) {
        return go(snapshot, STATE.CANCELLED, { ...EMPTY });
      }
      return stay(snapshot);

    case "RESET":
      return state === STATE.ADDING ? stay(snapshot) : go(snapshot, STATE.IDLE, { ...EMPTY });

    default:
      return stay(snapshot);
  }
}

/* A running machine: holds the snapshot, and tells listeners after every change. */
export class ScanFlow {
  constructor() {
    this.snapshot = initialSnapshot();
  }

  get state() {
    return this.snapshot.state;
  }

  get context() {
    return this.snapshot.context;
  }

  /* Applies an event and returns the effects the caller must perform. */
  dispatch(event) {
    const result = transition(this.snapshot, event);
    this.snapshot = result.snapshot;
    return result.effects;
  }

  /* Would this event do anything in the current state? */
  accepts(event) {
    return !transition(this.snapshot, event).ignored;
  }

  /* Is a request with this id still the one being waited for? */
  isCurrent(requestId) {
    return (this.state === STATE.IDENTIFYING || this.state === STATE.ADDING) && this.context.requestId === requestId;
  }

  /* What the "how many?" sheet needs, or null when there is no sheet. */
  get sheet() {
    if (this.state !== STATE.AWAITING && this.state !== STATE.ADDING) return null;
    const { product, quantity, inCart, barcode, note, error } = this.context;
    return { product, quantity, inCart, barcode, note, error, busy: this.state === STATE.ADDING };
  }

  /* The barcode that is waiting for a product, or null. */
  get unmappedBarcode() {
    return this.state === STATE.UNMAPPED ? this.context.barcode : null;
  }
}
