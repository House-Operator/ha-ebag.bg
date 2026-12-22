# Frontend audit

State of the eBag panel at `main` (after PR #17), written before the redesign. It is
the Phase 0 deliverable of the frontend redesign plan. Everything here was read from
the code or checked against it; where something was not verified it says so.

## 1. Inventory

| File | Lines | Role |
| --- | ---: | --- |
| `custom_components/ebag/frontend/ebag-scanner.js` | 1794 | The whole panel: one custom element, the barcode decoder, all styles |
| `custom_components/ebag/frontend/zxing.min.js` | 1 (minified, ~400 KB) | Vendored `@zxing/library` 0.21.3 (Apache-2.0), loaded on demand |
| `custom_components/ebag/frontend/zxing.LICENSE` | | Its licence |
| `custom_components/ebag/panel.py` | 364 | Panel registration, static files, picture view, websocket commands |
| `custom_components/ebag/cart_view.py` | 40 | Cart as plain data (sensor attribute and panel) |
| `custom_components/ebag/barcodes.py` | 239 | Barcode storage, check digit, unknown scans |
| `custom_components/ebag/history.py`, `order_import.py` | 323, 148 | Product database, price history, order import |
| `custom_components/ebag/services.py` | 327 | Actions |

There is no `package.json`, bundler, linter or test runner for the frontend. The JS is
checked only with `node --check` by hand; there are no JS tests in the repository (the
stub-DOM scripts used during development lived in `/tmp`). CI (`validate.yml`) runs
hassfest, HACS validation, `ruff` and `pytest`; nothing touches the JS.

## 2. Framework and build

- Vanilla JavaScript, one ES-module-style script (no `import`/`export`), no framework,
  no build step, no TypeScript, no dependencies except the vendored ZXing.
- One custom element, `ebag-scanner`, in a shadow root. The whole page is rebuilt with
  `replaceChildren` on every `_render()`; only the running `<video>` element is carried
  over. Styles are one template string (`STYLE`).
- Home Assistant passes `hass`, `narrow`, `route`, `panel`. Only `hass` is used.
- Colours already use HA variables (`--primary-color`, `--card-background-color`,
  `--primary-text-color`, `--secondary-text-color`, `--divider-color`,
  `--error-color`, `--success-color`) with fallbacks, so light/dark themes work today.
  The only literals are the scanner overlay colours (black/white on the video).

## 3. Panel registration and serving

- `panel_custom.async_register_panel` in `panel.py`: path `ebag-scanner`, sidebar title
  "eBag cart", icon `mdi:barcode-scan`, `require_admin=False`, `embed_iframe=False`, module
  `/ebag_static/ebag-scanner.js?v=<fingerprint>`.
- The fingerprint is a 12-character SHA-256 of `frontend/*.js` (top level only). It
  changes with the files, which is what makes browsers and the iOS app load a new
  script. The page compares its own `?v=` with the one the server registered
  (`assets_version` in `ebag/overview`) and offers *Reload* when they differ.
- `/ebag_static/` is `StaticPathConfig(..., cache_headers=False)`: no `Cache-Control`
  header, only `ETag`/`Last-Modified`. **Consequence for a split frontend:** only the entry
  script carries `?v=`. A module imported by it (`import "./x.js"`) has no version in its
  address and would be cached by heuristic freshness, so a multi-file frontend needs
  either every file served with `Cache-Control: no-cache` or the version passed down.
- The panel is registered when an account is set up, before eBag is contacted, and removed
  with the last account.

## 4. Home Assistant entities and actions

Per account (device): sensors `order_count`, `latest_order_date`, `latest_order_slot`,
`latest_order_total`, `cart_items` (attribute `items`: the lines with `price_trend`,
barcodes, picture ids), `cart_total`, `unseen_notifications`; binary sensor
`delivery_subscription`; image `profile_picture`.

Actions (domain `ebag`): `add_to_cart`, `set_cart_quantity`, `remove_from_cart`,
`clear_cart` (target an account by `device_id`); `scan_barcode` (adds a mapped product
at once, for automations and shortcuts, `invalid`/`unknown`/`duplicate` otherwise);
`map_barcode`, `unmap_barcode`; `import_orders`, `price_history`.

The panel **does not subscribe to entities**. It reads everything from one websocket
command and calls actions through `call_service` over the websocket.

Websocket commands (`panel.py`): `ebag/overview` (accounts with cart lines, accounts
that are not loaded, mappings, unknown scans, history summary, assets version),
`ebag/refresh` (fetch the cart now), `ebag/retry` (reload an account), `ebag/product`
(look a product up on the site, with its price trend), `ebag/lookup_barcode`
(normalise, check digit, mapping; notes unknown codes), `ebag/forget_unknown`.
HTTP: `/api/ebag/image/{image_id}` (authenticated; signed links via `auth/sign_path`).

## 5. The scanner

- Native app scanner (HA Companion `bar_code/scan`, results through `externalBus`),
  page camera (`getUserMedia`), photo capture, manual entry.
- `Decoder`: `BarcodeDetector` where present, else ZXing, with crop-band / upscale / tilt
  "plans" (live and photo); brightness estimate for the "too dark" hint; torch and zoom
  through track constraints (not available in iOS browsers).
- Duplicate-scan protection: `READ_PAUSE_MS` (1.5 s after any accepted read),
  `SAME_CODE_PAUSE_MS` (3 s for the same code), a `_busy` flag claimed before the first
  `await`; beep and vibration on accept, a lower beep for a misread.
- Check digit is validated in Python (`ebag/lookup_barcode`) before anything goes to eBag.
- There is no explicit state machine: the lifecycle is implicit in `_busy`, `_add`
  (the "how many?" sheet), `_unknown`, `_pendingMap`, `_working`, `_nativeOpen`,
  `_stream`.

## 6. Barcode storage

`BarcodeStore` (`.storage/ebag.barcodes`, version 1): `mappings` (barcode, product id,
name, image id) and `unknown` (barcode, last seen, count; 50 most recent). Shared by all
accounts. UPC-A is stored as EAN-13. Mapping validates the product on the site first.
The options flow can also add/remove mappings.

## 7. Product lookup and cart operations

- Product lookup: `ebag/product` → `EbagClient.async_get_product` (`/products/{id}/json`,
  public). There is **no product search** yet; products are found only by id.
- Cart operations from the panel: `add_to_cart` (after the "How many?" sheet, or Undo),
  `set_cart_quantity` (debounced 700 ms after +/−/typing), `remove_from_cart` (button or
  swipe, with Undo), `clear_cart` (with `window.confirm`). After each, the cart is fetched
  again from eBag.

## 8. Safety audit against the plan (what already holds)

| Requirement | Today |
| --- | --- |
| Detecting a barcode never changes the cart | Holds: `_onCode` → `_handleCode` only looks up |
| Identifying a product never changes the cart | Holds: it opens the sheet (`_openAdd`) |
| Saving a mapping never changes the cart | Holds: `_map` only maps; `_mapAndAdd` maps and then opens the sheet |
| Only explicit confirmation adds a scanned product | Holds in the panel: only `_confirmAdd` (the *Add to cart* button) adds. Not in the `ebag.scan_barcode` **action**, which adds at once by design (automations); the panel never calls it |
| Cancel/dismiss never changes the cart | Holds: `_closeAdd` only closes |
| Double confirmation | Mostly holds: `_confirmAdd` clears `_add` and re-renders synchronously, so a second click hits a new DOM. Not covered by a test |
| No automatic retry of a failed operation | Holds: there is no retry code |
| Switching account never runs a pending operation on the other | Holds for the sheet and status (cleared on switch), but pending +/− edits are dropped silently (`_pendingQty.clear()`), and `_cartAction` resolves the account at call time |
| New confirmation for every scanned product | Holds, but after a confirmed add `_resumeScanning` can reopen the native scanner |

Gaps: the lifecycle is not explicit, nothing proves the above with a test, and cart
changes other than scan-add (+/−, remove, swipe, clear, Undo) are immediate user actions
without a confirmation step (swipe-remove has Undo; clear has `confirm()`).

## 9. Gaps against the redesign plan

| Plan section | Today |
| --- | --- |
| Five sections with shared navigation | Two tabs (Cart, Barcodes); no Overview, no Orders, scanner is a card on the Cart tab |
| Overview: connection status, last sync, latest order, subscription, recent activity | Account select and cart totals only. The overview command has no orders, no subscription, no last-update time; there is no activity log |
| Cart: search, sort, filter, group by category | None. Cart JSON carries no category (item keys: `available`, `price_eur`, `product{id, main_image_id, name, name_en, unit_weight_text}`); categories exist on the public product JSON and in the site's search index, not in the cart |
| Scanner as its own page, explicit state machine | Card on the Cart page; implicit state |
| Unknown barcode: search for a product | Only a product id or a cart line. No search |
| Barcode management: edit, search, filter, duplicates | List, add, remove, unknown list. No edit, search, filter; mapping a code that is already mapped silently replaces it |
| Orders | Not in the panel. Data available: the first page (20) of the order list per account (`date`, `time slot`, `total`, `status`) in the coordinator; order lines only through `async_get_order_detail` (live request) |
| Reusable components, data layer, tests | One class; no tests for the JS |
| Accessibility | Not designed for: no ARIA live region for status, no dialog semantics for the sheet, no focus management, no `prefers-reduced-motion` handling |
| Skeletons, empty and error states | Plain text only |

## 10. Reusable pieces

Worth keeping (move, don't rewrite): `Decoder` and the scan plans; the native-bridge hook
(`_hookBus`/`_openNative`); the picture pipeline (`_signImage`, retry, probe); the swipe
row (touch events); the debounced quantity logic; `formatQuantity`/`roundQuantity`;
`_trendLine`; `_scriptVersion`/stale-script banner. Backend commands are reusable as
they are.

## 11. Technical debt

1. One 1800-line class mixes data access, scanner lifecycle, rendering and styles.
2. Full re-render on every change: inputs lose focus unless their draft is mirrored in
   state (done by hand for several), the swipe and scroll position can reset.
3. No JS tests or linter; verification is stub-DOM scripts outside the repository.
4. Hand-built DOM through `_el(...)`; no templating, no escaping layer (text is always
   set through `textContent`, which is safe, but easy to get wrong).
5. Static files are served without `Cache-Control`, which blocks splitting the script
   into modules without a stale-cache risk (see §3).
6. State is spread over ~35 fields on the element.
7. English-only strings embedded in the code; no translation layer.
8. Pending quantity edits are dropped without notice when the account changes.

## 12. Decisions this audit recommends for Phase 1

- **Keep vanilla web components, no framework, no bundler.** Split into native ES modules
  (`lib/` for pure logic, `components/`, `pages/`), loaded from one entry. No new runtime
  dependency.
- **Serve the files with `Cache-Control: no-cache`** (revalidate with `ETag`) through a small
  view instead of the static path, and extend the fingerprint to every `.js` under
  `frontend/`. This removes the stale-module risk of a multi-file frontend.
- **Test the logic with Node's built-in test runner** (`node --test`, no packages): pure
  modules (barcode formatting, price/trend formatting, filtering and sorting, the scanner
  state machine, the confirmation guard). Add it to CI next to `pytest`.
- **Scanner state machine as a pure module** with an explicit transition table, so "no
  path from *Identifying* to *Adding to cart* except through *Awaiting confirmation*"
  is a test, not a convention.
- **Backend additions come with the phase that needs them**, not up front: `ebag/orders`
  and `ebag/order` (Phase 6), overview extras such as last update, subscription and
  latest order (Phase 2), product search (own PR, planned earlier).
- **Categories for grouping the cart** need data the cart does not carry; decide in Phase 3
  whether to fetch them once per product from the public product endpoint and cache them,
  or to leave grouping out.
