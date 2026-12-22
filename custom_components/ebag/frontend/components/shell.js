/* The parts around every page: notices about accounts, the status line, the stale-script
 * banner, the footer. */

import { conflictText } from "../lib/mappings.js";
import { el } from "./dom.js";

export function unavailableCards(app) {
  const states = {
    setup_retry: "waiting to try again",
    setup_error: "setup failed",
    not_loaded: "not loaded",
    migration_error: "needs a migration",
    failed_unload: "could not be unloaded",
  };
  return (app._overview.unavailable ?? []).map((entry) =>
    el("div", { class: "card" },
      el("div", { class: "name", textContent: `${entry.title} is not available: ${states[entry.state] ?? entry.state}` }),
      el("div", { class: "meta", textContent: entry.reason || "No reason was given." }),
      el("div", { class: "hint", textContent: "Home Assistant tries again by itself, and this page checks every 15 seconds." }),
      el("div", { class: "row" }, app._button("Try again now", () => app._retry(entry.entry_id), "primary"))
    )
  );
}

export function statusBar(app) {
  const { text, kind, action } = app._status;
  const bar = el("div", { class: `status ${kind || ""}`, textContent: text });
  if (action) {
    bar.append(
      el("button", {
        type: "button",
        textContent: action.label,
        onclick: () => {
          app._status = null;
          action.run();
        },
      })
    );
  }
  return bar;
}

export function staleBanner(app) {
  const mine = app._scriptVersion();
  const current = app._overview?.assets_version;
  if (!mine || !current || mine === current) return el("div");
  return el("div", { class: "status error" },
    "This page runs an older version of the eBag panel. ",
    el("button", { type: "button", textContent: "Reload", onclick: () => location.reload() })
  );
}

export function footer(app) {
  app._footerEl = el("div", { class: "hint" });
  app._updateFooter();
  return app._footerEl;
}

/* The bar at the top: the title, the account to work with, and the refresh button. */
export function appBar(app) {
  const select = el("select", {
    id: "ebag-account",
    disabled: app._working,
    onchange: (ev) => app._selectAccount(ev.target.value),
  });
  for (const account of app._overview.accounts) {
    select.append(el("option", { value: account.entry_id, textContent: account.title, selected: account.entry_id === app._entryId }));
  }
  const synced = app._syncedAt ? `Updated ${app._syncedAt.toLocaleTimeString()}` : "";
  return el("header", { class: "app-bar" },
    el("h1", { textContent: "eBag" }),
    el("div", { class: "account" },
      el("label", { htmlFor: "ebag-account", textContent: "Account" }),
      select
    ),
    app._button(app._working ? "Working…" : "Refresh", () => app._sync(), "primary"),
    el("span", { class: "hint", role: "status", textContent: synced })
  );
}

/* The sections of the panel. */
export function navTabs(app) {
  const waiting = app._overview.unknown?.length ?? 0;
  const sections = [
    ["overview", "Overview"],
    ["cart", `Cart (${app._account.items.length})`],
    ["scanner", "Scanner"],
    ["barcodes", `Barcodes (${app._overview.mappings.length}${waiting ? ` · ${waiting} to map` : ""})`],
  ];
  const nav = el("nav", { class: "nav", aria: { label: "eBag sections" } });
  for (const [id, label] of sections) {
    const button = app._button(label, () => app._showView(id), "", true);
    if (app._view === id) button.setAttribute("aria-current", "page");
    nav.append(button);
  }
  return nav;
}

/* A barcode that already belongs to another product: nothing has been changed, and the person
 * must say whether to replace it. */
export function conflictCard(app) {
  const conflict = app._conflict;
  if (!conflict) return null;
  return el("section", { class: "card failure", role: "alertdialog", aria: { label: "Barcode already in use" } },
    el("h2", { textContent: "This barcode is already mapped" }),
    el("div", { textContent: conflictText(conflict, (id) => app._productName(id)) }),
    el("div", { class: "hint", textContent: "Nothing has been changed yet." }),
    el("div", { class: "row" },
      app._button("Replace it", () => app._resolveConflict(true), "danger"),
      // The id lets a redraw put the keyboard back on this button.
      Object.assign(app._button("Keep the current one", () => app._resolveConflict(false), "primary", true), {
        id: "ebag-conflict-keep",
      })
    )
  );
}
