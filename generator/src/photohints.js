// What the generator found that the photo job needs before anything is saved on the product:
// the maker page (photos), the origin (map) and the category colour (map colour).
export function cleanHints(h) {
  const out = {};
  if (!h || typeof h !== "object") return out;
  if (typeof h.brand_url === "string" && /^https:\/\/[^\s"'<>]{3,500}$/i.test(h.brand_url)) out.brand_url = h.brand_url;
  if (Array.isArray(h.origin)) {
    const o = h.origin.filter((x) => typeof x === "string").map((x) => x.replace(/[^\p{L}\p{N} .,'&()-]/gu, "").trim().slice(0, 60)).filter(Boolean).slice(0, 4);
    if (o.length) out.origin = o;
  }
  if (typeof h.palette === "string" && /^[a-z_]{1,20}$/.test(h.palette)) out.palette = h.palette;
  return out;
}
