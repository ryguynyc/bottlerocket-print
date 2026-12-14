import test from "node:test";
import assert from "node:assert/strict";
import { mismatchName, sameProduct } from "../src/match.js";

const err = { status: "error", message: "page's primary product is \"Sparkling Rosé\", not \"Woody's Rose\" — multi-product or wrong page; supply the exact product URL" };

test("reads the page's product name from the engine refusal", () => {
  assert.equal(mismatchName(err), "Sparkling Rosé");
  assert.equal(mismatchName({ status: "error", message: "timeout" }), null);
});

test("short typed name matches the maker link", () => {
  const url = "https://woodys.wine/products/woodys-mini-rose-187ml-24-pack?variant=48828048408832";
  assert.equal(sameProduct("Woody's Rose", url, "Sparkling Rosé"), true);
  assert.equal(sameProduct("Woody's Rosé", url, "Sparkling Rosé"), true);
});

test("a different product is still refused", () => {
  const url = "https://woodys.wine/products/woodys-mini-rose-187ml-24-pack";
  assert.equal(sameProduct("Woody's Red", url, "Sparkling Rosé"), false);
  assert.equal(sameProduct("Woody's Rose", "not a url", "Sparkling Rosé"), false);
});
