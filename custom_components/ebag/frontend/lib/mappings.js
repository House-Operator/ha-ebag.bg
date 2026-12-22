/* Searching and describing the barcode mappings. Pure functions. */

export const MAPPING_FILTERS = [
  { value: "all", label: "All barcodes" },
  { value: "several", label: "Products with several barcodes" },
];

const fold = (text) => String(text ?? "").toLocaleLowerCase("bg").replace(/\s+/g, " ").trim();

/* How many barcodes each product has. */
export function countsByProduct(mappings) {
  const counts = new Map();
  for (const m of mappings) counts.set(m.product_id, (counts.get(m.product_id) ?? 0) + 1);
  return counts;
}

/* The mappings to show, sorted by product name and then barcode. Every word of the search
 * must be found in the barcode, the name or the product ID. */
export function visibleMappings(mappings, { query = "", filter = "all" } = {}) {
  const words = fold(query).split(" ").filter(Boolean);
  const counts = countsByProduct(mappings);
  return mappings
    .filter((m) => filter !== "several" || counts.get(m.product_id) > 1)
    .filter((m) => {
      const haystack = fold(`${m.barcode} ${m.name} ${m.product_id}`);
      return words.every((word) => haystack.includes(word));
    })
    .sort((a, b) => fold(a.name).localeCompare(fold(b.name), "bg") || a.barcode.localeCompare(b.barcode));
}

/* Said after a mapping was saved. */
export function mappedMessage(result) {
  const { mapping, replaced, product_barcodes: all } = result;
  const parts = [`Mapped ${mapping.barcode} to ${mapping.name}.`];
  if (replaced) parts.push(`It stood for ${replaced.name} (product ${replaced.product_id}) before.`);
  if (all.length > 1) parts.push(`This product now has ${all.length} barcodes.`);
  return parts.join(" ");
}

/* The question asked when a barcode already belongs to another product. */
export function conflictText(conflict, nameOf = () => null) {
  const { existing, requested } = conflict;
  const wanted = nameOf(requested.product_id) ?? `product ${requested.product_id ?? "?"}`;
  return (
    `${existing.barcode} is already mapped to ${existing.name} (product ${existing.product_id}). ` +
    `Replace that with ${wanted}?`
  );
}
