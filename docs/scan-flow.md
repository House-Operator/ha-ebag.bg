# The scan-to-cart flow

The Scanner page works as an explicit state machine, in
`custom_components/ebag/frontend/lib/scan-flow.js`. The module is pure: it decides the
next state and says what the page must do, and the page (`app.js`) does it.

```
idle ─ scanning ─ identifying ─┬─ awaiting_confirmation ─ adding ─┬─ success
                               ├─ unmapped                        └─ failed
                               └─ failed
cancelled: the person backed out
```

| State | Meaning | What the person sees |
| --- | --- | --- |
| `idle`, `scanning` | nothing pending; a camera may be running | "Nothing is added until you confirm it." |
| `identifying` | a barcode or product ID is being looked up | "Looking the product up…" |
| `unmapped` | the barcode has no product yet | the chooser: pick a product, or *Map later* |
| `awaiting_confirmation` | a product is shown and nothing has been sent | the *How many?* sheet |
| `adding` | the person confirmed; the request is on its way | "Adding to the cart…" |
| `success` | eBag took it | "Added to the cart." |
| `failed` | a lookup or an add failed | the reason, *Try again* / *Scan again*, *Dismiss* |
| `cancelled` | the person cancelled or left the page | "Cancelled. Nothing was added." |

## Rules

These are enforced inside the state machine and checked by tests.

1. **Only a confirmation adds.** The `add` effect comes from `CONFIRM` in
   `awaiting_confirmation`, with a quantity above 0, and from nowhere else. Identifying a
   barcode or product never goes straight to `adding`.
2. **Cancelling never adds.** `CANCEL`, `RESET` (leaving the page, changing account) and
   failures produce no effects.
3. **No retry by itself.** A failed add stays `failed`. *Try again* returns to
   `awaiting_confirmation`, and the person confirms again.
4. **One product at a time.** Scanned codes are ignored while something is being
   identified, waited on or added.
5. **Late answers are ignored.** Every request has an id; an answer to a cancelled or
   replaced request changes nothing.
6. **A sent request cannot be taken back.** `CANCEL` and `RESET` are ignored while
   `adding`; the result is shown when it arrives.
7. **Mapping is separate.** A scan on the Barcodes page, or one that maps a barcode to a
   chosen cart line, never touches the cart.

The `ebag.scan_barcode` action adds immediately, by design, for automations. The panel does
not use it.

## Tests

- `tests/js/scan-flow.test.js`: the transitions, and an exhaustive search over all event
  sequences up to depth 7 that checks rule 1.
- `tests/js/app-flow.test.js`: the real panel in jsdom against a recorded stand-in for
  Home Assistant. It checks which service calls are made: none before confirmation, one
  after, none after a failure until the person confirms again, none after a cancel or a
  late answer.
