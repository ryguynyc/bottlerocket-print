import test from "node:test";
import assert from "node:assert/strict";
import { ratesFor } from "../src/rates.js";
import { pickupShouldBeOff, pickupNote, withNote } from "../src/closures.js";

const items = [{ quantity: 2, price: 2500, requires_shipping: true }];
const at = (s) => new Date(s); // New York is UTC-5
const rate = (s, zone = 1) => ratesFor(zone, items, undefined, at(s))[0];

test("Manhattan delivery skips Dec 25 and Jan 1", () => {
  let r = rate("2026-12-24T17:59:00-05:00"); // before the cutoff: still today
  assert.equal(r.min_delivery_date, "2026-12-24 12:00:00 -0500");
  assert.equal(r.service_name, "Same-day delivery in Manhattan");
  for (const t of ["2026-12-24T18:00:00-05:00", "2026-12-25T00:01:00-05:00", "2026-12-25T10:00:00-05:00", "2026-12-25T20:00:00-05:00"]) {
    r = rate(t);
    assert.equal(r.min_delivery_date, "2026-12-26 12:00:00 -0500", t);
    assert.equal(r.max_delivery_date, r.min_delivery_date);
  }
  r = rate("2026-12-25T10:00:00-05:00", 2);
  assert.equal(r.service_name, "Manhattan delivery on Saturday, Dec 26 (59th to 125th St)");
  assert.match(r.description, /^No delivery on Friday, Dec 25\. /);
  assert.equal(r.service_code, "br_delivery_59_125");
  assert.equal(rate("2026-12-31T19:00:00-05:00").min_delivery_date, "2027-01-02 12:00:00 -0500");
  assert.equal(rate("2027-01-01T12:00:00-05:00").service_name, "Manhattan delivery on Saturday, Jan 2");
  assert.equal(rate("2026-12-26T10:00:00-05:00").service_name, "Same-day delivery in Manhattan");
});

test("pickup is off from 8 PM the evening before until the closed day ends", () => {
  const cases = {
    "2026-12-24T19:59:00-05:00": false, "2026-12-24T20:00:00-05:00": true, "2026-12-25T12:00:00-05:00": true,
    "2026-12-25T23:59:00-05:00": true, "2026-12-26T00:00:00-05:00": false, "2026-12-26T21:00:00-05:00": false,
    "2026-12-31T20:00:00-05:00": true, "2027-01-01T23:59:00-05:00": true, "2027-01-02T00:00:00-05:00": false,
  };
  for (const [t, off] of Object.entries(cases)) assert.equal(pickupShouldBeOff(at(t)), off, t);
});

test("pickup email note lists only the closed days still ahead", () => {
  const base = "Pickup hours: Mon to Sat. Call 212.";
  const both = withNote(base, pickupNote(at("2026-12-23T20:00:00-05:00")));
  assert.equal(both, base + " Please note: no pickup on Friday, Dec 25 or Friday, Jan 1.");
  assert.equal(withNote(both, pickupNote(at("2026-12-23T21:00:00-05:00"))), both);
  assert.equal(withNote(both, pickupNote(at("2026-12-26T09:00:00-05:00"))), base + " Please note: no pickup on Friday, Jan 1.");
  assert.equal(withNote(both, pickupNote(at("2027-01-02T00:00:00-05:00"))), base);
});
