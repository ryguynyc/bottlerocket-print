import test from "node:test";
import assert from "node:assert/strict";
import { findMakerWarnings, applyMakerWarnings } from "../src/warnings.js";

test("maker statements are quoted; ingredients alone are not allergens", () => {
  assert.equal(findMakerWarnings("Made with coconut cream and oat milk. Smooth and creamy."), "");
  assert.equal(findMakerWarnings("Ingredients: water kefir, lacto-fermented tomato, oyster shells."), "");
  assert.equal(findMakerWarnings("Contains 10 botanicals. Bright and bitter."), "");
  assert.equal(findMakerWarnings("Tasting notes: citrus. Contains coconuts. Serve cold."), "Contains coconuts.");
  assert.equal(findMakerWarnings("Allergens: contains milk and soy."), "Allergens: contains milk and soy.");
  assert.match(findMakerWarnings("Not recommended for pregnant or nursing women. Consult your doctor if you take medication."), /pregnant or nursing/);
});

test("applyMakerWarnings: blank when the maker says nothing", () => {
  const r = applyMakerWarnings({ status: "success", data: { Inventory_Restrictions: "Contains: dairy, hemp/CBD." } }, "Coconut cream, oat milk, lime. Serve over ice.", true);
  assert.equal(r.data.Inventory_Restrictions, "");
  assert.match(r.gates.restrictions, /maker states no allergen/);
});
