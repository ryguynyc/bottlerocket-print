// Per-box shipping prices (RyanG, Dec 15-16 2026): checkout packs the cart with the same rules as the
// order's Shipping box card (extensions/shipping-box/src/packing.js) and charges a price per box for
// UPS Ground and UPS 2nd Day Air. Prices are by UPS zone from our ZIP (10011): src/zones.json maps
// each 3-digit ZIP prefix to its zone (built from Shopify's own UPS quotes by scripts/zone-map.mjs),
// and src/prices.json holds each zone's price per box (Shopify Shipping's UPS quote, rounded up to
// the dollar, kept current by the daily price check). Small-item boxes are priced by size because
// UPS bills them by dimensions (about 13 lb and 32 lb).
import { planBoxes } from "../../extensions/shipping-box/src/packing.js";

import TABLE from "./prices.json" with { type: "json" };
import ZONES from "./zones.json" with { type: "json" };

export const PRICE_VERSION = TABLE.version;
const cents = (t) => Object.fromEntries(Object.entries(t).map(([z, row]) => [z, Object.fromEntries(Object.entries(row).map(([k, d]) => [k, Math.round(d * 100)]))]));
// { ground: { z2: { b1: 1200, ... }, ... }, air2: {...} } in cents
export const PRICES = Object.fromEntries(Object.entries(TABLE.services).map(([svc, def]) => [svc, cents(def.prices)]));

const NOT_SERVED = new Set(["AK", "HI", "PR", "VI", "GU", "AS", "MP", "AA", "AE", "AP"]);

// UPS zone (2-8) for a service, or null where we don't ship. A ZIP prefix missing from the map
// gets zone 8 (the dearest) so it is never undercharged.
export function zoneFor(destination = {}, service = "ground") {
  const st = String(destination.province || "").toUpperCase();
  const zip3 = String(destination.postal_code || "").replace(/\D/g, "").slice(0, 3);
  if (!st || NOT_SERVED.has(st)) return null;
  if (service === "ground") return "z" + (ZONES.ground[zip3] || 8);
  // 2nd Day Air only where Shopify offers it (where it beats Ground's transit time).
  return ZONES.air[zip3] ? "z" + ZONES.air[zip3] : null;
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
  const items = itemsFromRate(rate.items);
  if (!items.length) return [];
  const plan = planBoxes(items);
  if (!plan.boxes.length) return [];
  const n = plan.boxes.length;
  const out = [];
  for (const [svc, def] of Object.entries(TABLE.services)) {
    const zone = zoneFor(rate.destination, svc);
    const table = zone && prices[svc]?.[zone];
    if (!table || Object.values(table).some((v) => !(v > 0))) continue;
    const total = plan.boxes.reduce((s, b) => s + table[priceKey(b)], 0);
    out.push({
      service_name: `${def.name}, ${n} ${n === 1 ? "box" : "boxes"}`,
      // Stored on the order's shipping line: service + box count + price table version, so the
      // order card knows which UPS service to buy and can check the order still packs the same.
      service_code: `br_${def.code}_${n}box_v${PRICE_VERSION}`,
      total_price: String(total),
      description: plan.boxes.map((b, i) => `Box ${i + 1}: ${b.name}`).join("; "),
      currency: "USD",
    });
  }
  return out;
}
