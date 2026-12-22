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

// Delivery times, the same ones set in Merchant Center (Dec 21 2026): UPS Ground ships in 0-1 business
// days (Mon-Fri, order by 2 PM New York time) and takes 1-5 days; Manhattan delivery is same day, every
// day, order by 6 PM. Cutoffs carry New York's UTC offset on the day the list is built (the daily price
// check rebuilds it, so daylight saving time is followed).
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"].map((d) => "https://schema.org/" + d);
const EVERY_DAY = [...WEEKDAYS, "https://schema.org/Saturday", "https://schema.org/Sunday"];
const days = (minValue, maxValue) => ({ "@type": "QuantitativeValue", minValue, maxValue, unitCode: "DAY" });

export function newYorkOffset(date = new Date()) {
  const name = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", timeZoneName: "longOffset" })
    .formatToParts(date).find((p) => p.type === "timeZoneName").value; // "GMT-05:00"
  return name === "GMT" ? "+00:00" : name.slice(3);
}

const deliveryTime = (cutoff, businessDays, handling, transit, offset) => ({
  "@type": "ShippingDeliveryTime",
  cutoffTime: `${cutoff}:00${offset}`,
  businessDays: { "@type": "OpeningHoursSpecification", dayOfWeek: businessDays },
  handlingTime: days(...handling),
  transitTime: days(...transit),
});

export function buildGoogleShipping(table, zones, date = new Date()) {
  const offset = newYorkOffset(date);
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
      deliveryTime: deliveryTime("18:00", EVERY_DAY, [0, 0], [0, 0], offset),
    }];
    for (const zone of Object.keys(byZone).sort()) {
      const price = ground[zone]?.[key];
      if (price == null) continue;
      details.push({
        "@type": "OfferShippingDetails",
        shippingLabel: "UPS Ground",
        shippingRate: money(price),
        shippingDestination: { "@type": "DefinedRegion", addressCountry: "US", postalCodePrefix: byZone[zone].sort() },
        deliveryTime: deliveryTime("14:00", WEEKDAYS, [0, 1], [1, 5], offset),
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
