// Image cleanup for "Generate content": cut out the background (Replicate BiRefNet),
// store the cutout in Shopify Files, then return Shopify CDN URLs that square it on white
// (pad_color) and crop the front label (OCR text boxes from Florence-2 on Replicate).
// No pixel work happens here (Worker CPU is tiny): Replicate and Shopify's CDN do it.

const API_VERSION = "2026-07";
let cachedToken = null; // { token, exp }

export async function adminToken(env, fetchFn = fetch) {
  if (cachedToken && cachedToken.exp > Date.now()) return cachedToken.token;
  const r = await fetchFn(`https://${env.SHOP}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: env.CLIENT_ID, client_secret: env.SHOPIFY_CLIENT_SECRET }),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.access_token) throw new Error(`Shopify token request failed (${r.status})`);
  cachedToken = { token: j.access_token, exp: Date.now() + Math.max(60, (j.expires_in || 3600) - 120) * 1000 };
  return j.access_token;
}

async function gql(env, query, variables, fetchFn = fetch) {
  const token = await adminToken(env, fetchFn);
  const r = await fetchFn(`https://${env.SHOP}/admin/api/${API_VERSION}/graphql.json`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
    body: JSON.stringify({ query, variables }),
  });
  const j = await r.json();
  if (j.errors) throw new Error(`Shopify: ${JSON.stringify(j.errors).slice(0, 300)}`);
  return j.data;
}

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

// ── Replicate ──
const versions = {};
async function replicateRun(env, model, input, fetchFn = fetch) {
  const H = { Authorization: `Bearer ${env.REPLICATE_API_TOKEN}`, "Content-Type": "application/json" };
  if (!versions[model]) {
    const mr = await fetchFn(`https://api.replicate.com/v1/models/${model}`, { headers: H });
    if (!mr.ok) throw new Error(`Replicate model ${model}: ${mr.status}`);
    versions[model] = (await mr.json())?.latest_version?.id;
    if (!versions[model]) throw new Error(`Replicate model ${model}: no version`);
  }
  // Accounts under $5 of credit may start 6 predictions a minute, one at a time: wait and retry on 429.
  let r, p;
  for (let attempt = 0; ; attempt++) {
    r = await fetchFn("https://api.replicate.com/v1/predictions", {
      method: "POST",
      headers: { ...H, Prefer: "wait=50" },
      body: JSON.stringify({ version: versions[model], input }),
    });
    p = await r.json().catch(() => ({}));
    if (r.status !== 429 || attempt >= 5) break;
    const after = Number(p.retry_after || r.headers?.get?.("retry-after")) || 10;
    await sleep(Math.min(Math.max(after, 2), 20) * 1000);
  }
  if (!r.ok) throw new Error(`Replicate ${model}: ${r.status} ${String(p.detail || p.title || "").slice(0, 160)}`);
  // Community models can cold-start for a minute or two: keep checking (about 2 more minutes).
  for (let i = 0; i < 15 && p.status && !["succeeded", "failed", "canceled"].includes(p.status) && p.urls?.get; i++) {
    await sleep(8000);
    p = await (await fetchFn(p.urls.get, { headers: H })).json();
  }
  if (p.status !== "succeeded") throw new Error(`Replicate ${model}: ${p.status || "no result"} ${String(p.error || "").slice(0, 160)}`);
  return p.output;
}

export function outputUrl(out) {
  if (typeof out === "string") return out;
  if (Array.isArray(out)) return outputUrl(out[0]);
  if (out && typeof out === "object") return out.image || out.output || out.png || out.url || "";
  return "";
}

/** Text boxes from Florence-2 <OCR_WITH_REGION> output (any shape: object, JSON or Python-ish string). */
export function parseOcrBoxes(out) {
  const text = typeof out === "string" ? out : JSON.stringify(out ?? "");
  const m = text.match(/quad_boxes['"]?\s*:\s*\[([\s\S]*?\])\s*\]/);
  if (!m) return [];
  const boxes = [];
  for (const q of m[1].matchAll(/\[([^\[\]]+)\]/g)) {
    const n = q[1].split(",").map((s) => parseFloat(s)).filter((v) => Number.isFinite(v));
    if (n.length >= 8) {
      const xs = [n[0], n[2], n[4], n[6]], ys = [n[1], n[3], n[5], n[7]];
      boxes.push({ x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) });
    }
  }
  return boxes;
}

export function ocrText(out) {
  const text = typeof out === "string" ? out : JSON.stringify(out ?? "");
  const m = text.match(/labels['"]?\s*:\s*\[([\s\S]*?)\]/);
  return (m ? m[1] : text).replace(/<\/?s>/g, " ");
}

const BACK_WORDS = /nutrition|ingredients|calories|serving size|total (fat|sugars?|carb)|sodium|contains:|distributed by|manufactured|% ?daily value|best before|bottled by/i;
export const looksLikeBack = (text) => BACK_WORDS.test(String(text || ""));

/**
 * Square crop around the label: the union of the text boxes (ignoring tiny specks),
 * grown 30%, made square, kept inside the image. Falls back to the middle of the bottle.
 */
export function labelRegion(boxes, w, h) {
  const big = boxes.filter((b) => (b.x1 - b.x0) * (b.y1 - b.y0) > w * h * 0.0004);
  let cx, cy, side;
  if (big.length) {
    const x0 = Math.min(...big.map((b) => b.x0)), x1 = Math.max(...big.map((b) => b.x1));
    const y0 = Math.min(...big.map((b) => b.y0)), y1 = Math.max(...big.map((b) => b.y1));
    cx = (x0 + x1) / 2; cy = (y0 + y1) / 2;
    side = Math.max(x1 - x0, y1 - y0) * 1.3;
  } else {
    cx = w / 2; cy = h * (h > w * 1.4 ? 0.62 : 0.5);
    side = Math.min(w, h) * 0.9;
  }
  side = Math.round(Math.max(Math.min(side, w, h), Math.min(w, h) * 0.35));
  const left = Math.round(Math.min(Math.max(cx - side / 2, 0), w - side));
  const top = Math.round(Math.min(Math.max(cy - side / 2, 0), h - side));
  return { left, top, side };
}

const withParams = (url, params) => url + (url.includes("?") ? "&" : "?") + new URLSearchParams(params).toString();
export function squareUrl(url, w, h) {
  const s = Math.min(2048, Math.max(w || 0, h || 0) || 2048);
  return withParams(url, { width: s, height: s, pad_color: "ffffff" });
}
export function cropUrl(url, r) {
  const s = Math.min(1200, r.side);
  return withParams(url, { crop: "region", crop_left: r.left, crop_top: r.top, crop_width: r.side, crop_height: r.side, width: s, height: s });
}

async function storeInShopify(env, src, alt, fetchFn) {
  const d = await gql(env, `mutation($files: [FileCreateInput!]!) { fileCreate(files: $files) { files { id } userErrors { field message } } }`,
    { files: [{ originalSource: src, contentType: "IMAGE", alt: alt || "", filename: `generated-${Date.now()}.png` }] }, fetchFn);
  const errs = d.fileCreate.userErrors;
  if (errs.length) throw new Error(`Shopify Files: ${errs.map((e) => e.message).join("; ")}`);
  const id = d.fileCreate.files[0].id;
  for (let i = 0; i < 10; i++) {
    await sleep(i < 3 ? 1500 : 2500);
    const n = (await gql(env, `query($id: ID!) { node(id: $id) { ... on MediaImage { fileStatus image { url width height } } } }`, { id }, fetchFn)).node;
    if (n?.fileStatus === "READY" && n.image?.url) return { id, ...n.image };
    if (n?.fileStatus === "FAILED") throw new Error("Shopify couldn't read the image");
  }
  throw new Error("Shopify took too long to store the image");
}

/**
 * kind "product": cutout, squared on white, plus the front-label close-up.
 * kind "back": cutout, squared on white.
 * kind "check": OCR only, to guess whether a photo is a back label.
 */
export async function processImage(env, { src, kind, alt }, fetchFn = fetch) {
  if (!env.REPLICATE_API_TOKEN) throw new Error("Background removal isn't set up yet (REPLICATE_API_TOKEN)");
  if (!/^https:\/\//i.test(src || "")) throw new Error("Image must be an https URL");
  const florence = env.OCR_MODEL || "lucataco/florence-2-large";

  if (kind === "check") {
    const out = await replicateRun(env, florence, { image: src, task_input: "OCR" }, fetchFn);
    const text = ocrText(out);
    return { src, back: looksLikeBack(text), text: text.slice(0, 400) };
  }

  const notes = [];
  let cutout = "";
  try {
    cutout = outputUrl(await replicateRun(env, env.BG_MODEL || "men1scus/birefnet", { image: src }, fetchFn));
  } catch (e) {
    notes.push(`Background removal failed, used the original: ${String(e.message || e).slice(0, 160)}`);
  }
  const stored = await storeInShopify(env, cutout || src, alt, fetchFn);
  const res = { src, cutout: Boolean(cutout), square: squareUrl(stored.url, stored.width, stored.height), notes };

  if (kind === "product") {
    let boxes = [];
    try {
      boxes = parseOcrBoxes(await replicateRun(env, florence, { image: cutout || src, task_input: "OCR with Region" }, fetchFn));
    } catch (e) {
      notes.push(`Label finder failed, cropped the middle of the bottle: ${String(e.message || e).slice(0, 120)}`);
    }
    res.label = cropUrl(stored.url, labelRegion(boxes, stored.width, stored.height));
  }
  return res;
}
