import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { verifySessionToken } from "../src/auth.js";

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function sign(payload, secret = "s3cret", alg = "HS256") {
  const h = b64({ alg, typ: "JWT" }), p = b64(payload);
  const sig = createHmac("sha256", secret).update(`${h}.${p}`).digest("base64url");
  return `${h}.${p}.${sig}`;
}
const now = 1_800_000_000;
const opts = { secret: "s3cret", clientId: "abc", shop: "x.myshopify.com", now };
const good = { aud: "abc", dest: "https://x.myshopify.com", exp: now + 60, nbf: now - 5 };

test("accepts a valid token", async () => assert.equal((await verifySessionToken(sign(good), opts)).ok, true));
test("rejects bad signature", async () => assert.equal((await verifySessionToken(sign(good, "other"), opts)).reason, "bad signature"));
test("rejects expired", async () => assert.equal((await verifySessionToken(sign({ ...good, exp: now - 60 }), opts)).reason, "expired"));
test("rejects other app", async () => assert.equal((await verifySessionToken(sign({ ...good, aud: "zzz" }), opts)).reason, "wrong app"));
test("rejects other store", async () => assert.equal((await verifySessionToken(sign({ ...good, dest: "https://y.myshopify.com" }), opts)).reason, "wrong store"));
test("rejects missing", async () => assert.equal((await verifySessionToken("", opts)).ok, false));
test("rejects alg none", async () => assert.equal((await verifySessionToken(sign(good, "s3cret", "none"), opts)).reason, "bad alg"));
