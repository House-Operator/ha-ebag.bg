/* Choosing an order to group the products by. Pure functions. */

/* The order the text names: its number as the site shows it, or its key, in any case. */
export function findOrder(orders, text) {
  const wanted = String(text ?? "").trim().toLocaleLowerCase("bg");
  if (!wanted) return null;
  return orders.find((order) => [order.id, order.key].some((name) => name && name.toLocaleLowerCase("bg") === wanted)) ?? null;
}

/* What the person sees for an order in the list: the day and the total, then its number. */
export function orderLabel(order) {
  return [order.date, order.total ? `${order.total} EUR` : null, order.id].filter(Boolean).join(" · ");
}

/* What is typed in the order box for this order. */
export function orderValue(order) {
  return order.id || order.key;
}

/* The line over the list when an order is chosen: how many of its products have a barcode. */
export function orderSummary(page, order) {
  if (!page || !order) return "";
  if (page.order_found === false) return "That order is not known (yet).";
  const mapped = page.all_total - page.unmapped_total;
  const done = page.all_total && mapped === page.all_total;
  return `${orderLabel(order)}: ${page.all_total} products, ${mapped} with a barcode${done ? ". All mapped." : `, ${page.unmapped_total} to map.`}`;
}
