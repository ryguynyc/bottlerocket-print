// Per-box shipping prices (RyanG, Dec 15 2026): checkout packs the cart with the same rules as the
// order's Shipping box card (extensions/shipping-box/src/packing.js) and charges a flat UPS Ground
// price per box, by region. Prices = Shopify Shipping's real UPS Ground label price to the most
// expensive address in the region (Dec 15 2026 quotes), rounded up to the next dollar.
// Small-item boxes are priced by size: UPS bills them by dimensions (about 13 lb and 32 lb).
import { planBoxes } from "../../extensions/shipping-box/src/packing.js";

// cents, per box
export const PRICES = {
  northeast: { b1: 1200, b2: 1400, b3: 1600, b6: 2200, b12: 3400, s6: 1600, s24: 2600 },
  middle: { b1: 1500, b2: 1900, b3: 2400, b6: 3600, b12: 5800, s6: 2600, s24: 4200 },
  west: { b1: 1700, b2: 2100, b3: 2600, b6: 4100, b12: 6500, s6: 2800, s24: 5000 },
};

const NORTHEAST = new Set(["ME", "NH", "VT", "MA", "RI", "CT", "NY", "NJ", "PA", "DE", "MD", "DC", "VA", "WV", "NC"]);
const WEST = new Set(["CA", "OR", "WA", "NV", "AZ", "UT", "ID", "MT", "WY", "NM"]);
const NOT_SERVED = new Set(["AK", "HI", "PR", "VI", "GU", "AS", "MP", "AA", "AE", "AP"]);
// El Paso area is UPS zone 8 from New York (same price as Los Angeles).
const WEST_ZIP3 = new Set(["798", "799", "885"]);

export function regionFor(destination = {}) {
  const st = String(destination.province || "").toUpperCase();
  const zip = String(destination.postal_code || "").replace(/\D/g, "").slice(0, 5);
  if (!st || NOT_SERVED.has(st)) return null;
  if (WEST.has(st) || WEST_ZIP3.has(zip.slice(0, 3))) return "west";
  if (NORTHEAST.has(st)) return "northeast";
  return "middle";
}

export function priceKey(box) {
  if (box.kind === "small") return box.holds <= 6 ? "s6" : "s24";
  if (box.holds <= 3) return "b" + box.holds;
  return box.holds <= 6 ? "b6" : "b12";
}

// Shopify carrier-service items: { name, quantity, grams (one unit), requires_shipping, variant_id }.
export function itemsFromRate(items = []) {
  return items
    .filter((it) => it.requires_shipping !== false && Number(it.quantity) > 0)
    .map((it) => ({
      key: String(it.variant_id || it.sku || it.name),
      title: String(it.name || ""),
      quantity: Number(it.quantity),
      weightLb: (Number(it.grams) || 0) / 453.592,
    }));
}

export function shippingRates(rate, prices = PRICES) {
  const region = regionFor(rate.destination);
  if (!region) return [];
  const items = itemsFromRate(rate.items);
  if (!items.length) return [];
  const plan = planBoxes(items);
  if (!plan.boxes.length) return [];
  const table = prices[region];
  const total = plan.boxes.reduce((s, b) => s + table[priceKey(b)], 0);
  const n = plan.boxes.length;
  return [{
    service_name: `UPS Ground, ${n} ${n === 1 ? "box" : "boxes"}`,
    service_code: `br_ground_${n}box`,
    total_price: String(total),
    description: plan.boxes.map((b, i) => `Box ${i + 1}: ${b.name}`).join("; "),
    currency: "USD",
  }];
}
