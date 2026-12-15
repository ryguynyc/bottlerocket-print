// Per-box shipping prices (RyanG, Dec 15 2026): checkout packs the cart with the same rules as the
// order's Shipping box card (extensions/shipping-box/src/packing.js) and charges a flat UPS Ground
// price per box, by region. Prices = Shopify Shipping's real UPS Ground label price to the most
// expensive address in the region (Dec 15 2026 quotes), rounded up to the next dollar.
// Small-item boxes are priced by size: UPS bills them by dimensions (about 13 lb and 32 lb).
import { planBoxes } from "../../extensions/shipping-box/src/packing.js";

import TABLE from "./prices.json" with { type: "json" };

// cents, per box (from src/prices.json, kept current by the weekly price check)
export const PRICE_VERSION = TABLE.version;
export const PRICES = Object.fromEntries(
  Object.entries(TABLE.prices).map(([r, t]) => [r, Object.fromEntries(Object.entries(t).map(([k, d]) => [k, Math.round(d * 100)]))]),
);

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

// "3-bottle shipper: 3x Society Neue Brut | Small items box (6): 1x Fever-Tree 4-Pack, 2x Saicho"
export function planText(plan) {
  return plan.boxes.map((b) => `${b.name}: ${b.items.map((i) => `${i.quantity}x ${i.title.replace(/ - .*$/, "")}`).join(", ")}`).join(" | ");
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
    // The plan as charged, so the order card can show it and flag edits (Shopify passes rate
    // metafields through; namespace per the CarrierService docs).
    metafields: [
      { namespace: "carrier_service_metadata", key: "box_plan", type: "single_line_text_field",
        value: planText(plan).slice(0, 250) },
      { namespace: "carrier_service_metadata", key: "price_table", type: "single_line_text_field",
        value: `${PRICE_VERSION} ${region}` },
    ],
  }];
}
