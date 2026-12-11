// Verifies the Shopify session token (a JWT signed HS256 with the app's client secret)
// that the admin extension sends from shopify.auth.idToken().
const enc = new TextEncoder();

function b64urlToBytes(s) {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function verifySessionToken(token, { secret, clientId, shop, now = Date.now() / 1000 }) {
  if (!token || !secret) return { ok: false, reason: "missing token or secret" };
  const parts = token.split(".");
  if (parts.length !== 3) return { ok: false, reason: "malformed token" };
  let header, payload;
  try {
    header = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[0])));
    payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[1])));
  } catch {
    return { ok: false, reason: "malformed token" };
  }
  if (header.alg !== "HS256") return { ok: false, reason: "bad alg" };
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const valid = await crypto.subtle.verify("HMAC", key, b64urlToBytes(parts[2]), enc.encode(`${parts[0]}.${parts[1]}`));
  if (!valid) return { ok: false, reason: "bad signature" };
  const leeway = 10;
  if (typeof payload.exp !== "number" || payload.exp + leeway < now) return { ok: false, reason: "expired" };
  if (typeof payload.nbf === "number" && payload.nbf - leeway > now) return { ok: false, reason: "not yet valid" };
  if (payload.aud !== clientId) return { ok: false, reason: "wrong app" };
  const dest = String(payload.dest || "").replace(/^https?:\/\//, "").replace(/\/+$/, "");
  if (dest !== shop) return { ok: false, reason: "wrong store" };
  return { ok: true, payload };
}
