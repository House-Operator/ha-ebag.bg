/* What the Overview says about an account. Pure functions: the data comes from
 * `ebag/overview`, and nothing here is invented; when a figure is missing it says so. */

const MINUTE = 60 * 1000;

/* How the connection to eBag is doing. `now` is a Date, so the result can be tested. */
export function connectionState(status, now = new Date()) {
  if (!status) return { level: "unknown", text: "No connection information yet" };
  const last = status.last_success ? new Date(status.last_success) : null;
  const when = last ? last.toLocaleString() : null;
  if (!status.ok) {
    return {
      level: "bad",
      text: when
        ? `eBag could not be reached at the last check. Showing what it said at ${when}.`
        : "eBag could not be reached at the last check.",
    };
  }
  const interval = status.interval_seconds ? Math.round(status.interval_seconds / 60) : null;
  const overdue = last && status.interval_seconds && now - last > status.interval_seconds * 1000 * 2 + MINUTE;
  if (overdue) {
    return { level: "bad", text: `Last updated ${when}, which is later than expected.` };
  }
  const every = interval ? ` · checks every ${interval} min` : "";
  return { level: "ok", text: `Connected to eBag · last updated ${when ?? "just now"}${every}` };
}

/* Things the person may want to deal with, each with the page that handles it. */
export function attentionItems(account, overview) {
  const found = [];
  const gone = account.items.filter((item) => item.available === false).length;
  if (gone) {
    found.push({
      key: "unavailable",
      text: gone === 1 ? "1 product in the cart is not available" : `${gone} products in the cart are not available`,
      view: "cart",
      action: "Open the cart",
    });
  }
  const waiting = overview.unknown?.length ?? 0;
  if (waiting) {
    found.push({
      key: "unknown",
      text: waiting === 1 ? "1 scanned code is waiting to be mapped" : `${waiting} scanned codes are waiting to be mapped`,
      view: "barcodes",
      action: "Map them",
    });
  }
  const unseen = account.profile?.unseen_notifications ?? 0;
  if (unseen) {
    found.push({
      key: "notifications",
      text: unseen === 1 ? "1 unread notification on ebag.bg" : `${unseen} unread notifications on ebag.bg`,
    });
  }
  return found;
}

/* A date such as "2026-12-20" shown in the person's own format, without the time zone
 * shifting it by a day. */
export function formatOrderDate(iso) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? "");
  if (!match) return null;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).toLocaleDateString();
}

/* The latest order as lines of text, or null when the site lists no order. */
export function latestOrderLines(order) {
  if (!order) return null;
  return {
    date: formatOrderDate(order.date) ?? "Date not known",
    slot: order.time_slot ?? null,
    total: order.total_eur ? `${order.total_eur} EUR` : null,
    delivered: order.delivered === true,
    id: order.id ?? null,
  };
}

/* Why the number of orders eBag counts for an account is not the number in the price history.
 * `walk` is what the last walk through the account's order list found; null before one. The
 * history counts the delivered orders of every account, so only the account's own parts are
 * named here. Returns lines of text, or null when there is nothing to explain or to say. */
export function orderCountNotes(account, walk) {
  const counted = account?.profile?.order_count;
  if (!walk || !Number.isFinite(counted)) return null;
  const notes = [];
  if (counted > walk.listed) {
    notes.push(`${counted - walk.listed} not in eBag's order list (such as additional orders), so they cannot be read`);
  }
  if (walk.not_delivered) {
    notes.push(`${walk.not_delivered} not delivered (cancelled, or still open)`);
  }
  if (walk.same_key) {
    notes.push(`${walk.same_key} delivered on a day with another order of the same total, counted as one`);
  }
  if (walk.failed) {
    notes.push(`${walk.failed} could not be read yet`);
  }
  const head = `eBag counts ${counted} orders for this account; its list has ${walk.listed}, ${walk.delivered} of them delivered.`;
  return notes.length ? [head, `Not in the history: ${notes.join("; ")}.`] : [head];
}
