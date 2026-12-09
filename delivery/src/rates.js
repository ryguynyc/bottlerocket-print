// Bottlerocket Dry Manhattan delivery rates.
// Pure logic: no network here except the injected geocode() function.
//
// Rules (RyanG, Dec 9 2026):
//   Zone 1  Manhattan up to and including 59th St, river to river, down to the tip:
//           $15 per order, free when the cart is $100 or more.
//   Zone 2  60th St through 125th St: $15 per case, always. A case = 12 items, any mix, rounded up.
//   Anywhere else: no delivery rate is returned, so the store's normal shipping rates show.

export const CONFIG = {
  zone1Price: 1500, // cents
  zone1FreeFrom: 10000, // cents of cart subtotal
  zone2PerCase: 1500, // cents
  itemsPerCase: 12,
  geocodeTimeoutMs: 2500,
};

// ZIP fallback, used only when the street can't be read from the address and geocoding fails.
// Boundary ZIPs go where most of their addresses are: 10019 and 10022 (mostly below 59th) in zone 1,
// 10065 (E 60s) and 10027 (mostly 116th-125th) in zone 2.
const ZONE2_ZIPS = new Set([
  "10021", "10023", "10024", "10025", "10026", "10027", "10028", "10029",
  "10035", "10065", "10069", "10075", "10115", "10128",
]);
const NO_DELIVERY_ZIPS = new Set([
  "10030", "10031", "10032", "10033", "10034", "10037", "10039", "10040",
  "10044", // Roosevelt Island
]);

const MANHATTAN_ZIP = /^10(0\d\d|1\d\d|2[0-8]\d)$/; // 10000-10289

export function zip5(zip) {
  const m = String(zip || "").match(/\d{5}/);
  return m ? m[0] : "";
}

export function isManhattanZip(zip) {
  return MANHATTAN_ZIP.test(zip5(zip));
}

export function zoneForStreet(n) {
  if (!Number.isFinite(n)) return null;
  if (n <= 59) return 1;
  if (n <= 125) return 2;
  return 0;
}

// Reads the cross street when the address is on a numbered street (e.g. "15 W 72nd St, Apt 4").
// Returns a street number, or null when the address is on an avenue or anything else.
export function streetFromAddress(address1) {
  const a = String(address1 || "").toUpperCase().replace(/[.,#]/g, " ").replace(/\s+/g, " ").trim();
  if (/\bCENTRAL PARK S(OUTH)?\b/.test(a)) return 59;
  if (/\b(MARTIN LUTHER KING|MLK)( JR)?( BLVD| BOULEVARD)?\b/.test(a)) return 125;
  const m = a.match(/^\d+[A-Z]?(?:-\d+)?(?: [A-Z])?\s+(?:E|W|EAST|WEST)\s+(\d{1,3})(?:ST|ND|RD|TH)?\s+(?:ST|STREET)\b/);
  if (m) return Number(m[1]);
  return null;
}

// ---- Geocoded points: which side of 59th / 125th? ----
// Street centerlines traced from NYC Planning GeoSearch points (Dec 9 2026), west to east,
// extended past both rivers. Each line is moved half a block north (toward the next street),
// so anything closer to 59th than to 60th counts as zone 1, and the same for 125th/126th.
const LINE_59 = [
  [-74.03, 40.7833], [-73.992092, 40.771904], [-73.988468, 40.770376], [-73.985838, 40.769157],
  [-73.979788, 40.766678], [-73.97449, 40.76446], [-73.969652, 40.762545], [-73.966357, 40.761261],
  [-73.964283, 40.760155], [-73.961656, 40.759317], [-73.959467, 40.758307], [-73.93, 40.7458],
];
const LINE_125 = [
  [-73.975, 40.8355], [-73.959904, 40.816858], [-73.95884, 40.81581], [-73.958004, 40.814878],
  [-73.952104, 40.810051], [-73.94893, 40.808761], [-73.946264, 40.807637], [-73.942577, 40.807226],
  [-73.94171, 40.80666], [-73.938831, 40.804702], [-73.935624, 40.803368], [-73.93271, 40.80204],
  [-73.90, 40.7883],
];
// Half a block (about 40 m) along the avenues, which run 29 degrees east of north.
const HALF_BLOCK = [0.000229, 0.000317];
const shift = (line) => line.map(([x, y]) => [x + HALF_BLOCK[0], y + HALF_BLOCK[1]]);
const B59 = shift(LINE_59);
const B125 = shift(LINE_125);

function inPolygon([x, y], poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const SOUTH = 40.6; // well below the Battery
const ZONE1_POLY = [...B59, [B59.at(-1)[0], SOUTH], [B59[0][0], SOUTH]];
const ZONE2_POLY = [...B125, ...B59.slice().reverse()];

// Zone for a geocoded Manhattan point (lng, lat).
export function zoneForPoint(lng, lat) {
  if (inPolygon([lng, lat], ZONE1_POLY)) return 1;
  if (inPolygon([lng, lat], ZONE2_POLY)) return 2;
  return 0;
}

export function zoneForZip(zip) {
  const z = zip5(zip);
  if (!isManhattanZip(z) || NO_DELIVERY_ZIPS.has(z)) return 0;
  return ZONE2_ZIPS.has(z) ? 2 : 1;
}

// Decide the zone for a Shopify destination. geocode(text) resolves to
// { lng, lat, borough, housenumber } or null.
export async function zoneForDestination(dest, geocode) {
  if (!dest || String(dest.country || "US").toUpperCase() !== "US") return { zone: 0, how: "country" };
  const zip = zip5(dest.postal_code || dest.zip);
  if (!isManhattanZip(zip)) return { zone: 0, how: "zip" };
  if (NO_DELIVERY_ZIPS.has(zip)) return { zone: 0, how: "zip" };

  const street = streetFromAddress(dest.address1);
  if (street != null) return { zone: zoneForStreet(street), how: "street" };

  if (geocode && dest.address1) {
    try {
      const g = await geocode(`${dest.address1}, Manhattan, NY ${zip}`);
      const house = String(dest.address1).trim().match(/^\d+/)?.[0];
      if (g && g.borough === "Manhattan" && (!house || g.housenumber === house)) {
        return { zone: zoneForPoint(g.lng, g.lat), how: "geocode" };
      }
    } catch {
      // fall through to ZIP
    }
  }
  return { zone: zoneForZip(zip), how: "zip-fallback" };
}

export function cartTotals(items) {
  let qty = 0;
  let subtotal = 0;
  for (const it of items || []) {
    if (it.requires_shipping === false) continue;
    const q = Number(it.quantity) || 0;
    qty += q;
    subtotal += q * (Number(it.price) || 0);
  }
  return { qty, subtotal };
}

const HOURS = "Delivered Mon-Sat 1-8 PM, Sun 12-7 PM.";

export function ratesFor(zone, items, cfg = CONFIG) {
  const { qty, subtotal } = cartTotals(items);
  if (qty === 0) return [];
  if (zone === 1) {
    const free = subtotal >= cfg.zone1FreeFrom;
    return [{
      service_name: free ? "Free Manhattan delivery" : "Manhattan delivery",
      service_code: "br_delivery_below_59",
      total_price: String(free ? 0 : cfg.zone1Price),
      description: `Free on orders of $100+. ${HOURS}`,
      currency: "USD",
    }];
  }
  if (zone === 2) {
    const cases = Math.ceil(qty / cfg.itemsPerCase);
    return [{
      service_name: "Manhattan delivery (59th to 125th)",
      service_code: "br_delivery_59_125",
      total_price: String(cases * cfg.zone2PerCase),
      description: `$15 per case of up to 12 items (${cases} ${cases === 1 ? "case" : "cases"}). ${HOURS}`,
      currency: "USD",
    }];
  }
  return [];
}

export async function handleRateRequest(body, geocode) {
  const rate = body && body.rate;
  if (!rate) return { rates: [] };
  const { zone } = await zoneForDestination(rate.destination, geocode);
  return { rates: ratesFor(zone, rate.items) };
}
