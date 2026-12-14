// Cloudflare Worker: lets the "Generate content" admin action call the Bottlerocket Dry
// generator engine (dry-generate) without the engine key ever reaching the browser.
// The extension sends a Shopify session token; we verify it, then forward the request
// with the engine key kept as a Worker secret (GENERATOR_API_KEY).
import { verifySessionToken } from "./auth.js";
import { applyMakerAbv, pageText } from "./abv.js";
import { applyMakerWarnings } from "./warnings.js";
import { mismatchName, sameProduct } from "./match.js";
import { cleanHints } from "./photohints.js";
import { applyPressCheck, firstUrl } from "./press.js";
import { processImage, uploadImage } from "./images.js";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
  "Access-Control-Max-Age": "86400",
};
const json = (obj, status = 200) => Response.json(obj, { status, headers: CORS });

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { headers: CORS });
    if (request.method === "GET") {
      return json({ ok: true, service: "bottlerocket-generator", configured: Boolean(env.GENERATOR_API_KEY && env.SHOPIFY_CLIENT_SECRET), images: Boolean(env.REPLICATE_API_TOKEN), photos_on_save: Boolean(env.GH_DISPATCH_TOKEN) });
    }
    if (request.method !== "POST") return json({ status: "error", message: "Method not allowed" }, 405);

    const token = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const auth = await verifySessionToken(token, { secret: env.SHOPIFY_CLIENT_SECRET, clientId: env.CLIENT_ID, shop: env.SHOP });
    if (!auth.ok) return json({ status: "error", message: `Not authorized (${auth.reason})` }, 401);
    const path = new URL(request.url).pathname.replace(/\/+$/, "");
    if (path === "/upload") {
      const size = Number(request.headers.get("content-length") || 0);
      if (size > 15_000_000) return json({ status: "error", message: "Image too big" }, 413);
      try {
        const alt = new URL(request.url).searchParams.get("alt") || "";
        return json({ status: "success", ...(await uploadImage(env, await request.arrayBuffer(), { contentType: request.headers.get("content-type") || "image/jpeg", size, alt })) });
      } catch (e) {
        return json({ status: "error", message: String(e.message || e).slice(0, 300) }, 502);
      }
    }
    if (path === "/photos") {
      // Start the 5-photo job for one product right away (instead of waiting for the 10-minute schedule).
      let b;
      try { b = await request.json(); } catch { return json({ status: "error", message: "Bad JSON" }, 400); }
      const handle = String(b.handle || "");
      if (!/^[a-z0-9][a-z0-9-]{0,254}$/.test(handle)) return json({ status: "error", message: "Bad handle" }, 400);
      // mode batch = the 5-photo set (Generate starts it before Save, with what it found); maps = only the map (origin typed in).
      const mode = b.mode === "maps" ? "maps" : "batch";
      const hints = cleanHints(b.hints);
      if (!env.GH_DISPATCH_TOKEN) return json({ status: "success", started: false, reason: "no GitHub token: the 10-minute schedule picks it up" });
      const r = await fetch("https://api.github.com/repos/ryguynyc/bottlerocket-print/actions/workflows/photos.yml/dispatches", {
        method: "POST",
        headers: { authorization: `Bearer ${env.GH_DISPATCH_TOKEN}`, accept: "application/vnd.github+json", "user-agent": "bottlerocket-generator", "content-type": "application/json" },
        body: JSON.stringify({ ref: "main", inputs: { mode, handles: handle, hints: JSON.stringify(hints) } }),
      });
      return json({ status: "success", started: r.status === 204, ...(r.status === 204 ? {} : { reason: `GitHub answered ${r.status}` }) });
    }
    if (path === "/images") {
      let b;
      try { b = await request.json(); } catch { return json({ status: "error", message: "Bad JSON" }, 400); }
      if (!["product", "back", "check", "cutout", "label"].includes(b.kind)) return json({ status: "error", message: "kind must be product, back, check, cutout or label" }, 400);
      try {
        return json({ status: "success", ...(await processImage(env, b)) });
      } catch (e) {
        return json({ status: "error", message: String(e.message || e).slice(0, 300) }, 502);
      }
    }
    if (!env.GENERATOR_API_KEY) return json({ status: "error", message: "Generator key not set up yet (GENERATOR_API_KEY)" }, 500);

    let body;
    try { body = await request.json(); } catch { return json({ status: "error", message: "Bad JSON" }, 400); }
    // Only pass through the engine inputs we use.
    const fwd = {};
    for (const k of ["product_name", "product_url", "research_notes", "paygo_record"]) if (body[k]) fwd[k] = body[k];
    if (!fwd.product_name && !fwd.product_url) return json({ status: "error", message: "Needs a product name or a brand page URL" }, 400);

    try {
      const ask = (payload) => fetch(env.ENGINE_URL, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": env.GENERATOR_API_KEY },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(150_000),
      });
      let res = await ask(fwd);
      let text = await res.text();
      let out;
      try { out = JSON.parse(text); } catch { out = null; }
      // Name differs from the maker's own product name: trust the link when the typed words fit it.
      const pageName = out && out.status !== "success" ? mismatchName(out) : null;
      if (pageName && fwd.product_url) {
        if (sameProduct(fwd.product_name, fwd.product_url, pageName)) {
          const { product_name, ...linkOnly } = fwd;
          res = await ask(linkOnly);
          text = await res.text();
          try { out = JSON.parse(text); } catch { out = null; }
        } else {
          return json({ status: "error", message: `The maker's page is for "${pageName}", which doesn't look like "${fwd.product_name}". If it is the same product, change the name to match the page (brand and name), or clear the link to let the generator search.` }, 422);
        }
      }
      if (!out || out.status !== "success") return new Response(text, { status: res.status, headers: { ...CORS, "content-type": "application/json" } });
      // ABV and Be Aware only from the maker: its own page (label photos are read in the photo check).
      const makerUrl = out.data?.url_key_Text || out.discovered_url || fwd.product_url || "";
      let makerText = "", makerRead = false;
      if (/^https:\/\//i.test(makerUrl)) {
        try {
          const p = await fetch(makerUrl, { headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36" }, signal: AbortSignal.timeout(12_000) });
          if (p.ok) { makerText = pageText(await p.text()); makerRead = true; }
        } catch { /* left blank below */ }
      }
      // Press quote: kept only when its words are on the maker's page or the press link.
      let pressText = "";
      const pressUrl = firstUrl(out.data?.product_Press);
      if (pressUrl) {
        try {
          const p = await fetch(pressUrl, { headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36" }, signal: AbortSignal.timeout(10_000) });
          if (p.ok) pressText = pageText(await p.text());
        } catch { /* not found below */ }
      }
      applyPressCheck(out, [makerText, pressText]);
      return json(applyMakerWarnings(applyMakerAbv(out, makerText, makerRead), makerText, makerRead));
    } catch (e) {
      return json({ status: "error", message: `Generator didn't answer: ${String(e).slice(0, 200)}` }, 502);
    }
  },
};
