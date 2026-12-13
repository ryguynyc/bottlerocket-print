// ABV from the maker only (RyanG, Dec 13 2026): what the maker states on its own page or label.
// 0 / 0.0% -> "0.0%", anything under 0.5% (incl. "<0.5%", "less than 0.5%", "0.05%") -> "<0.5%",
// a range topping out at 0.5% ("0.0–0.5%", "does not exceed 0.5%") -> "<0.5%", a higher figure as stated.
// Words with no number ("no alcohol", "zero alcohol", "alcohol-free") -> "0.0%" (RyanG, Dec 13).
// Nothing at all, or only "non-alcoholic" -> blank.

const LT = String.raw`(<|≤|&lt;|less than|under|below|max(?:imum)?\.?|(?:does )?not (?:exceed|more than)|not exceeding|up to|0(?:[.,]0+)?\s*[–—-]\s*)?`;
const NUM = String.raw`(\d{1,2}(?:[.,]\d{1,3})?)`;
const UNIT = String.raw`(?:abv|alc(?:ohol)?\.?(?:\s*(?:\/|by)\s*vol(?:ume)?\.?)?|vol\.?)`;
const PATTERNS = [
  new RegExp(String.raw`${LT}\s*${NUM}\s*%\s*${UNIT}`, "gi"),
  new RegExp(String.raw`(?:abv|alcohol(?:\s+content)?|alc\.?\s*\/?\s*vol\.?)\s*[:\-]?\s*${LT}\s*${NUM}\s*%`, "gi"),
];

/** Visible text of a page, keeping JSON-LD (product data often lives there). */
export function pageText(html = "") {
  return String(html)
    .replace(/<script(?![^>]*ld\+json)[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
}

export function normalizeAbv(lessThan, n) {
  const v = parseFloat(String(n).replace(",", "."));
  if (!Number.isFinite(v)) return "";
  if (v === 0 && !lessThan) return "0.0%";
  if (v < 0.5 || (lessThan && v <= 0.5)) return "<0.5%";
  return `${String(n).replace(",", ".")}%`;
}

/** First ABV statement in the maker's text: {value, quote} or null. */
const WORDS = /\b(no alcohol|zero alcohol|alcohol[- ]free|free (?:of|from) alcohol|contains no alcohol|0% alcohol)\b/i;

export function findMakerAbv(text = "") {
  let best = null;
  for (const re of PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      const value = normalizeAbv(m[1], m[2]);
      if (value && (!best || m.index < best.index)) best = { value, index: m.index, quote: text.slice(Math.max(0, m.index - 30), m.index + m[0].length + 10).trim() };
      break;
    }
  }
  if (best) return { value: best.value, quote: best.quote };
  const w = WORDS.exec(text);
  return w ? { value: "0.0%", quote: text.slice(Math.max(0, w.index - 30), w.index + w[0].length + 20).trim() } : null;
}

/** Replaces the engine's ABV with the maker's own statement (or blank) and says where it came from. */
export function applyMakerAbv(result, makerText, makerRead) {
  if (!result || result.status !== "success" || !result.data) return result;
  const engine = result.data.product_abv_proof || "";
  const found = findMakerAbv(makerText);
  result.gates = result.gates || {};
  result.field_notes = result.field_notes || {};
  if (found) {
    result.data.product_abv_proof = found.value;
    result.field_notes.abv_class = `From the maker: "${found.quote.slice(0, 120)}"`;
  } else {
    result.data.product_abv_proof = "";
    result.gates.abv_class = makerRead
      ? `left blank: the maker states no ABV figure${engine ? ` (engine guessed ${engine})` : ""}`
      : `left blank: couldn't read the maker's page to check ABV${engine ? ` (engine said ${engine})` : ""}`;
  }
  return result;
}
