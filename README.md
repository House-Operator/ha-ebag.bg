<img src="custom_components/ebag/brand/icon.png" alt="eBag" width="96" align="right">

# eBag for Home Assistant

An unofficial, community-made integration by [ogizhelev](https://github.com/ogizhelev)
for [eBag](https://ebag.bg), the Bulgarian online grocery store. It is read-only: it
never places, changes or cancels an order.

[![Open your Home Assistant instance and start setting up the eBag integration.](https://my.home-assistant.io/badges/config_flow_start.svg)](https://my.home-assistant.io/redirect/config_flow_start/?domain=ebag)
[![Open your Home Assistant instance and open this repository in the Home Assistant Community Store.](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=House-Operator&repository=ha-ebag.bg&category=integration)

## Accounts

Add the integration once per eBag account. Each account gets its own device, its own
sign-in session and its own set of entities.

## Entities

| Entity | Description |
| --- | --- |
| Profile picture (image) | The account's photo, or a generic avatar when the account has none |
| Orders | Number of orders placed |
| Latest order date | Shipping date of the most recent order |
| Latest order delivery slot | Delivery slot of that order, e.g. `от 13:00 до 14:00` |
| Latest order total | Amount of that order in EUR |
| Active order | `active` while an order is open (placed, not yet delivered), otherwise `none`. See below |
| Cart items | Number of lines in the cart. The `items` attribute lists each line: product ID, name (Bulgarian and English), weight, quantity, unit price, line total, availability, picture URL and the mapped barcode(s) |
| Cart total | Cart total in EUR |
| Delivery subscription (binary sensor) | On while a delivery subscription is active |
| Unseen notifications | Unread notifications (diagnostic) |

Only what the website's own data shows is implemented. Live delivery tracking is not
supported yet, because its data has not been seen. Data is refreshed every
5 minutes by default (configurable in the options).

## Active order

The **Active order** sensor is `active` while an order is open and `none` otherwise. An
order counts as open while it is not delivered and its delivery day is today or later (or
was yesterday, for late-evening slots). Add-on orders are not counted separately.

Attributes, named as the site names them:

- **Order:** `order_id`, `payment_id` (when different), `status` (`new`, `out_for_delivery`,
  `rejected`, `finished`), `ordered_at`, `items_count`, `other_open_orders`.
- **Progress:** `stage` (`confirmed`, `picking`, `ready_for_transit`, `in_transit`,
  `delivered`, `cancelled`), `headline` (the site's words, e.g. "Подготвяме поръчката ти")
  and `next_step`. `tracking` appears once the site has more to say (courier, delay).
- **Delivery:** `delivery_date`, `delivery_slot`, `delivery_start`, `delivery_end` (the slot
  you chose) and `expected_start`, `expected_end` (the wider window the site shows).
- **Money:** `total_eur`, `paid_eur`, `amount_due_eur`, `savings_eur`, `discount_eur`,
  `voucher_discount_eur`, `tip_eur`.
- **Payment:** `paid`, `payment_status` (`paid`, `unpaid`, `initialized`, `failed`,
  `cancelled`), `payment_method` (e.g. `Apple Pay`), `can_pay`, `pay_button_text`.
- **Changes:** `add_products_until`, `can_add_products`, `can_move_order`.
- **Preferences:** `substitution_choice` (the site's code), `earlier_delivery_requested`,
  `contactless_delivery`, `returns_empty_bags`, `invoice_requested`, `note`.
- **Recipient:** `recipient`, `phone`, `address`.
- **Products:** `products` (id, name, quantity, line total), `products_count`,
  `products_total_eur`, `missing_items` (how many, when the site reports any).

Recipient, phone, address, note, products and tracking are kept out of the recorder.

The codes were read from the site's own page for a new, paid order (Apple Pay). The shape of
the `tracking` data once a courier is assigned, and the codes for `substitution_choice`,
have not been seen. The diagnostics list the names and types (never values) of both pages
under `active_order`.

### Lock screen card

A blueprint shows the open order on a phone's lock screen, as a Live Activity on iPhone or a
Live Update on Android: a bar for the stage (confirmed, being picked, ready, on its way), the
delivery slot and total, and a countdown that the phone runs by itself (to the start of the
slot, then to its end). When the order leaves the list it says "Доставена" and clears itself
after a while. The words are short so that they fit the lock screen; the longer headline and the
cutoff for adding products are attributes of the sensor. It needs the Companion app (iPhone:
iOS 17.2 or later and Home Assistant 2026.7 or later; Android 16 or later).

The integration installs the blueprint itself: after the next start it is under *Settings →
Automations & scenes → Blueprints* as "eBag: Active order on the lock screen". Create an
automation from it, pick your phone(s) and the **Active order** sensor of the account. The card
is refreshed only when the sensor's data changes, which is well within the limit of
notifications a phone accepts per day.

An update of the integration updates the blueprint, as long as it is still the one that was
installed: a copy edited by hand is left alone, and one that was deleted stays deleted. A copy
imported from GitHub into `blueprints/automation/House-Operator` is updated too. The same file is
in [blueprints/automation/ebag/](blueprints/automation/ebag/order_lock_screen.yaml) for import by
URL; the copy under `custom_components/ebag/blueprints` is the one shipped.

## Cart actions

Four actions change the cart of an account. Choose the account in the action's *Account* field.

| Action | Fields |
| --- | --- |
| `ebag.add_to_cart` | `product_id`, `quantity` (default 1) |
| `ebag.set_cart_quantity` | `product_id`, `quantity` |
| `ebag.remove_from_cart` | `product_id` |
| `ebag.clear_cart` | none |

`product_id` is eBag's product number, the same value as in the cart sensor's `items`
attribute. The cart sensor refreshes right after each action.

```yaml
action: ebag.add_to_cart
data:
  device_id: <the eBag account's device ID>
  product_id: 4618
  quantity: 2
```

Adding was checked against a capture of the website. Changing a quantity, removing and
clearing use the requests found in the website's code and have not been run against the
live site.

## Barcode scanning

Scan the barcode of a product with your phone to add it to the cart. eBag's data has no
barcodes, so you tell the integration once which product each barcode stands for; the
mappings are saved in Home Assistant and shared by all eBag accounts.

### The sidebar panel

*eBag cart* appears in the sidebar and controls an account's cart from the phone or a
browser:

- **When eBag is unreachable:** the sidebar entry stays. An account that Home Assistant
  could not set up (for example eBag answered HTTP 503) is shown with the reason and a
  *Try again now* button; the page checks again every 15 seconds and shows the cart as
  soon as the account is back.
- **Account, totals and refresh:** choose the eBag account at the top. It shows the number
  of items and lines and the cart total (delivery is not included). *Refresh from eBag*
  fetches the cart from the site right now instead of waiting for the next poll; the cart
  is also re-read after every change you make there.
- **Find lines in the cart:** a search box (name, English name, product ID or barcode; every
  word must match), a sort (as in the cart, name, line total, biggest price rise) and a
  filter (not available, no barcode, dearer or cheaper than last time) with the number of
  lines each would show. They only change what is listed, never the cart; *Clear cart*
  still empties all of it.
- **Find a product to add:** the same search box also looks for products that are not in the
  cart (from two letters). The products you bought before are listed at once, from the saved
  history; then eBag's own search (the one the website uses) adds what else it finds, so a
  product that was never bought, or a spelling the history does not have, is found too. Each
  result has an *Add* button that opens the *How many?* sheet; nothing is added until you
  confirm there. If eBag's search cannot be reached, the products you bought before are still
  listed, with a note. When a barcode is not mapped, the same search finds the product to map
  it to (*Map to this*). A price that eBag's search shows for a product you bought before is
  also added to its price history.
- **Quantities:** each line has −, +, and a quantity field. Taps are collected, so tapping
  + three times sends one request. Swipe a line to the left to remove all of it; *Undo*
  puts it back. *Remove* does the same, and *Clear cart* empties the cart.
- **Scan:** a barcode that is mapped opens a sheet with the product (picture, price,
  availability, how many are already in the cart) and asks *How many?* before adding it.
  An unknown barcode asks which product it is: pick a line of the cart, or type a product
  ID (for example `414458`); after mapping it, the same sheet opens. *Map later* leaves it
  for the *Barcodes* page.
- **Nothing is added without your confirmation.** The Cart page shows where it is
  (looking up, waiting for your confirmation, adding, added, failed, cancelled). A scan or
  a product ID only shows the product; the cart changes when you press *Add to cart*. A
  failed add is shown with *Try again*, which asks you to confirm again; it is never retried
  by itself. Cancelling, leaving the page and switching account drop whatever was waiting.
  The rules and states are in [docs/scan-flow.md](docs/scan-flow.md).
- **Add by product number or name:** type it in the Cart page's search box (see *Find a product
  to add*); the product is looked up and you choose the quantity.
- **Not in stock ("Скоро в наличност"):** eBag can show a product as available while none is in
  stock; adding it fails with HTTP 400. The panel reads the stock figure, shows *Not in stock
  right now* with the day eBag expects it back, and does not offer *Add to cart* for it. A
  barcode can still be mapped to such a product. If eBag still refuses an add, the failure
  says it usually means the product is out of stock.
- **No longer on eBag:** a product whose page eBag no longer has is marked so (when its page
  is read, when you look it up, or when you search its number). It is shown as *No longer on
  eBag* and its *Add* button is disabled, in the search results and in the list of products from
  your orders. If eBag has it again, a later search clears the mark.
- **Three pages**, chosen in the bar at the top (a column on the left on wide screens):
  *Overview* (whether eBag answered at the last check and when the data is from, what
  needs attention such as unavailable products and unmapped codes, cart value, delivery
  subscription, price history and barcode counts, the latest order, shortcuts),
  *Cart* (the cart lines, the search for products to add and the scanner) and *Barcodes*. The Barcodes
  page has its own scanner that only fills in a form and never touches the cart, a *Map a
  barcode* form (barcode plus product ID or a cart line), the codes *waiting to be mapped*
  (every scanned code without a mapping is remembered, also those scanned through
  `ebag.scan_barcode`; map or dismiss each), the cart lines that have no barcode yet (*Scan
  code*), and everything that is mapped, with pictures, and *Remove*. Switching page stops
  the camera and drops a sheet that was waiting for confirmation, so nothing is added by
  leaving a page.
- **Theme and layout:** the panel takes its colours from the Home Assistant theme (light,
  dark or a custom one) and adapts to phone, tablet and desktop widths.
- **Which script is running:** the line at the bottom of the page shows the panel version and
  how many pictures were shown or failed. If the page runs an older script than the one Home
  Assistant now serves (a cached app, a tab left open) it says so and offers *Reload*.
- **Pictures** are fetched through Home Assistant (from a link it signs for the page, so
  they show whatever proxy sits in front of it). Each picture is fetched from eBag once and
  kept by Home Assistant (until it restarts) and by the page. If one cannot be loaded the
  box shows a red `!` and the cart says why (for example `HTTP 401`); the reason from eBag's
  side is in the Home Assistant log. The account's *Profile picture* entity is shown next to
  the account name; Home Assistant caches it and only fetches it again when eBag's address for
  it changes.

#### Scanning on a phone

- **Home Assistant app:** *Scan with the app* opens the app's own full-screen scanner. It
  handles the camera permission, focus, guidance and light itself, and the panel opens
  it again after each item unless you turn *Open the scanner again* off. The panel only
  offers this when the app reports that it has a scanner.
- **Camera in the page:** *Start camera* (or *Use the page camera*) shows the camera with a
  frame to hold the barcode in and a line saying what to do next. Hold the barcode flat
  inside the frame, 15–25 cm from the lens. The frame flashes green when a code is read,
  and the camera resolution, decoder and last code read are shown. When the picture is
  dark the panel says so. *Light on* switches the phone's light on, and a slider zooms,
  but only where the browser lets web pages do that (Chrome on Android does; browsers on
  iPhone do not, in which case use the app's scanner or *Take photo*, whose camera has a
  flash).
- **One scan, one item:** a camera reads a barcode many times a second, so when a code is
  accepted the panel beeps (and vibrates where the phone can), and reads nothing for
  1.5 seconds; the same code is ignored for 3 seconds. The product sheet also stops the
  scanning until it is closed. The beep needs a tap on the page first (a phone's rule),
  which starting the scanner is.
- **Misread codes:** numeric retail codes (EAN-8, EAN-13, UPC-A, UPC-E, GTIN-14) are checked
  against their check digit in Home Assistant before anything is sent to eBag. A code that
  fails was misread: the panel gives a low beep and asks for another scan, and no request
  is made. Mapping such a code by hand or with an action is refused too. Other codes (text,
  QR codes, other lengths) have no check digit and are accepted.
- **Take photo** opens the phone's own camera and reads the picture. It also works without
  an `https` address.
- Typing a code works too, as does a USB or Bluetooth barcode scanner.

The page camera is only available over a secure connection, so open Home Assistant through
its `https` address (Home Assistant Cloud, or your own certificate). iOS has no built-in
barcode detector for web pages, so the panel bundles the
[ZXing](https://github.com/zxing-js/library) decoder (Apache-2.0); where the browser has a
detector (Android Chrome) that is used first.

#### After an update

The panel's script is requested with a fingerprint of its files in the address, so a browser
or the app loads the new script as soon as it changes. Restart Home Assistant after
updating, then close and reopen the app or reload the page. If the panel still shows old
screens (for example no totals), clear the app's cache: in the Home Assistant app on iOS,
*Settings → Companion App → Debugging → Reset frontend cache*, or on Android *Settings →
Companion app → Troubleshooting → Reset frontend cache*.

### Order history and price history

eBag's delivered orders are read into a product database and a price history, so the cart
can say whether a product is dearer or cheaper than the last time you bought it. The current
price always comes from eBag; the history is only what it is compared with.

- **Reading the orders:** the first time, every page of the order list is read, one order
  at a time with a short pause (about 160 orders take a few minutes; it runs in the
  background and continues where it stopped after a restart). After that only new delivered
  orders are read, as soon as the account's next refresh sees them. The action
  `ebag.import_orders` reads them now (`full` goes through every page again). Orders before
  the euro are converted back from the lev they were paid in, at the fixed rate, so old and
  new prices compare.
- **What is kept**, in Home Assistant's storage (`.storage/ebag.history`): for each product
  its name, picture, how often and how much of it you bought, and the first and last order;
  and the price of one unit in each order, plus the price each cart showed when it changed.
- **The price of one unit:** the site sends what a line cost in total and how much of the
  product it was (for fruit and vegetables the weight picked, such as 0.954 kg). The unit
  price is the line's price in the currency it was paid in (lev before 2026, euro since)
  divided by the quantity **and rounded to the cent**, as the shop's price per kg is a
  price in cents. Lev prices are then converted to euro at the fixed rate 1.95583. Without
  that rounding the same shop price comes out a little different on every weight (bananas at
  2.79 лв would be 1.4265, 1.4274, 1.4282 EUR) and tiny differences make the chart go up and
  down. Very small weights stay inexact (0.3 kg at 2.79 лв is paid as 0.84 лв), as the site
  rounds the line itself. Prices are shown with two decimals.
- **After an update that changes how prices are worked out,** every order is read again once
  (in the background, one order at a time, like the first import) and its prices replace the
  ones saved from it, so the history is corrected without deleting anything. Until an order
  has been read again its old prices stay.
- **Why the count differs from the sensor:** the *Orders* sensor is the number eBag keeps for
  the account (every order, including cancelled and still open ones), while the history counts
  the delivered orders of **all** accounts. After every walk through the whole order list, the
  Overview says how the account's number adds up: how many orders the list has, how many were
  delivered, how many were not (cancelled, or still open), how many orders on one day with the
  same total were counted as one, and how many could not be read. The action
  `ebag.import_orders` returns the same figures as `order_lists`, per account.
- **One entry per product:** a product bought in many orders is kept once (keyed by its
  product ID), with how many orders it was in and the price of every one. Each product's page
  is read once too, for its description (ingredients, storage) and category, and its picture
  is saved to disk (`.storage/ebag_images`), so the panel shows it without asking eBag again.
  This runs in the background after the orders, the most bought products first, and
  continues where it stopped; a product the site no longer has is not asked for again. The
  response of `ebag.import_orders` counts the product pages and pictures too.
- **Checking a price:** the action `ebag.explain_price` (product ID and delivery date, as
  shown in the price list) reads the orders of that day again and returns the product's line
  exactly as the site sent it (quantity, price in lev and in euro, the order's totals) with how
  the price of one unit was worked out. For an order before 2026 that is the lev price divided
  by the fixed rate 1.95583 and by the quantity; since 2026 it is the euro price divided by
  the quantity. Nothing is changed or stored.
- **Price history chart:** hover a product's picture (a mouse), or tap it (a phone or tablet),
  or press Enter on it, in the cart, the *How many?* sheet, the Barcodes lists. A popover (or,
  after a click or tap, a dialog) shows a line of the price over time. It uses every price
  known for the product, from the orders of all accounts and the prices seen at eBag. The line
  is **red where the price rose** and **green where it fell**; rises and falls also have their
  own shapes (▲ ▼) and words, so colour is not the only sign. Move the pointer or finger
  along the line, or use the arrow keys, to read each price; *All prices as a list* has them
  all with the change from the one before. The dialog can be made **larger with the mouse**
  (drag its bottom-right corner) or with the *Bigger* / *Smaller* button, which is also the way
  on a phone or tablet; the size is kept in the browser for the next time. The chart is drawn again at the size of
  the dialog, so a larger dialog gives a larger chart (not an enlarged small one), with more
  dates on the bottom axis and more price lines. The chart also follows how many prices
  there are: with a few (up to 8, when they have room) each price is written beside its
  marker and the dates of those prices are on the axis; with many, the markers and the line
  get thinner and only the first, last, lowest and highest prices keep a marker, until the
  dialog is large enough for all of them.
- **Mapping what you bought:** the panel's *Barcodes* page lists these products, each once,
  without a barcode first, with search (name, product ID, barcode), the prices paid and the
  description. Type a barcode or tap *Scan code* for a product to map it; nothing is mapped
  unless you do.
- **Per unit, never per line:** every price comparison is of one unit (one pack, or one kg for a
  weighed product), however many are in the cart: 3 of a product at the same price are *the same
  price as last time*, not three times dearer. A cart line's unit price is the product's own
  price in the line; when that is missing it is the line's price divided by its quantity. Earlier
  versions noted the price of the whole line as a price "seen" for lines of more than one; the
  first time the history is loaded by this version, such prices (a whole multiple, 2 to 20
  times, of the price next to them, followed by the price going back to it) are removed. Prices
  paid in orders are never removed.
- **Higher or lower:** each cart line (and the product sheet) compares the current unit price
  with the one paid in the last order that had the product, in cents: *▲ 0.20 EUR dearer than
  last time (1.79 EUR on 2026-12-10)*, *▼ cheaper*, or *same price*. Hovering shows the lowest
  and highest price known. The cart sensor has the same data as `price_trend` on every line.
- `ebag.price_history` (product ID) returns the product, the last price paid and every price
  recorded, for dashboards and automations.
- The history is shared by all accounts, so a product bought through one account is
  compared with what any account paid for it.

### Spending

The panel's **Overview** has a **Spending** card (with a coin as its picture) that adds up what
the delivered orders cost: this month so far, the previous month (and how it compares with the
month before), the same month last year, the last 12 months with the monthly average, and the
year so far.

- **How it is counted:** by the month an order was *delivered*, and each order is what was paid
  for it, with delivery and discounts (the order's final amount), in euro. The orders of every
  account are added together, as the history does not keep which account an order was made with.
  Two delivered orders of one day with the same total are one order in the history, so they count
  once (the Overview says when that happens). An average covers only the months since your first
  order, so a short history is not divided by twelve.
- **The graph:** *Show the graph per month* opens the same popup as the price history: a bar for
  each month, starting at zero, the last 12 months or all of them. The month that is not over has
  a lighter bar. Move the pointer or a finger along the bars, or use the arrow keys, to read each
  month (its total, orders and the change from the month before); *All months as a list* has the
  same figures as a table. The popup can be made *Bigger* or dragged larger, as for prices, and the
  graph is drawn again at that size.
- The websocket command behind it is `ebag/spend`.

### Past orders and ordering again

The panel's **Overview** shows the **latest order** with its number (the one eBag shows for the
order) and every product in it with what was paid. Under it, **Order again** has a drop-down of
all the orders that were read.

- **Choosing an order** lists its products, each with the quantity, the price of one unit and
  what the line cost, and the total of the products. The order's own total can be higher or
  lower (delivery, discounts); then both are shown.
- **Check today's prices** asks eBag about each product of the order (one request per product,
  a few at a time) and shows, beside what was paid, today's price and whether it is dearer or
  cheaper (▲ ▼ ● and words, as well as colour). The comparison is like for like: today's price of
  the quantity that was bought. The totals compare only the products that can be bought today.
- **Products that cannot be bought** are told apart and left out of that comparison, with what
  they cost then: *No longer on eBag* (the product's page is gone) and *Not in stock now* (with
  the day it is expected, when eBag says). A product that could not be asked about (eBag did not
  answer) says so too.
- **Reorder** asks first ("Add 8 products to the cart?"). Then each product is looked up again,
  and only those that can be bought are added; the answer lists what was added and what was not
  and why. A product sold by weight (bought as 0.665 kg) goes in as the next whole unit (1). One
  product that fails does not stop the others. The panel then reads the cart again. Products
  already in the cart are added to, not replaced: **check the quantities in the Cart page**.
- The prices paid per product are kept from this version on, so after an update every order is
  read again once in the background (like the first import); an order appears in the drop-down
  when it has been read again. Orders that are not delivered yet are not listed.
- The panel commands behind it are `ebag/order` (an order's products, optionally with today's
  prices) and `ebag/reorder`.

### Receiving an order

On the *Barcodes* page, *Products from your orders* has an order box: type an order number as
eBag shows it (for example `718A1BAFC21FA921`) or choose one from the list (day, total and
number). The list then shows only the products of that order, all of them whether or not they
have a barcode yet, how many of each were in it, and how many of them still need a barcode;
scan or type each product's barcode there to map exactly those products. Orders read before
this existed are read once more in the background to keep which products they had (without
counting their prices twice); until then they are not in the list.

### Managing mappings

*Settings → Devices & services → eBag → Configure* offers *Map a barcode to a product*
(pick a cart line or type a product ID), and *Remove mapped barcodes*. The page also lists
what is mapped. The same can be done with the panel's *Barcodes* page and with actions:

| Action | Fields |
| --- | --- |
| `ebag.map_barcode` | `barcode`, `product_id` (checked against the site; returns the product name), `replace` (default on: remaps a barcode that belongs to another product; off: stops with an error instead) |
| `ebag.unmap_barcode` | `barcode` |
| `ebag.scan_barcode` | account (device), `barcode`, `quantity` (default 1): adds the mapped product to the cart without asking (for automations and shortcuts) |

`ebag.scan_barcode` returns `status: added`, `unknown`, `invalid` (the check digit is wrong:
a misread; nothing happens) or `duplicate` (the same barcode was scanned for the same account
within 2 seconds, so it was not added again). An unknown barcode is also kept
(the 50 most recent) on the panel's Barcodes page, and fires the `ebag_unknown_barcode` event (`barcode`, `entry_ids`), so an automation
can notify you. A 12-digit UPC-A code and the same code as 13-digit EAN-13 are treated as
one barcode.

On the panel's *Barcodes* page:

- **A barcode is never taken from another product unasked.** If the code you map (or scan, or
  correct) already belongs to a different product, nothing changes and the panel asks:
  *"3800… is already mapped to X. Replace that with Y?"* with *Replace it* or *Keep the
  current one*. Mapping the same product again is not a conflict. A product may have several
  barcodes (different packs); the panel says so when it now has more than one.
- **Edit** a mapping to point its barcode at another product, or to correct a mistyped code;
  only what you changed is sent. **Remove** asks *Remove it?* first.
- **Search and filter** the mapped barcodes (barcode, name or product ID; or only products with
  several barcodes).
- The action `ebag.map_barcode` keeps replacing by default so existing automations work; set
  `replace: false` to make it stop instead.

## Installation

1. Add the repository to [HACS](https://hacs.xyz) as a custom repository of type
   *Integration* (or use the second button above), install **eBag**, and restart Home
   Assistant. Without HACS, copy `custom_components/ebag` into your Home Assistant
   `custom_components` folder.
2. Use the first button above, or go to *Settings → Devices & services → Add
   integration → eBag*. The button only works once the integration is installed.

## Releases

Releases are cut by [`auto-release.yml`](.github/workflows/auto-release.yml) when a pull
request is merged to `main`; nobody tags by hand. The version comes from the pull request
title (Conventional Commits), looked at for every change since the last release:

| Title | Release |
|---|---|
| `feat: …` | minor (0.1.0 → 0.2.0) |
| `fix: …`, `perf: …`, `revert: …`, `security: …` | patch (0.1.0 → 0.1.1) |
| `feat!: …`, or a `BREAKING CHANGE:` line in the description | major (below 1.0.0 the minor moves instead; going to 1.0.0 is a decision for a person) |
| `ci:`, `chore:`, `docs:`, `test:`, `build:`, `refactor:`, `style:`, `deps:` | none |

The highest one wins, and nothing is released when nothing releasable landed. The version
is the git tag; the `version` in `manifest.json` in the repository stays as it is, and the
`ebag.zip` attached to the release has the real one written into it (that is what HACS
installs). Release notes are generated from the pull request titles.
The **PR title** check tells when a title does not follow the format.

## Signing in

Enter the email and password of your eBag account. If the account uses two-factor
authentication, also enter its secret key (see below).

The password and the secret key are stored in Home Assistant's configuration storage,
like the credentials of other integrations, so the integration can sign in again when
the website's session expires. Use an account you are comfortable storing this way, and
protect your Home Assistant backups.

Only email and password sign-in is supported. An account that is used only through
Google, Facebook or Apple may have no password; set one on the eBag website first.

### Two-factor authentication

Home Assistant generates the one-time codes itself, so it needs the **secret key**, not
a code. This is the key you can display when setting up an authenticator app, usually
offered as an alternative to scanning the QR code ("can't scan the QR code?"). Paste it
as shown, with or without spaces. You can also paste the full `otpauth://` link behind
the QR code.

The secret is only displayed while two-factor authentication is being set up. If you
did not save it, turn two-factor authentication off and on again on the eBag website,
and add the new key to your authenticator app as well as to Home Assistant.

The codes are the standard kind: six digits, renewed every 30 seconds. The system clock
of Home Assistant must be correct.

### Changing the password or secret

If eBag rejects the stored credentials, Home Assistant asks you to re-authenticate. You
can also open the integration, choose *Configure*, and enter a new password and/or
secret key there. They must belong to the same eBag account.

## Development

```
python -m venv .venv && .venv/bin/pip install -r requirements_test.txt
.venv/bin/pytest --ignore=tests/e2e --cov=custom_components/ebag   # fails under 90% coverage
.venv/bin/pytest tests/e2e                                          # the whole account lifecycle
.venv/bin/ruff check . && .venv/bin/ruff format --check .
```

The client in `custom_components/ebag/api/` has no Home Assistant dependency apart from
`aiohttp`. Its tests run against a small fake of the website.

The panel (`custom_components/ebag/frontend/`) is plain JavaScript in native ES modules,
with no build step. `ebag-scanner.js` is the entry and only registers the element;
`app.js` holds the state and the camera, scanner and cart logic; `pages/` has one module
per page, `components/` the shared pieces (`el()`, shell, stat card, swipe row, price
trend), `lib/` the pure helpers (formatting, constants, the barcode decoder) and
`styles.js` the design tokens and layout. Colours come from Home Assistant theme variables.
Home Assistant serves the folder with `Cache-Control: no-cache`, and the address of the
entry script carries a fingerprint of every file in it. Checks (Node 24):

```
npm ci
npm run lint
npm run test:coverage                   # jsdom, fails under 90% of lines
npx playwright install chromium         # once
npm run test:e2e                        # the panel in a real browser
```

### The test ladder

| Layer | Where | What it covers |
|---|---|---|
| Unit and integration | `tests/*.py`, `tests/js/*.test.js` | the API client against a fake website, the config flow, the coordinator, entities and services in the Home Assistant test harness; the panel's modules and the real panel in jsdom |
| Compatibility | `compat (node 22)` in CI, `canary.yml` weekly | the panel on the older LTS Node; everything on the newest dependencies, with an issue while it is red. Python is 3.14 only because Home Assistant dictates it |
| End to end | `tests/e2e/`, `tests/browser/` | an account from the first sign-in to removal over real HTTP; the panel in Chromium: quantities, swipe to remove, a scanned barcode that adds nothing until confirmed |

CI runs each layer as its own job and `ci` is green only when all pass. Not covered: the
camera itself (no camera in CI; frames are fed to the decoder by tests) and ZXing's own
decoding (a minified third-party file).

`docs/frontend-audit.md` describes the panel as it was before the redesign.

## Disclaimer

Not affiliated with or endorsed by eBag. The eBag name and logo belong to their owner and
are used here only to identify the service this integration works with. The endpoints
used are undocumented and may change without notice.
