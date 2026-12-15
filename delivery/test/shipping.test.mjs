import test from "node:test";
import assert from "node:assert/strict";
import { shippingRates, regionFor, PRICES } from "../src/shipping.js";
import { handleRateRequest, CONFIG } from "../src/rates.js";

const LB = 453.592;
const wine = (q) => ({ name: "Society Neue Brut - 750 mL", quantity: q, grams: Math.round(3.5 * LB), requires_shipping: true, variant_id: 1 });
const ft4 = (q) => ({ name: "Fever-Tree Ginger Beer 4-Pack - 200 mL", quantity: q, grams: Math.round(3 * LB), requires_shipping: true, variant_id: 2 });
const saicho = (q) => ({ name: "Saicho Jasmine - 200 mL", quantity: q, grams: Math.round(0.75 * LB), requires_shipping: true, variant_id: 3 });
const dest = (province, postal_code) => ({ country: "US", province, postal_code, address1: "1 Main St" });

test("regions", () => {
  assert.equal(regionFor(dest("NY", "11976")), "northeast");
  assert.equal(regionFor(dest("NC", "28202")), "northeast");
  assert.equal(regionFor(dest("TX", "75201")), "middle");
  assert.equal(regionFor(dest("TX", "79901")), "west");
  assert.equal(regionFor(dest("CO", "80202")), "middle");
  assert.equal(regionFor(dest("CA", "90012")), "west");
  assert.equal(regionFor(dest("HI", "96813")), null);
});

test("worked example: Dallas, 3 wine + Fever-Tree 4-pack + 2 Saicho = 2 boxes, $52", () => {
  const [r] = shippingRates({ destination: dest("TX", "75201"), items: [wine(3), ft4(1), saicho(2)] });
  assert.equal(r.service_name, "UPS Ground, 2 boxes");
  assert.equal(r.total_price, "5200");
  assert.match(r.metafields[0].value, /^3-bottle shipper: 3x Society Neue Brut \| Small items box \(6\): 1x Fever-Tree/);
  assert.equal(r.description, "Box 1: 3-bottle shipper; Box 2: Small items box (6)");
});

test("bottle box prices by count", () => {
  const p = (q, st, zip) => Number(shippingRates({ destination: dest(st, zip), items: [wine(q)] })[0].total_price);
  assert.equal(p(1, "NY", "11976"), PRICES.northeast.b1);
  assert.equal(p(5, "NY", "11976"), PRICES.northeast.b6);
  assert.equal(p(12, "CA", "90012"), PRICES.west.b12);
  assert.equal(p(13, "CA", "90012"), PRICES.west.b12 + PRICES.west.b1);
});

test("small items: 7 cans -> 24 box, 25 -> two boxes", () => {
  const p = (q) => shippingRates({ destination: dest("FL", "33133"), items: [saicho(q)] })[0];
  assert.equal(p(7).total_price, String(PRICES.middle.s24));
  assert.equal(p(25).service_name, "UPS Ground, 2 boxes");
});

test("flag off: outside Manhattan returns nothing (live UPS rates do it)", async () => {
  const out = await handleRateRequest({ rate: { destination: dest("TX", "75201"), items: [wine(1)] } }, async () => null);
  assert.deepEqual(out.rates, []);
});

test("flag on: outside Manhattan gets per-box rate; Manhattan gets delivery + ground", async () => {
  const cfg = { ...CONFIG, perBoxShipping: true };
  const out = await handleRateRequest({ rate: { destination: dest("TX", "75201"), items: [wine(1)] } }, async () => null, cfg);
  assert.equal(out.rates[0].service_name, "UPS Ground, 1 box");
  const mh = await handleRateRequest({ rate: { destination: { country: "US", province: "NY", postal_code: "10011", address1: "5 W 19th St" }, items: [{ ...wine(1), price: 2500 }] } }, async () => null, cfg);
  assert.equal(mh.rates.length, 2);
  assert.match(mh.rates[0].service_name, /delivery/i);
  assert.equal(mh.rates[1].service_name, "UPS Ground, 1 box");
});
