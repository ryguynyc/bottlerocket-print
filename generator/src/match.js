// The engine refuses a page whose main product name differs from the typed name
// ("page's primary product is "Sparkling Rosé", not "Woody's Rose""). Staff type short
// names, so when the typed words all appear in the link (domain + path) or in the page's
// own product name, the link is trusted and the engine is asked again with the link only.

const STOP = new Set(["the", "and", "non", "alcoholic", "free", "alcohol", "zero", "pack", "can", "cans", "bottle"]);

export function words(s) {
  return String(s || "")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/['’]s\b/g, "s").replace(/['’]/g, "")
    .split(/[^a-z0-9]+/).filter((w) => w.length >= 2 && !STOP.has(w));
}

// Returns the page's product name when the engine refused over a name mismatch.
export function mismatchName(out) {
  const msg = String(out?.message || out?.error || "");
  const m = msg.match(/primary product is ["“]([^"”]+)["”],?\s*not ["“]([^"”]+)["”]/i);
  return m ? m[1] : null;
}

// True when every typed word is in the link or the page's product name.
export function sameProduct(typed, url, pageName) {
  let where = "";
  try { const u = new URL(url); where = u.hostname + " " + u.pathname; } catch { return false; }
  const have = new Set([...words(where), ...words(pageName)]);
  const want = words(typed);
  // "woodys" also matches "woody" and the other way round.
  const found = (w) => have.has(w) || have.has(w.replace(/s$/, "")) || have.has(w + "s");
  return want.length > 0 && want.every(found);
}
