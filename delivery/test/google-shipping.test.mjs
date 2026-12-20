import test from "node:test";
import assert from "node:assert/strict";
import TABLE from "../src/prices.json" with { type: "json" };
import ZONES from "../src/zones.json" with { type: "json" };
import { buildGoogleShipping, boxKeyFor } from "../src/google-shipping.js";

test("one shipping list per box size, Manhattan first, prices from the checkout table", () => {
  const g = buildGoogleShipping(TABLE, ZONES);
  assert.deepEqual(Object.keys(g.boxes).sort(), Object.keys(TABLE.services.ground.prices.z2).sort());
  const b1 = g.boxes.b1;
  assert.equal(b1[0].shippingRate.value, 15);
  const z2 = b1.find((d) => d.shippingRate.value === TABLE.services.ground.prices.z2.b1 && d.shippingDestination.postalCodePrefix);
  assert.ok(z2 && !z2.shippingDestination.postalCodePrefix.includes("100"));
  const all = b1.slice(1).flatMap((d) => d.shippingDestination.postalCodePrefix);
  assert.equal(new Set(all).size, all.length); // each ZIP prefix in one zone only
  assert.ok(!all.some((p) => /^(99[5-9]|96[7-8]|00[6-9])$/.test(p))); // no Alaska, Hawaii, Puerto Rico
});

test("box size for one of a product", () => {
  assert.equal(boxKeyFor("Wine - 750 mL", { value: 3.5, unit: "POUNDS" }), "b1");
  assert.equal(boxKeyFor("Phony Negroni 2-Pack", { value: 7, unit: "POUNDS" }), "b2");
  assert.equal(boxKeyFor("Spritz 4-Pack", { value: 3, unit: "POUNDS" }), "s6");
  assert.equal(boxKeyFor("Shandy Variety 12-Pack", { value: 10, unit: "POUNDS" }), "s24");
});
