// Days with no pickup and no Manhattan delivery (RyanG, Dec 23 2026). To add a day, put it in
// closures.json; the crons in .github/workflows/pickup-closures.yml must cover that day too.
// Pure date logic, shared by the rate app (rates.js) and the pickup switch (scripts/pickup-closures.mjs).
import CONFIG from "./closures.json" with { type: "json" };

const DAY = 86400000;
export const CLOSED = new Set(CONFIG.closed);

// "2026-12-25" for a date held as midnight UTC.
export const iso = (d) => d.toISOString().slice(0, 10);
export const isClosed = (d, closed = CLOSED) => closed.has(iso(d));

// First open day on or after d, plus the closed days skipped to get there.
export function nextOpenDay(d, closed = CLOSED) {
  const skipped = [];
  let x = d;
  while (isClosed(x, closed)) {
    skipped.push(x);
    x = new Date(x.getTime() + DAY);
  }
  return { day: x, skipped };
}

export const longDay = (d) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "short", day: "numeric" }).format(d);

function nyParts(now) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: CONFIG.timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
  }).formatToParts(now).map((x) => [x.type, x.value]));
  return { day: new Date(Date.UTC(+p.year, +p.month - 1, +p.day)), hour: +p.hour };
}

// Pickup is off on a closed day, and from the last-call hour the evening before: an order placed
// after that can't be ready before the shop closes, so its "ready in 1 hour" would land on the closed day.
export function pickupShouldBeOff(now = new Date(), cfg = CONFIG) {
  const closed = new Set(cfg.closed);
  const { day, hour } = nyParts(now);
  if (isClosed(day, closed)) return true;
  return hour >= cfg.pickupLastCallHour && isClosed(new Date(day.getTime() + DAY), closed);
}

// Text for the "ready for pickup" email: names the closed days while any are still ahead.
// Shopify cuts this text at 255 characters without an error, so a longer one is refused here.
export const PICKUP_TEXT_MAX = 255;
export function pickupInstructions(now = new Date(), cfg = CONFIG) {
  const today = iso(nyParts(now).day);
  const days = cfg.closed.filter((d) => d >= today).sort()
    .map((d) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(new Date(`${d}T00:00:00Z`)));
  const text = days.length ? cfg.pickup.instructionsWithClosedDays.replace("{days}", days.join(" and ")) : cfg.pickup.instructions;
  if (text.length > PICKUP_TEXT_MAX) throw new Error(`Pickup email text is ${text.length} characters; the limit is ${PICKUP_TEXT_MAX}.`);
  return text;
}
