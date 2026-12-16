import test from "node:test";
import assert from "node:assert/strict";
import { shippingRates, zoneFor, PRICES } from "../src/shipping.js";
import { handleRateRequest, CONFIG } from "../src/rates.js";

const LB = 453.592;
const wine = (q) => ({ name: "Society Neue Brut - 750 mL", quantity: q, grams: Math.round(3.5 * LB), requires_shipping: true, variant_id: 1 });
const ft4 = (q) => ({ name: "Fever-Tree Ginger Beer 4-Pack - 200 mL", quantity: q, grams: Math.round(3 * LB), requires_shipping: true, variant_id: 2 });
const saicho = (q) => ({ name: "Saicho Jasmine - 200 mL", quantity: q, grams: Math.round(0.75 * LB), requires_shipping: true, variant_id: 3 });
const dest = (province, postal_code) => ({ country: "US", province, postal_code, address1: "1 Main St" });

test("zones from 10011", () => {
  assert.equal(zoneFor(dest("NY", "11976")), "z2");
  assert.equal(zoneFor(dest("MA", "02201")), "z3");
  assert.equal(zoneFor(dest("SC", "29414")), "z5");
  assert.equal(zoneFor(dest("TX", "75201")), "z7");
  assert.equal(zoneFor(dest("CA", "90012")), "z8");
  assert.equal(zoneFor(dest("TX", "00000")), "z8"); // unknown prefix: dearest zone
  assert.equal(zoneFor(dest("HI", "96813")), null);
  assert.equal(zoneFor(dest("NY", "11976"), "air"), null); // Ground is as fast: no 2nd Day Air
  assert.equal(zoneFor(dest("CA", "90012"), "air"), "z8");
});

test("#1009 Water Mill: 6 wine + small items = 6-bottle + 24 box at zone 2 Ground", () => {
  const cans = { name: "Tangry Tangerine Tantrum - 248 mL", quantity: 5, grams: Math.round(0.75 * LB), requires_shipping: true, variant_id: 4 };
  const asahi = { name: "Asahi 0.0 6-Pack - 330 mL", quantity: 2, grams: Math.round(6 * LB), requires_shipping: true, variant_id: 5 };
  const rates = shippingRates({ destination: dest("NY", "11976"), items: [wine(6), cans, asahi] });
  assert.equal(rates.length, 1); // no 2nd Day Air this close
  assert.equal(rates[0].total_price, String(PRICES.ground.z2.b6 + PRICES.ground.z2.s24));
});

test("worked example: Dallas, 3 wine + Fever-Tree 4-pack + 2 Saicho = 2 boxes, Ground and 2nd Day Air", () => {
  const [g, a] = shippingRates({ destination: dest("TX", "75201"), items: [wine(3), ft4(1), saicho(2)] });
  assert.equal(g.service_name, "UPS Ground, 2 boxes");
  assert.equal(g.total_price, String(PRICES.ground.z7.b3 + PRICES.ground.z7.s6));
  assert.match(g.service_code, /^br_ground_2box_v\d{4}-\d\d-\d\d$/);
  assert.equal(g.description, "Box 1: 3-bottle shipper; Box 2: Small items box (6)");
  assert.equal(a.service_name, "UPS 2nd Day Air, 2 boxes");
  assert.match(a.service_code, /^br_2day_2box_v/);
  assert.equal(a.total_price, String(PRICES.air.z7.b3 + PRICES.air.z7.s6));
});

test("bottle box prices by count", () => {
  const p = (q, st, zip) => Number(shippingRates({ destination: dest(st, zip), items: [wine(q)] })[0].total_price);
  assert.equal(p(1, "NY", "11976"), PRICES.ground.z2.b1);
  assert.equal(p(5, "NY", "11976"), PRICES.ground.z2.b6);
  assert.equal(p(12, "CA", "90012"), PRICES.ground.z8.b12);
  assert.equal(p(13, "CA", "90012"), PRICES.ground.z8.b12 + PRICES.ground.z8.b1);
});

test("small items: 7 cans -> 24 box, 25 -> two boxes", () => {
  const p = (q) => shippingRates({ destination: dest("FL", "33133"), items: [saicho(q)] })[0];
  assert.equal(p(7).total_price, String(PRICES.ground.z6.s24));
  assert.equal(p(25).service_name, "UPS Ground, 2 boxes");
});

test("flag off: outside Manhattan returns nothing (live UPS rates do it)", async () => {
  const out = await handleRateRequest({ rate: { destination: dest("TX", "75201"), items: [wine(1)] } }, async () => null, { ...CONFIG, perBoxShipping: false });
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
