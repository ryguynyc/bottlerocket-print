// Press quotes only when the words can be found (RyanG's rule: nothing invented, like ABV and Be Aware).
// The quote must appear word for word on the maker's page or on the press link the engine gives.

export function norm(s = "") {
  return String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[‘’“”"'`]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}

/** The quoted words of a press line like "\"Great bottle.\" — Bon Appétit (2026)". */
export function quoteWords(line = "") {
  const m = String(line).match(/["“]([^"”]{12,})["”]/);
  return norm(m ? m[1] : String(line).split(/\s[—–-]\s/)[0]);
}

export function firstUrl(s = "") {
  const m = String(s).match(/https:\/\/[^\s"'<>)]+/i);
  return m ? m[0] : "";
}

export function applyPressCheck(result, texts = []) {
  if (!result || result.status !== "success" || !result.data) return result;
  const line = result.data.product_Press || "";
  const q = quoteWords(line);
  if (!line || !q || /^https?:\/\//i.test(String(line).trim())) return result; // a bare link is checked by staff
  result.gates = result.gates || {};
  result.field_notes = result.field_notes || {};
  const hay = texts.map(norm);
  if (q.split(" ").length >= 4 && hay.some((h) => h.includes(q))) {
    result.field_notes.press = "Quote found word for word on the source page";
  } else {
    result.data.product_Press = "";
    result.gates.press = `left out: this quote couldn't be found on the maker's page or a press link ("${String(line).slice(0, 80)}")`;
  }
  return result;
}
