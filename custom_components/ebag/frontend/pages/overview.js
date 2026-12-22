/* The overview: the account, and the figures of the cart at a glance. */

import { el } from "../components/dom.js";
import { statCard } from "../components/stat-card.js";
import { formatQuantity } from "../lib/format.js";

export function overviewPage(app) {
  const account = app._account;
  const { lines, items, total } = app._summary(account);
  const history = app._overview.history;
  const avatar = app._avatarUrl();
  const unknown = app._overview.unknown?.length ?? 0;
  const synced = app._syncedAt ? `Last updated ${app._syncedAt.toLocaleString()}` : "Not updated yet";

  const card = el("div", { class: "card" },
    el("div", { class: "row" },
      ...(avatar ? [el("img", { class: "avatar-lg", src: avatar, alt: "" })] : []),
      el("div", { class: "info" },
        el("div", { class: "name", textContent: account.title }),
        el("div", { class: "meta" }, el("span", { class: "dot ok" }), "Connected to eBag · ", synced)
      )
    )
  );
  const stats = el("div", { class: "grid" },
    statCard("Products in the cart", formatQuantity(items), `${lines} lines`),
    statCard("Cart value", `${total} EUR`, "Delivery is not included"),
    statCard(
      "Price history",
      history ? `${history.orders} orders` : "—",
      history ? (history.importing ? "Reading orders…" : `${history.products} products`) : ""
    ),
    statCard("Barcodes", app._overview.mappings.length, unknown ? `${unknown} waiting to be mapped` : "None waiting")
  );
  const shortcuts = el("div", { class: "row" },
    app._button("Open the cart", () => app._showView("cart"), "primary", true),
    app._button("Scan a product", () => app._showView("scanner"), "", true)
  );
  return [card, stats, shortcuts];
}
