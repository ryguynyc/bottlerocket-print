// Turns zone-map.mjs's raw quotes (RAW_JSON) into src/zones.json. Usage: node zone-assign.mjs raw.json
// UPS adds a delivery-area surcharge to some towns ($3.45, or $16.50 for remote areas, for the
// 22.5 lb probe), so a quote is matched to a zone price plus 0, 3.45 or 16.50. Shopify only quotes
// 2nd Day Air where it is faster than Ground; those prefixes are listed in "air".
import fs from "node:fs";

const raw = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const GROUND = { 2: 17.22, 3: 19.86, 4: 20.92, 5: 24.38, 6: 29.75, 7: 35.39, 8: 40.89 }; // Dec 16 2026, 22.5 lb
const AIR = { 5: 53.75, 6: 84.22, 7: 88.25, 8: 92.38 };
const SURCHARGES = [0, 3.45, 16.5];
const decode = (ref, p) => {
  for (const s of SURCHARGES) for (const [z, v] of Object.entries(ref)) if (Math.abs(p - s - v) < 0.02) return +z;
  return null;
};
const ground = {}, air = {}, unknown = [];
for (const [zip3, q] of Object.entries(raw)) {
  if (q.ground == null) continue; // no UPS quote: zone 8 by default in shipping.js
  const z = decode(GROUND, q.ground);
  if (z == null) { unknown.push(`${zip3} $${q.ground}`); continue; }
  ground[zip3] = z;
  if (q.air != null) { const a = decode(AIR, q.air); if (a != null) air[zip3] = a; }
}
const sorted = (o) => Object.fromEntries(Object.entries(o).sort());
fs.writeFileSync(new URL("../src/zones.json", import.meta.url), JSON.stringify({
  note: "UPS zone (2-8) from 10011 per 3-digit ZIP prefix, from Shopify Shipping quotes (scripts/zone-map.mjs + zone-assign.mjs). Missing prefix = zone 8. air = prefixes where UPS 2nd Day Air is offered.",
  built: new Date().toISOString().slice(0, 10), ground: sorted(ground), air: sorted(air),
}) + "\n");
console.log(`ground ${Object.keys(ground).length}, air ${Object.keys(air).length}, unknown ${unknown.length}: ${unknown.join(", ")}`);
