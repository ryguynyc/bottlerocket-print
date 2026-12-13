import test from "node:test";
import assert from "node:assert/strict";
import { findMakerAbv, normalizeAbv, applyMakerAbv, pageText } from "../src/abv.js";

test("normalizeAbv: RyanG's rule", () => {
  assert.equal(normalizeAbv("", "0.0"), "0.0%");
  assert.equal(normalizeAbv("", "0"), "0.0%");
  assert.equal(normalizeAbv("<", "0.5"), "<0.5%");
  assert.equal(normalizeAbv("less than", "0.5"), "<0.5%");
  assert.equal(normalizeAbv("<", "0.05"), "<0.5%"); // Bero
  assert.equal(normalizeAbv("", "0.3"), "<0.5%");
  assert.equal(normalizeAbv("", "0.5"), "0.5%");
});

test("findMakerAbv: common phrasings", () => {
  assert.equal(findMakerAbv("Alcohol-free beer, <0.05% ABV, brewed in Germany").value, "<0.5%");
  assert.equal(findMakerAbv("ABV: 0.0% | 330ml").value, "0.0%");
  assert.equal(findMakerAbv("Contains less than 0.5% alc/vol").value, "<0.5%");
  assert.equal(findMakerAbv("Alcohol content: 0.4%").value, "<0.5%");
  assert.equal(findMakerAbv("0.0% Alc. Vol.").value, "0.0%");
  assert.equal(findMakerAbv("A non-alcoholic Shiraz, 25% off this week"), null);
  // RyanG Dec 13: ranges and "does not exceed" -> <0.5%; words with no number -> 0.0%.
  assert.equal(findMakerAbv("Alcohol content does not exceed 0.5% vol").value, "<0.5%");
  assert.equal(findMakerAbv("ABV 0.0–0.5%").value, "<0.5%");
  assert.equal(findMakerAbv("Sparkling tea with no alcohol and no added sugar").value, "0.0%");
  assert.equal(findMakerAbv("A zero alcohol aperitif").value, "0.0%");
  assert.equal(findMakerAbv("Alcohol-free beer, <0.05% ABV").value, "<0.5%");
  assert.equal(findMakerAbv("Non-alcoholic wine, dealcoholised by triple distillation"), null);
});

test("applyMakerAbv: blank when the maker states no figure", () => {
  const r = applyMakerAbv({ status: "success", data: { product_abv_proof: "<0.5%" } }, "Non-alcoholic Shiraz. Vegan friendly.", true);
  assert.equal(r.data.product_abv_proof, "");
  assert.match(r.gates.abv_class, /maker states no ABV/);
  const r2 = applyMakerAbv({ status: "success", data: { product_abv_proof: "<0.5%" } }, pageText("<p>ABV <strong>&lt;0.5%</strong></p>"), true);
  assert.equal(r2.data.product_abv_proof, "<0.5%");
  assert.match(r2.field_notes.abv_class, /From the maker/);
});
