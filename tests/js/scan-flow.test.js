import assert from "node:assert/strict";
import { test } from "node:test";

import {
  STATE,
  ScanFlow,
  initialSnapshot,
  parseQuantity,
  transition,
} from "../../custom_components/ebag/frontend/lib/scan-flow.js";

const PRODUCT = { product_id: 414458, name: "Солети" };

function run(...events) {
  const flow = new ScanFlow();
  const effects = [];
  for (const event of events) effects.push(...flow.dispatch(event));
  return { flow, effects };
}

/* Gets a flow to awaiting_confirmation for PRODUCT. */
function awaiting() {
  const { flow, effects } = run({ type: "START" }, { type: "CODE", code: "3800082900567" });
  flow.dispatch({ type: "IDENTIFIED", requestId: effects[0].requestId, product: PRODUCT, inCart: 2 });
  assert.equal(flow.state, STATE.AWAITING);
  return flow;
}

test("a scan identifies the product and waits: it does not add", () => {
  const { flow, effects } = run({ type: "START" }, { type: "CODE", code: "3800082900567" });
  assert.equal(flow.state, STATE.IDENTIFYING);
  assert.deepEqual(effects.map((e) => e.type), ["identify"]);
  const more = flow.dispatch({ type: "IDENTIFIED", requestId: effects[0].requestId, product: PRODUCT });
  assert.equal(flow.state, STATE.AWAITING);
  assert.deepEqual(more, [], "identifying a product never produces an add");
});

test("only an explicit confirmation adds, with the chosen quantity", () => {
  const flow = awaiting();
  flow.dispatch({ type: "SET_QUANTITY", value: "2,5" });
  const effects = flow.dispatch({ type: "CONFIRM" });
  assert.equal(flow.state, STATE.ADDING);
  assert.equal(effects.length, 1);
  assert.deepEqual(
    { type: effects[0].type, productId: effects[0].productId, quantity: effects[0].quantity },
    { type: "add", productId: 414458, quantity: 2.5 }
  );
});

test("an invalid quantity does not add and says why", () => {
  for (const bad of ["", "0", "-1", "abc", "1.2.3", "  "]) {
    const flow = awaiting();
    flow.dispatch({ type: "SET_QUANTITY", value: bad });
    assert.deepEqual(flow.dispatch({ type: "CONFIRM" }), [], `quantity ${JSON.stringify(bad)}`);
    assert.equal(flow.state, STATE.AWAITING);
    assert.equal(flow.context.error.kind, "input");
  }
});

test("cancelling never adds, and a late answer after cancelling is ignored", () => {
  const { flow, effects } = run({ type: "CODE", code: "3800082900567" });
  const requestId = effects[0].requestId;
  assert.deepEqual(flow.dispatch({ type: "CANCEL" }), []);
  assert.equal(flow.state, STATE.CANCELLED);
  assert.deepEqual(flow.dispatch({ type: "IDENTIFIED", requestId, product: PRODUCT }), []);
  assert.equal(flow.state, STATE.CANCELLED, "the cancelled lookup does not reopen the sheet");
});

test("an answer to an older request is ignored", () => {
  const { flow, effects } = run({ type: "CODE", code: "111" });
  const first = effects[0].requestId;
  flow.dispatch({ type: "CANCEL" });
  const second = flow.dispatch({ type: "CODE", code: "222" })[0].requestId;
  assert.notEqual(first, second);
  flow.dispatch({ type: "IDENTIFIED", requestId: first, product: PRODUCT });
  assert.equal(flow.state, STATE.IDENTIFYING, "still waiting for the second answer");
  flow.dispatch({ type: "IDENTIFIED", requestId: second, product: { product_id: 5, name: "x" } });
  assert.equal(flow.context.product.product_id, 5);
});

test("scanned codes are ignored while something is pending", () => {
  const identifying = run({ type: "CODE", code: "111" }).flow;
  assert.deepEqual(identifying.dispatch({ type: "CODE", code: "222" }), []);
  assert.equal(identifying.context.code, "111");

  const flow = awaiting();
  assert.deepEqual(flow.dispatch({ type: "CODE", code: "222" }), []);
  assert.equal(flow.state, STATE.AWAITING);
  assert.equal(flow.context.product.product_id, 414458);

  flow.dispatch({ type: "CONFIRM" });
  assert.deepEqual(flow.dispatch({ type: "CODE", code: "222" }), []);
  assert.equal(flow.state, STATE.ADDING);
});

test("an unmapped barcode waits for the person to choose a product", () => {
  const { flow, effects } = run({ type: "CODE", code: "3830000000011" });
  flow.dispatch({ type: "NOT_MAPPED", requestId: effects[0].requestId, code: "3830000000011" });
  assert.equal(flow.state, STATE.UNMAPPED);
  assert.equal(flow.unmappedBarcode, "3830000000011");
  const next = flow.dispatch({ type: "LOOKUP_PRODUCT", productId: 414458, barcode: "3830000000011" });
  assert.equal(flow.state, STATE.IDENTIFYING);
  assert.equal(next[0].by, "product");
  flow.dispatch({ type: "IDENTIFIED", requestId: next[0].requestId, product: PRODUCT });
  assert.equal(flow.state, STATE.AWAITING, "after mapping, still asks how many");
});

test("a failed lookup is shown and not retried by itself", () => {
  const { flow, effects } = run({ type: "CODE", code: "111" });
  const after = flow.dispatch({ type: "IDENTIFY_FAILED", requestId: effects[0].requestId, message: "down" });
  assert.deepEqual(after, []);
  assert.equal(flow.state, STATE.FAILED);
  assert.equal(flow.context.error.message, "down");
  assert.deepEqual(flow.dispatch({ type: "RETRY" }), [], "retrying a lookup means scanning again");
  assert.equal(flow.state, STATE.SCANNING);
});

test("a failed add is not repeated by itself, and a retry asks for confirmation again", () => {
  const flow = awaiting();
  const [add] = flow.dispatch({ type: "CONFIRM" });
  const after = flow.dispatch({ type: "ADD_FAILED", requestId: add.requestId, message: "HTTP 503" });
  assert.deepEqual(after, []);
  assert.equal(flow.state, STATE.FAILED);
  assert.equal(flow.context.product.product_id, 414458, "what was being added is kept");
  const retry = flow.dispatch({ type: "RETRY" });
  assert.deepEqual(retry, [], "RETRY itself never sends anything");
  assert.equal(flow.state, STATE.AWAITING);
  assert.equal(flow.dispatch({ type: "CONFIRM" })[0].type, "add", "only a new confirmation adds");
});

test("a request already sent cannot be cancelled or reset, and its result is shown", () => {
  const flow = awaiting();
  const [add] = flow.dispatch({ type: "CONFIRM" });
  flow.dispatch({ type: "CANCEL" });
  flow.dispatch({ type: "RESET" });
  assert.equal(flow.state, STATE.ADDING);
  flow.dispatch({ type: "ADD_OK", requestId: add.requestId });
  assert.equal(flow.state, STATE.SUCCESS);
});

test("an answer to a different add is ignored", () => {
  const flow = awaiting();
  const [add] = flow.dispatch({ type: "CONFIRM" });
  flow.dispatch({ type: "ADD_OK", requestId: add.requestId + 1 });
  assert.equal(flow.state, STATE.ADDING);
});

test("after success the next scan starts again; the old product is gone", () => {
  const flow = awaiting();
  const [add] = flow.dispatch({ type: "CONFIRM" });
  flow.dispatch({ type: "ADD_OK", requestId: add.requestId });
  const next = flow.dispatch({ type: "CODE", code: "222" });
  assert.equal(next[0].type, "identify");
  assert.equal(flow.context.product, null);
});

test("leaving the scanner drops everything that was waiting", () => {
  const flow = awaiting();
  flow.dispatch({ type: "RESET" });
  assert.equal(flow.state, STATE.IDLE);
  assert.equal(flow.context.product, null);
  assert.equal(flow.sheet, null);
});

test("the sheet and the unmapped barcode are only there in their states", () => {
  const flow = awaiting();
  assert.equal(flow.sheet.product.product_id, 414458);
  assert.equal(flow.sheet.busy, false);
  assert.equal(flow.unmappedBarcode, null);
  flow.dispatch({ type: "CONFIRM" });
  assert.equal(flow.sheet.busy, true);
});

test("quantities accept a comma and reject anything that is not above zero", () => {
  assert.equal(parseQuantity("1,5"), 1.5);
  assert.equal(parseQuantity(" 3 "), 3);
  for (const bad of ["0", "0.0", "-2", "", "x", "1e3", null, undefined]) assert.equal(parseQuantity(bad), null);
});

test("unknown events change nothing", () => {
  const snapshot = initialSnapshot();
  const result = transition(snapshot, { type: "NOPE" });
  assert.equal(result.snapshot, snapshot);
  assert.deepEqual(result.effects, []);
});

/* Exhaustive check: from the start, try every event in every reachable state up to a depth.
 * Whatever the order of events, an `add` effect may only come from CONFIRM given in
 * awaiting_confirmation with a valid quantity and a product, and never more than one add
 * may be in flight. */
test("no sequence of events adds without a confirmation", () => {
  const alphabet = (snapshot) => {
    const id = snapshot.context.requestId;
    const answer = (requestId) => [
      { type: "IDENTIFIED", requestId, product: PRODUCT },
      { type: "NOT_MAPPED", requestId, code: "111" },
      { type: "IDENTIFY_FAILED", requestId, message: "x" },
      { type: "ADD_OK", requestId },
      { type: "ADD_FAILED", requestId, message: "x" },
    ];
    return [
      { type: "START" }, { type: "STOP" }, { type: "CODE", code: "111" }, { type: "CODE", code: "" },
      { type: "LOOKUP_PRODUCT", productId: 414458 }, { type: "LOOKUP_PRODUCT", productId: "x" },
      { type: "SET_QUANTITY", value: "2" }, { type: "SET_QUANTITY", value: "0" },
      { type: "CONFIRM" }, { type: "RETRY" }, { type: "CANCEL" }, { type: "RESET" },
      ...answer(id), ...answer(id + 100),
    ];
  };
  const seen = new Set();
  let frontier = [initialSnapshot()];
  let transitions = 0;
  for (let depth = 0; depth < 7; depth += 1) {
    const next = [];
    for (const snapshot of frontier) {
      for (const event of alphabet(snapshot)) {
        const result = transition(snapshot, event);
        transitions += 1;
        for (const effect of result.effects) {
          if (effect.type === "add") {
            assert.equal(event.type, "CONFIRM", "add came from something other than CONFIRM");
            assert.equal(snapshot.state, STATE.AWAITING);
            assert.ok(snapshot.context.product);
            assert.ok(effect.quantity > 0);
            assert.equal(result.snapshot.state, STATE.ADDING);
          }
        }
        if (result.effects.length) assert.equal(result.effects.length, 1);
        if (result.snapshot.state === STATE.ADDING && snapshot.state !== STATE.ADDING) {
          assert.equal(event.type, "CONFIRM");
        }
        const key = JSON.stringify(result.snapshot);
        if (!seen.has(key)) {
          seen.add(key);
          next.push(result.snapshot);
        }
      }
    }
    frontier = next;
  }
  assert.ok(transitions > 1000, "the search covered many transitions");
});

test("a product that is not in stock is never added, even when confirmed", () => {
  const { flow, effects } = run({ type: "START" }, { type: "CODE", code: "3800082900567" });
  flow.dispatch({ type: "IDENTIFIED", requestId: effects[0].requestId, product: { ...PRODUCT, available: false } });
  const more = flow.dispatch({ type: "CONFIRM" });
  assert.deepEqual(more, [], "no add effect");
  assert.equal(flow.state, STATE.AWAITING);
  assert.equal(flow.context.error.kind, "unavailable");
});

test("a product whose stock is not known can still be confirmed", () => {
  const { flow, effects } = run({ type: "START" }, { type: "CODE", code: "3800082900567" });
  flow.dispatch({ type: "IDENTIFIED", requestId: effects[0].requestId, product: { ...PRODUCT, available: undefined } });
  assert.deepEqual(flow.dispatch({ type: "CONFIRM" }).map((e) => e.type), ["add"]);
});
