/* The overview: how the account is doing, what needs attention, and the figures at a glance. */

import { el } from "../components/dom.js";
import { statCard } from "../components/stat-card.js";
import { formatQuantity } from "../lib/format.js";
import { attentionItems, connectionState, latestOrderLines, orderCountNotes } from "../lib/overview.js";
import { latestOrderProducts, pastOrdersCard } from "./past-orders.js";
import { spendCard } from "./spend-card.js";

function accountCard(app, account) {
  const avatar = app._avatarUrl();
  const state = connectionState(account.status);
  return el("section", { class: "card", aria: { label: "Account" } },
    el("div", { class: "row" },
      ...(avatar ? [el("img", { class: "avatar-lg", src: avatar, alt: "" })] : []),
      el("div", { class: "info" },
        el("div", { class: "name", textContent: account.title }),
        el("div", { class: "meta", role: state.level === "bad" ? "alert" : "status" },
          el("span", { class: `dot ${state.level}` }),
          state.text
        )
      )
    )
  );
}

function attentionCard(app, account) {
  const items = attentionItems(account, app._overview);
  const list = items.length
    ? el("ul", { class: "plain" },
        ...items.map((item) =>
          el("li", { class: "row" },
            el("span", { class: "info", textContent: item.text }),
            item.view ? app._button(item.action, () => app._showView(item.view), "", true) : ""
          )
        )
      )
    : el("div", { class: "meta", textContent: "Nothing needs your attention." });
  return el("section", { class: "card", aria: { label: "Needs attention" } },
    el("h2", { textContent: "Needs attention" }),
    list
  );
}

function orderCard(app, account) {
  const order = latestOrderLines(account.latest_order);
  const body = order
    ? el("div", {},
        el("div", { class: "name", textContent: order.date }),
        el("div", { class: "meta", textContent: [order.slot, order.total].filter(Boolean).join(" · ") }),
        order.id ? el("div", { class: "meta" }, "Order ", el("span", { class: "code", textContent: order.id })) : "",
        order.delivered ? el("div", { class: "meta", textContent: "Delivered" }) : "",
        order.delivered ? latestOrderProducts(app, account.latest_order.key) : ""
      )
    : el("div", { class: "meta", textContent: "eBag lists no orders for this account yet." });
  return el("section", { class: "card", aria: { label: "Latest order" } },
    el("h2", { textContent: "Latest order" }),
    body
  );
}

function recentCodes(app) {
  const unknown = (app._overview.unknown ?? []).slice(0, 3);
  if (!unknown.length) return "";
  return el("section", { class: "card", aria: { label: "Recently scanned codes" } },
    el("h2", { textContent: "Scanned, not mapped yet" }),
    el("ul", { class: "plain" },
      ...unknown.map((code) =>
        el("li", { class: "row" },
          el("span", { class: "info" },
            el("span", { textContent: code.barcode }),
            el("span", { class: "meta", textContent: ` · ${new Date(code.seen).toLocaleString()}` })
          )
        )
      )
    ),
    app._button("Open the Barcodes page", () => app._showView("barcodes"), "", true)
  );
}

export function overviewPage(app) {
  const account = app._account;
  const { lines, items, total } = app._summary(account);
  const history = app._overview.history;
  const unknown = app._overview.unknown?.length ?? 0;
  const subscription = account.profile?.has_delivery_subscription;

  const stats = el("div", { class: "grid" },
    statCard("Products in the cart", formatQuantity(items), `${lines} lines`),
    statCard("Cart value", `${total} EUR`, "Delivery is not included"),
    statCard("Delivery subscription", subscription === undefined ? "—" : subscription ? "Active" : "None"),
    statCard(
      "Price history",
      history ? `${history.orders} orders` : "—",
      history ? (history.importing ? "Reading orders…" : `${history.products} products`) : ""
    ),
    statCard("Barcodes", app._overview.mappings.length, unknown ? `${unknown} waiting to be mapped` : "None waiting")
  );
  const notes = orderCountNotes(account, history?.walks?.[account.entry_id]);
  const orderNotes = notes
    ? el("div", { class: "hint", role: "note" }, ...notes.map((text) => el("div", { textContent: text })))
    : "";
  const shortcuts = el("div", { class: "row" },
    app._button("Open the cart", () => app._showView("cart"), "primary", true),
    app._button("Scan a product", () => app._showView("cart"), "", true)
  );
  return [accountCard(app, account), attentionCard(app, account), stats, orderNotes, spendCard(app), shortcuts, orderCard(app, account), pastOrdersCard(app), recentCodes(app)];
}
