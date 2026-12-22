/* Number and money formatting shared by the pages. Pure functions. */

export function roundQuantity(value) {
  return Math.round(value * 1000) / 1000;
}

export function formatQuantity(value) {
  return String(roundQuantity(value));
}


/* Two decimals, as the site shows prices. Accepts a number or a numeric string. */
export function formatMoney(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number.toFixed(2) : "";
}
