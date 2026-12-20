// Shipping details for Google (merchant listing structured data), RyanG Dec 20 2026.
// Built from the same per-box price table checkout uses (prices.json + zones.json), so the price Google
// shows for one of a product is the price checkout charges for that product's box. The daily price
// check saves the result in the shop metafield brdry.google_shipping, and each product's box size in
// the product metafield brdry.ship_box; snippets/meta-tags.liquid adds them to the product's Offer.
import { planBoxes, toPounds } from "../../extensions/shipping-box/src/packing.js";
import { priceKey } from "./shipping.js";

// Manhattan delivery (rate app zones 1-2): $15 per order under $100 below 59th St, $15 per case above.
// Google gets $15, the price of one item either way. Manhattan ZIPs are 10001-10282.
const MANHATTAN = { begin: "10001", end: "10282", rate: 15 };
const MANHATTAN_PREFIXES = new Set(["100", "101", "102"]);

const money = (value) => ({ "@type": "MonetaryAmount", value, currency: "USD" });

export function buildGoogleShipping(table, zones) {
  const ground = table.services.ground.prices;
  const byZone = {};
  for (const [zip3, z] of Object.entries(zones.ground)) {
    if (MANHATTAN_PREFIXES.has(zip3)) continue; // Manhattan entry below covers these ZIPs
    (byZone["z" + z] ||= []).push(zip3);
  }
  const boxes = {};
  for (const key of Object.keys(ground.z2)) {
    const details = [{
      "@type": "OfferShippingDetails",
      shippingLabel: "Same-day delivery in Manhattan",
      shippingRate: money(MANHATTAN.rate),
      shippingDestination: { "@type": "DefinedRegion", addressCountry: "US",
        postalCodeRange: { postalCodeBegin: MANHATTAN.begin, postalCodeEnd: MANHATTAN.end } },
    }];
    for (const zone of Object.keys(byZone).sort()) {
      const price = ground[zone]?.[key];
      if (price == null) continue;
      details.push({
        "@type": "OfferShippingDetails",
        shippingLabel: "UPS Ground",
        shippingRate: money(price),
        shippingDestination: { "@type": "DefinedRegion", addressCountry: "US", postalCodePrefix: byZone[zone].sort() },
      });
    }
    boxes[key] = details;
  }
  return { version: table.version, boxes };
}

// Box price key ("b1", "s6", ...) for one of a product: { title, weight: { value, unit } }.
export function boxKeyFor(variantTitle, weight) {
  const plan = planBoxes([{ key: "x", title: variantTitle, quantity: 1, weightLb: toPounds(weight) }]);
  return plan.boxes.length ? priceKey(plan.boxes[0]) : "b1";
}
// v1
