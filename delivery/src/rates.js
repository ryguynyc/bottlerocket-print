// Bottlerocket Dry Manhattan delivery rates.
// Pure logic: no network here except the injected geocode() function.
//
// Rules (RyanG, Dec 9 2026):
//   Zone 1  Manhattan up to and including 59th St, river to river, down to the tip:
//           $15 per order, free when the cart is $100 or more.
//   Zone 2  60th St through 125th St: $15 per case, always. A case = 12 items, any mix, rounded up.
//   Anywhere else: ground shipping (Standard / Express), calculated at checkout.
// Dec 11 2026 (RyanG): a Manhattan delivery address sees same-day delivery only, so it is the
// first (and only) option; shipping is for everywhere else. Delivery is dated today (tomorrow
// after the 6 PM cutoff); with no date Shopify printed "Ships next business day".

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

const HOURS = "Mon-Sat 1-8 PM, Sun 12-7 PM.";

// Regular US ground shipping for addresses outside the delivery zones.
// Mirrors the store's former manual rates (Dec 9 2026): Standard $8, free from $70; Express $15.
export const SHIPPING = {
  standardPrice: 800,
  standardFreeFrom: 7000,
  expressPrice: 1500,
  standardDays: [5, 7], // business days
  expressDays: [3, 4],
};

// Dates in New York time, formatted the way Shopify's carrier API expects.
function nyToday(now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now).map((x) => [x.type, x.value]));
  return new Date(Date.UTC(+p.year, +p.month - 1, +p.day));
}
function addDays(d, n, businessOnly) {
  const x = new Date(d);
  let left = n;
  while (left > 0) {
    x.setUTCDate(x.getUTCDate() + 1);
    const wd = x.getUTCDay();
    if (!businessOnly || (wd !== 0 && wd !== 6)) left--;
  }
  return x;
}
const fmt = (d) => `${d.toISOString().slice(0, 10)} 12:00:00 -0500`;

// Same-day delivery date: today, or tomorrow once it's past the cutoff hour in New York.
export const DELIVERY_CUTOFF_HOUR = 18;
function nyHour(now) {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" }).format(now));
}
function deliveryDates(today, now) {
  const d = nyHour(now) >= DELIVERY_CUTOFF_HOUR ? addDays(today, 1, false) : today;
  return { min_delivery_date: fmt(d), max_delivery_date: fmt(d) };
}

export function ratesFor(zone, items, cfg = CONFIG, now = new Date()) {
  const { qty, subtotal } = cartTotals(items);
  if (qty === 0) return [];
  const today = nyToday(now);
  if (zone === 1) {
    const free = subtotal >= cfg.zone1FreeFrom;
    return [{
      service_name: "Same-day delivery in Manhattan",
      service_code: "br_delivery_below_59",
      total_price: String(free ? 0 : cfg.zone1Price),
      description: `59th St and below: free on orders of $100+. Under $100 is $15. Delivered by Bottlerocket ${HOURS}`,
      currency: "USD",
      ...deliveryDates(today, now),
    }];
  }
  if (zone === 2) {
    const cases = Math.ceil(qty / cfg.itemsPerCase);
    return [{
      service_name: "Same-day delivery in Manhattan (59th to 125th St)",
      service_code: "br_delivery_59_125",
      total_price: String(cases * cfg.zone2PerCase),
      description: `59th to 125th St: $15 per case of 12 (${cases} ${cases === 1 ? "case" : "cases"}). Delivered by Bottlerocket ${HOURS}`,
      currency: "USD",
      ...deliveryDates(today, now),
    }];
  }
  return shippingRates(subtotal, today);
}

export function shippingRates(subtotal, today = nyToday()) {
  const s = SHIPPING;
  return [
    {
      service_name: "Standard",
      service_code: "br_standard",
      total_price: String(subtotal >= s.standardFreeFrom ? 0 : s.standardPrice),
      description: "Free on orders of $70+.",
      currency: "USD",
      min_delivery_date: fmt(addDays(today, s.standardDays[0], true)),
      max_delivery_date: fmt(addDays(today, s.standardDays[1], true)),
    },
    {
      service_name: "Express",
      service_code: "br_express",
      total_price: String(s.expressPrice),
      description: "",
      currency: "USD",
      min_delivery_date: fmt(addDays(today, s.expressDays[0], true)),
      max_delivery_date: fmt(addDays(today, s.expressDays[1], true)),
    },
  ];
}

export async function handleRateRequest(body, geocode) {
  const rate = body && body.rate;
  if (!rate) return { rates: [] };
  const country = String(rate.destination?.country || "US").toUpperCase();
  if (country !== "US") return { rates: [] };
  const { zone } = await zoneForDestination(rate.destination, geocode);
  return { rates: ratesFor(zone, rate.items) };
}
