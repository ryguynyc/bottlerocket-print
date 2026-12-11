import test from "node:test";
import assert from "node:assert/strict";
import { streetFromAddress, zoneForPoint, zoneForZip, zoneForDestination, ratesFor, handleRateRequest } from "../src/rates.js";

test("reads numbered streets", () => {
  assert.equal(streetFromAddress("15 W 72nd St"), 72);
  assert.equal(streetFromAddress("400 East 59th Street, Apt 3"), 59);
  assert.equal(streetFromAddress("1 Central Park South"), 59);
  assert.equal(streetFromAddress("200 W. 125th St."), 125);
  assert.equal(streetFromAddress("500 Park Ave"), null);
});

// Points geocoded with NYC GeoSearch on Dec 9 2026.
test("geocoded points split at 59th and 125th", () => {
  assert.equal(zoneForPoint(-73.970396, 40.762886), 1); // 500 Park Ave (59th/Park)
  assert.equal(zoneForPoint(-73.965624, 40.754229), 1); // 900 1st Ave (E 50s)
  assert.equal(zoneForPoint(-73.960638, 40.757006), 1); // 1 Sutton Pl S
  assert.equal(zoneForPoint(-73.981991, 40.767389), 1); // 2 Columbus Circle
  assert.equal(zoneForPoint(-73.971937, 40.764872), 2); // 5 E 60 St
  assert.equal(zoneForPoint(-73.98139, 40.773148), 2); // 66 W 66 St
  assert.equal(zoneForPoint(-74.0134, 40.7046), 1); // Battery area
  assert.equal(zoneForPoint(-73.958326, 40.81456), 2); // 3170 Broadway (below the 125th diagonal)
  assert.equal(zoneForPoint(-73.960194, 40.815448), 2); // Tiemann Pl
  assert.equal(zoneForPoint(-73.942193, 40.807474), 0); // 5 W 126 St
  assert.equal(zoneForPoint(-73.944503, 40.811297), 0); // W 130 St
  assert.equal(zoneForPoint(-73.942577, 40.807226), 2); // 5 W 125 St
});

test("ZIP fallback", () => {
  assert.equal(zoneForZip("10011"), 1);
  assert.equal(zoneForZip("10019"), 1);
  assert.equal(zoneForZip("10065"), 2);
  assert.equal(zoneForZip("10031"), 0);
  assert.equal(zoneForZip("10044"), 0);
  assert.equal(zoneForZip("11201"), 0);
});

const items = (qty, price) => [{ quantity: qty, price, requires_shipping: true }];

test("zone 1 pricing", () => {
  assert.equal(ratesFor(1, items(2, 2500))[0].total_price, "1500");
  assert.equal(ratesFor(1, items(4, 2500))[0].total_price, "0"); // exactly $100
});

test("zone 2 per case", () => {
  assert.equal(ratesFor(2, items(1, 2500))[0].total_price, "1500");
  assert.equal(ratesFor(2, items(12, 2500))[0].total_price, "1500");
  assert.equal(ratesFor(2, items(13, 2500))[0].total_price, "3000");
  assert.equal(ratesFor(2, items(30, 9999))[0].total_price, "4500");
});

test("outside delivery zones gets Standard + Express only", () => {
  const r = ratesFor(0, items(3, 2000));
  assert.deepEqual(r.map((x) => [x.service_code, x.total_price]), [["br_standard", "800"], ["br_express", "1500"]]);
  assert.equal(ratesFor(0, items(4, 2000))[0].total_price, "0"); // $80 >= $70
});

test("delivery zones get same-day delivery only", () => {
  const r = ratesFor(1, items(2, 2500), undefined, new Date("2026-12-09T20:00:00Z"));
  assert.deepEqual(r.map((x) => x.service_code), ["br_delivery_below_59"]);
  assert.equal(r[0].service_name, "Same-day delivery in Manhattan");
  // 3 PM in New York: today. 8 PM: tomorrow.
  assert.equal(r[0].min_delivery_date, "2026-12-09 12:00:00 -0500");
  assert.equal(r[0].max_delivery_date, "2026-12-09 12:00:00 -0500");
  assert.equal(ratesFor(1, items(2, 2500), undefined, new Date("2026-12-10T01:00:00Z"))[0].min_delivery_date, "2026-12-10 12:00:00 -0500");
  assert.deepEqual(ratesFor(2, items(13, 2500)).map((x) => [x.service_code, x.total_price]), [["br_delivery_59_125", "3000"]]);
});

test("full request: avenue address uses geocoder, bad geocode falls back to ZIP", async () => {
  const body = (address1, zip) => ({ rate: { destination: { country: "US", postal_code: zip, address1 }, items: items(13, 1000) } });
  const geo = async () => ({ lng: -73.971937, lat: 40.764872, borough: "Manhattan", housenumber: "781" });
  let r = await handleRateRequest(body("781 5th Ave", "10022"), geo);
  assert.equal(r.rates[0].service_code, "br_delivery_59_125");
  assert.equal(r.rates[0].total_price, "3000");
  r = await handleRateRequest(body("781 5th Ave", "10022"), async () => { throw new Error("down"); });
  assert.equal(r.rates[0].service_code, "br_delivery_below_59");
  r = await handleRateRequest(body("781 5th Ave", "10022"), async () => ({ lng: 0, lat: 0, borough: "Manhattan", housenumber: "99" }));
  assert.equal(r.rates[0].service_code, "br_delivery_below_59"); // house number mismatch -> ZIP
  r = await handleRateRequest(body("10 Main St", "11201"), geo);
  assert.deepEqual(r.rates.map((x) => x.service_code), ["br_standard", "br_express"]);
  r = await handleRateRequest({ rate: { destination: { country: "CA", postal_code: "K1A0B1" }, items: items(1, 1000) } }, geo);
  assert.deepEqual(r.rates, []);
});
