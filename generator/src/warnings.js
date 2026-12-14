// Be Aware (allergens and warnings) from the maker only (RyanG, Dec 13 2026): the maker's own
// printed statements, in their words. Never inferred from ingredient names (oat milk is not dairy,
// water kefir is not shellfish). The maker states nothing -> blank.

const ALLERGENS = /\b(milk|dairy|lactose|egg|eggs|nut|nuts|tree ?nuts?|peanuts?|almonds?|cashews?|hazelnuts?|walnuts?|coconuts?|soy|soya|wheat|gluten|barley|oats|sesame|fish|shellfish|crustaceans?|molluscs?|celery|mustard|lupin|sulphites?|sulfites?|sulphur dioxide|caffeine|cbd|hemp|cannabis|thc|kava|quinine|aspartame|phenylalanine|alcohol)\b/i;
const ALLERGEN_LEAD = /\b(contains|may contain|allergens?|allergy (?:advice|information)|made in a facility|produced in a facility|manufactured (?:in|on)|processed in a facility|traces? of)\b/i;
const WARNING = /\b(pregnan\w*|nursing|breast-?feeding|not (?:recommended|suitable|intended) for|not for (?:use by |sale to )?(?:children|anyone|persons|people|those)|under (?:the age of )?(?:18|21)|consult (?:your|a) (?:doctor|physician|healthcare)|medical condition|medications?|do not (?:drive|operate|exceed)|keep out of reach)\b/i;

/** Sentences of the maker's text that state an allergen or a warning, in the maker's words. */
export function findMakerWarnings(text = "") {
  const sentences = String(text).replace(/\s+/g, " ").split(/(?<=[.!?])\s+|\s*[|•·]\s*/);
  const out = [];
  for (let s of sentences) {
    s = s.trim();
    if (s.length < 8 || s.length > 260) continue;
    const allergen = ALLERGEN_LEAD.test(s) && ALLERGENS.test(s);
    if (!allergen && !WARNING.test(s)) continue;
    // Marketing lines like "Contains 10 botanicals" have no allergen word and are skipped above.
    const clean = s.replace(/^[^A-Za-z]+/, "");
    if (!out.some((o) => o.toLowerCase() === clean.toLowerCase())) out.push(clean);
    if (out.length >= 3) break;
  }
  return out.join(" ");
}

/** Replaces the engine's restrictions with the maker's own statements (or blank) and says where they came from. */
export function applyMakerWarnings(result, makerText, makerRead) {
  if (!result || result.status !== "success" || !result.data) return result;
  const engine = result.data.Inventory_Restrictions || "";
  const found = findMakerWarnings(makerText);
  result.gates = result.gates || {};
  result.field_notes = result.field_notes || {};
  result.data.Inventory_Restrictions = found;
  if (found) result.field_notes.restrictions = "Quoted from the maker's page.";
  else if (engine) {
    result.gates.restrictions = makerRead
      ? `left blank: the maker states no allergen or warning (engine wrote "${engine.slice(0, 80)}")`
      : `left blank: couldn't read the maker's page (engine wrote "${engine.slice(0, 80)}")`;
  }
  return result;
}
