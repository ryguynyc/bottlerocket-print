import test from "node:test";
import assert from "node:assert/strict";
import { applyPressCheck, quoteWords } from "../src/press.js";

const line = "\"Fans of easy-drinking Provence rosé will love this bottle from third-generation Californian winemaker Woody Hambrecht.\" — Bon Appétit (2026)";

test("a quote nobody can find is left out", () => {
  const r = applyPressCheck({ status: "success", data: { product_Press: line } }, ["Sparkling Rosé 187ml 24-pack crisp dry nonalcoholic rosé"]);
  assert.equal(r.data.product_Press, "");
  assert.match(r.gates.press, /left out/);
});

test("a quote on the maker's page is kept", () => {
  const page = "Press: “Fans of easy‑drinking Provence rosé will love this bottle from third-generation Californian winemaker Woody Hambrecht” Bon Appetit";
  const r = applyPressCheck({ status: "success", data: { product_Press: line } }, [page]);
  assert.equal(r.data.product_Press, line);
});

test("quote words ignore accents and punctuation", () => {
  assert.equal(quoteWords("“Crisp, bright — lovely.” — NYT"), "crisp bright lovely");
});
