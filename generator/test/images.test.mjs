import test from "node:test";
import assert from "node:assert/strict";
import { parseOcrBoxes, labelRegion, squareUrl, cropUrl, looksLikeBack, outputUrl, ocrText, processImage } from "../src/images.js";

test("parses Florence quad boxes from a python-ish string", () => {
  const out = { text: "{'<OCR_WITH_REGION>': {'quad_boxes': [[10.5, 20, 110, 20, 110, 40, 10.5, 40], [30, 60, 90, 60, 90, 80, 30, 80]], 'labels': ['</s>ACME', 'TONIC']}}" };
  const b = parseOcrBoxes(out);
  assert.equal(b.length, 2);
  assert.deepEqual(b[0], { x0: 10.5, y0: 20, x1: 110, y1: 40 });
  assert.match(ocrText(out), /ACME/);
});

test("label region: square around text, inside the image", () => {
  const r = labelRegion([{ x0: 100, y0: 900, x1: 500, y1: 1100 }], 600, 1600);
  assert.equal(r.side, 520);
  assert.ok(r.left >= 0 && r.left + r.side <= 600);
  assert.ok(r.top <= 900 && r.top + r.side >= 1100);
});

test("label region falls back to the middle of a tall bottle", () => {
  const r = labelRegion([], 600, 1600);
  assert.equal(r.side, 540);
  assert.ok(r.top > 600);
});

test("label region clamps to image width", () => {
  const r = labelRegion([{ x0: 0, y0: 100, x1: 600, y1: 900 }], 600, 1600);
  assert.equal(r.side, 600);
  assert.equal(r.left, 0);
});

test("cdn urls", () => {
  assert.equal(squareUrl("https://cdn.shopify.com/a.png?v=1", 686, 1572), "https://cdn.shopify.com/a.png?v=1&width=1572&height=1572&pad_color=ffffff");
  assert.match(cropUrl("https://cdn.shopify.com/a.png?v=1", { left: 0, top: 700, side: 686 }), /crop=region&crop_left=0&crop_top=700&crop_width=686&crop_height=686&width=686&height=686/);
});

test("back label words", () => {
  assert.ok(looksLikeBack("Nutrition Facts Serving size 12 fl oz"));
  assert.ok(!looksLikeBack("ACME Tonic Botanical"));
});

test("output url shapes", () => {
  assert.equal(outputUrl("https://x/a.png"), "https://x/a.png");
  assert.equal(outputUrl(["https://x/b.png"]), "https://x/b.png");
  assert.equal(outputUrl({ image: "https://x/c.png" }), "https://x/c.png");
});

test("processImage end to end with fake Replicate + Shopify", async () => {
  const calls = [];
  const fake = async (url, init = {}) => {
    calls.push(url);
    const body = init.body && typeof init.body === "string" ? init.body : "";
    const ok = (j) => ({ ok: true, status: 200, json: async () => j });
    if (url.endsWith("/admin/oauth/access_token")) return ok({ access_token: "t", expires_in: 3600 });
    if (url.includes("api.replicate.com/v1/models/")) return ok({ latest_version: { id: "v1" } });
    if (url.endsWith("/v1/predictions")) {
      return JSON.parse(body).input.task_input
        ? ok({ status: "succeeded", output: { text: "{'<OCR_WITH_REGION>': {'quad_boxes': [[100,900,500,900,500,1100,100,1100]], 'labels': ['X']}}" } })
        : ok({ status: "succeeded", output: "https://replicate.delivery/cut.png" });
    }
    if (url.includes("/graphql.json")) {
      if (body.includes("fileCreate")) return ok({ data: { fileCreate: { files: [{ id: "gid://shopify/MediaImage/1" }], userErrors: [] } } });
      return ok({ data: { node: { fileStatus: "READY", image: { url: "https://cdn.shopify.com/c.png?v=2", width: 600, height: 1600 } } } });
    }
    throw new Error("unexpected " + url);
  };
  const env = { SHOP: "x.myshopify.com", CLIENT_ID: "c", SHOPIFY_CLIENT_SECRET: "s", REPLICATE_API_TOKEN: "r" };
  const res = await processImage(env, { src: "https://brand.com/bottle.jpg", kind: "product", alt: "ACME" }, fake);
  assert.equal(res.cutout, true);
  assert.equal(res.square, "https://cdn.shopify.com/c.png?v=2&width=1600&height=1600&pad_color=ffffff");
  assert.match(res.label, /crop_left=40&crop_top=740&crop_width=520/);
  assert.ok(calls.length < 50, "stays under the Worker subrequest limit");
});

test("Replicate 429 throttle: waits and retries instead of failing", async () => {
  let posts = 0;
  const real = globalThis.setTimeout;
  globalThis.setTimeout = (fn) => real(fn, 0);
  try {
    const fake = async (url, init = {}) => {
      const ok = (j, status = 200) => ({ ok: status < 400, status, json: async () => j, headers: { get: () => null } });
      if (url.includes("/v1/models/")) return ok({ latest_version: { id: "v9" } });
      if (url.endsWith("/v1/predictions")) {
        posts++;
        return posts < 3 ? ok({ detail: "Request was throttled.", retry_after: 1 }, 429) : ok({ status: "succeeded", output: { text: "Nutrition Facts Calories 70" } });
      }
      throw new Error("unexpected " + url);
    };
    const res = await processImage({ REPLICATE_API_TOKEN: "r" }, { src: "https://x/back.jpg", kind: "check" }, fake);
    assert.equal(res.back, true);
    assert.equal(posts, 3);
  } finally { globalThis.setTimeout = real; }
});

test("classifyPhoto: tilted, upright, close-up, back, scene", async () => {
  const { classifyPhoto, textAngle, imageSizeFromBytes } = await import("../src/images.js");
  const flat = [[400, 1000, 600, 1000, 600, 1040, 400, 1040], [410, 1060, 590, 1060, 590, 1090, 410, 1090]];
  const tilt = [[400, 1000, 600, 1080, 590, 1110, 390, 1030], [410, 1060, 590, 1130, 580, 1160, 400, 1090]];
  assert.ok(Math.abs(textAngle(tilt) - 21.8) < 1);
  assert.equal(classifyPhoto({ text: "ODDBIRD", quads: flat, w: 1000, h: 2000 }).kind, "upright");
  assert.equal(classifyPhoto({ text: "ODDBIRD", quads: tilt, w: 1000, h: 2000 }).kind, "tilted");
  assert.equal(classifyPhoto({ text: "ODDBIRD", quads: [[50, 300, 950, 300, 950, 400, 50, 400]], w: 1000, h: 1000 }).kind, "closeup");
  // A tall narrow bottle photo whose label spans most of the width is still a bottle shot.
  assert.equal(classifyPhoto({ text: "NEWBLOOD", quads: [[80, 1200, 420, 1200, 420, 1260, 80, 1260]], w: 500, h: 1500 }).kind, "upright");
  // A curved label reading 7° off isn't tilted.
  assert.equal(classifyPhoto({ text: "X", quads: [[400, 1000, 600, 1025, 600, 1065, 400, 1040]], w: 1000, h: 2000 }).kind, "upright");
  assert.equal(classifyPhoto({ text: "NUTRITION FACTS Calories", quads: flat, w: 1000, h: 2000 }).kind, "back");
  assert.equal(classifyPhoto({ text: "", quads: [], w: 1000, h: 2000 }).kind, "unknown");
  const up = classifyPhoto({ text: "x", quads: flat, w: 1000, h: 2000 }).score;
  const scene = classifyPhoto({ text: "x", quads: [[490, 1000, 510, 1000, 510, 1005, 490, 1005]], w: 1000, h: 2000 }).score;
  assert.ok(up > scene, "bigger label beats a scene shot");
  const png = new Uint8Array(32); png.set([0x89, 0x50, 0x4e, 0x47], 0); png.set([0, 0, 3, 0x20, 0, 0, 6, 0x40], 16);
  assert.deepEqual(imageSizeFromBytes(png), { w: 800, h: 1600 });
  const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8, 0x04, 0xb0, 0x03, 0x20, 3, 0, 0]);
  assert.deepEqual(imageSizeFromBytes(jpg), { w: 800, h: 1200 });
});

test("uploadImage: staged PUT then fileCreate", async () => {
  const { uploadImage } = await import("../src/images.js");
  const seen = [];
  const fake = async (url, init = {}) => {
    const body = typeof init.body === "string" ? init.body : "";
    const ok = (j) => ({ ok: true, status: 200, json: async () => j });
    seen.push((init.method || "GET") + " " + url);
    if (url.endsWith("/admin/oauth/access_token")) return ok({ access_token: "t", expires_in: 3600 });
    if (url.includes("/graphql.json")) {
      if (body.includes("stagedUploadsCreate")) return ok({ data: { stagedUploadsCreate: { stagedTargets: [{ url: "https://storage.example/put", resourceUrl: "https://storage.example/r", parameters: [{ name: "x-goog-acl", value: "private" }] }], userErrors: [] } } });
      if (body.includes("fileCreate")) { assert.match(body, /storage\.example\/r/); return ok({ data: { fileCreate: { files: [{ id: "gid://shopify/MediaImage/9" }], userErrors: [] } } }); }
      return ok({ data: { node: { fileStatus: "READY", image: { url: "https://cdn.shopify.com/s.jpg", width: 2000, height: 2000 } } } });
    }
    if (url === "https://storage.example/put") { assert.equal(init.headers["x-goog-acl"], "private"); return ok({}); }
    throw new Error("unexpected " + url);
  };
  const env = { SHOP: "x.myshopify.com", CLIENT_ID: "c", SHOPIFY_CLIENT_SECRET: "s" };
  const r = await uploadImage(env, new Uint8Array([1, 2, 3]), { contentType: "image/jpeg", size: 3 }, fake);
  assert.equal(r.url, "https://cdn.shopify.com/s.jpg");
  assert.ok(seen.some((x) => x.startsWith("PUT https://storage.example/put")));
});
