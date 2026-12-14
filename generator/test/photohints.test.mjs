import test from "node:test";
import assert from "node:assert/strict";
import { cleanHints } from "../src/photohints.js";

test("keeps only safe hints for the photo job", () => {
  assert.deepEqual(cleanHints({ brand_url: "https://woodys.wine/products/x", origin: ["United States", "California"], palette: "rose" }),
    { brand_url: "https://woodys.wine/products/x", origin: ["United States", "California"], palette: "rose" });
  assert.deepEqual(cleanHints({ brand_url: "http://x.com", origin: "France", palette: "Red Wine; rm" }), {});
  assert.deepEqual(cleanHints({ origin: ["Côte d'Ivoire$`"] }), { origin: ["Côte d'Ivoire"] });
  assert.deepEqual(cleanHints(null), {});
});
