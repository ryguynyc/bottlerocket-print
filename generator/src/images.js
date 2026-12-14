import { findMakerAbv } from "./abv.js";
import { findMakerWarnings } from "./warnings.js";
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

/** Raw 8-number quads from Florence-2 <OCR_WITH_REGION> output, so the text angle survives. */
export function parseOcrQuads(out) {
  const text = typeof out === "string" ? out : JSON.stringify(out ?? "");
  const m = text.match(/quad_boxes['"]?\s*:\s*\[([\s\S]*?\])\s*\]/);
  if (!m) return [];
  const quads = [];
  for (const q of m[1].matchAll(/\[([^\[\]]+)\]/g)) {
    const n = q[1].split(",").map((v) => parseFloat(v)).filter((v) => Number.isFinite(v));
    if (n.length >= 8) quads.push(n.slice(0, 8));
  }
  return quads;
}

/** Median tilt (degrees) of the text lines' top edges; null when there are no usable lines. */
export function textAngle(quads) {
  const angles = [];
  for (const q of quads) {
    const dx = q[2] - q[0], dy = q[3] - q[1];
    const len = Math.hypot(dx, dy);
    if (len < 8) continue;
    let a = (Math.atan2(dy, dx) * 180) / Math.PI;
    if (a > 90) a -= 180;
    if (a < -90) a += 180;
    angles.push(a);
  }
  if (!angles.length) return null;
  angles.sort((x, y) => x - y);
  return angles[Math.floor(angles.length / 2)];
}

/**
 * What a photo looks like, from its text: "back" (nutrition/ingredients), "closeup" (label fills the frame),
 * "tilted", "upright", or "unknown" (no readable text, e.g. a scene shot). score ranks product-shot candidates.
 */
export function classifyPhoto({ text, quads, w, h }) {
  if (looksLikeBack(text)) return { kind: "back", angle: null, score: -1 };
  const boxes = quads.map((n) => {
    const xs = [n[0], n[2], n[4], n[6]], ys = [n[1], n[3], n[5], n[7]];
    return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
  });
  const angle = textAngle(quads);
  if (!boxes.length || !w || !h) return { kind: "unknown", angle, score: 0 };
  const spanW = (Math.max(...boxes.map((b) => b.x1)) - Math.min(...boxes.map((b) => b.x0))) / w;
  const spanH = (Math.max(...boxes.map((b) => b.y1)) - Math.min(...boxes.map((b) => b.y0))) / h;
  // A tall, narrow bottle photo has a label that spans most of its width without being a close-up.
  const narrow = h >= 1.6 * w;
  if (spanH > 0.4 || (spanW > 0.45 && !narrow)) return { kind: "closeup", angle, score: -1, span: spanW };
  // Curved labels on round bottles read a few degrees off even when the bottle is straight.
  if (angle !== null && Math.abs(angle) > 10) return { kind: "tilted", angle, score: 1, span: spanW };
  // Straight-on: a bigger label (relative to the photo) means the bottle fills the frame, not a scene shot.
  return { kind: "upright", angle, score: 10 + spanW * 10, span: spanW };
}

/** Width and height from the first bytes of a PNG, JPEG, GIF or WebP. */
export function imageSizeFromBytes(b) {
  const u16 = (i) => (b[i] << 8) | b[i + 1], u32 = (i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
  if (b[0] === 0x89 && b[1] === 0x50) return { w: u32(16), h: u32(20) };
  if (b[0] === 0x47 && b[1] === 0x49) return { w: b[6] | (b[7] << 8), h: b[8] | (b[9] << 8) };
  if (b[0] === 0x52 && b[8] === 0x57 && b[9] === 0x45) {
    const t = String.fromCharCode(b[12], b[13], b[14], b[15]);
    if (t === "VP8X") return { w: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), h: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
    if (t === "VP8L") { const v = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24); return { w: (v & 0x3fff) + 1, h: ((v >> 14) & 0x3fff) + 1 }; }
    if (t === "VP8 ") return { w: (b[26] | (b[27] << 8)) & 0x3fff, h: (b[28] | (b[29] << 8)) & 0x3fff };
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const marker = b[i + 1];
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { w: u16(i + 7), h: u16(i + 5) };
      i += 2 + u16(i + 2);
    }
  }
  return null;
}

async function imageSize(src, fetchFn) {
  try {
    const r = await fetchFn(src, { headers: { Range: "bytes=0-131071" } });
    if (!r.ok) return null;
    return imageSizeFromBytes(new Uint8Array(await r.arrayBuffer()));
  } catch { return null; }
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

async function storeInShopify(env, src, alt, fetchFn, ext = "png") {
  const d = await gql(env, `mutation($files: [FileCreateInput!]!) { fileCreate(files: $files) { files { id } userErrors { field message } } }`,
    { files: [{ originalSource: src, contentType: "IMAGE", alt: alt || "", filename: `generated-${Date.now()}.${ext}` }] }, fetchFn);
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
 * Stores image bytes the extension made (the straightened product shot) in Shopify Files.
 * The body streams straight through to Shopify's staged upload, so the Worker does no pixel work.
 */
export async function uploadImage(env, body, { contentType = "image/jpeg", size, alt } = {}, fetchFn = fetch) {
  if (!/^image\/(jpeg|png|webp)$/.test(contentType)) throw new Error("Only JPEG, PNG or WebP");
  const ext = contentType.split("/")[1].replace("jpeg", "jpg");
  const d = await gql(env, `mutation($input: [StagedUploadInput!]!) { stagedUploadsCreate(input: $input) { stagedTargets { url resourceUrl parameters { name value } } userErrors { field message } } }`,
    { input: [{ resource: "IMAGE", filename: `generated-${Date.now()}.${ext}`, mimeType: contentType, httpMethod: "PUT", ...(size ? { fileSize: String(size) } : {}) }] }, fetchFn);
  const errs = d.stagedUploadsCreate.userErrors;
  if (errs.length) throw new Error(`Shopify upload: ${errs.map((e) => e.message).join("; ")}`);
  const t = d.stagedUploadsCreate.stagedTargets[0];
  const headers = { "Content-Type": contentType };
  for (const p of t.parameters || []) headers[p.name] = p.value;
  const put = await fetchFn(t.url, { method: "PUT", headers, body });
  if (!put.ok) throw new Error(`Shopify upload failed (${put.status})`);
  const stored = await storeInShopify(env, t.resourceUrl, alt, fetchFn, ext);
  return { url: stored.url, width: stored.width, height: stored.height };
}

/**
 * kind "cutout": background removed and stored, nothing else (the extension straightens it).
 * kind "label": front-label close-up of an already clean product shot.
 * kind "product": cutout, squared on white, plus the front-label close-up.
 * kind "back": cutout, squared on white.
 * kind "check": OCR only, to guess whether a photo is a back label.
 */
export async function processImage(env, { src, kind, alt }, fetchFn = fetch) {
  if (!env.REPLICATE_API_TOKEN) throw new Error("Background removal isn't set up yet (REPLICATE_API_TOKEN)");
  if (!/^https:\/\//i.test(src || "")) throw new Error("Image must be an https URL");
  const florence = env.OCR_MODEL || "lucataco/florence-2-large";

  if (kind === "check") {
    // One OCR-with-regions call tells us: back label (words), label close-up (text fills the frame), tilt (text angle).
    const [out, size] = await Promise.all([
      replicateRun(env, florence, { image: src, task_input: "OCR with Region" }, fetchFn),
      imageSize(src, fetchFn),
    ]);
    const text = ocrText(out);
    const c = classifyPhoto({ text, quads: parseOcrQuads(out), w: size?.w, h: size?.h });
    return { src, back: c.kind === "back", photo: c.kind, angle: c.angle, score: c.score, text: text.slice(0, 400), abv: findMakerAbv(text), warnings: findMakerWarnings(text) };
  }

  if (kind === "label") {
    const size = await imageSize(src, fetchFn);
    if (!size) throw new Error("Couldn't read the photo size");
    let boxes = [];
    const notes = [];
    try {
      boxes = parseOcrBoxes(await replicateRun(env, florence, { image: src, task_input: "OCR with Region" }, fetchFn));
    } catch (e) {
      notes.push(`Label finder failed, cropped the middle of the bottle: ${String(e.message || e).slice(0, 120)}`);
    }
    return { src, label: cropUrl(src, labelRegion(boxes, size.w, size.h)), notes };
  }

  const notes = [];
  let cutout = "";
  try {
    cutout = outputUrl(await replicateRun(env, env.BG_MODEL || "men1scus/birefnet", { image: src }, fetchFn));
  } catch (e) {
    notes.push(`Background removal failed, used the original: ${String(e.message || e).slice(0, 160)}`);
  }
  const stored = await storeInShopify(env, cutout || src, alt, fetchFn);
  if (kind === "cutout") return { src, cutout: Boolean(cutout), url: stored.url, width: stored.width, height: stored.height, notes };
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
