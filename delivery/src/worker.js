// Cloudflare Worker: Shopify carrier-service callback for Bottlerocket Dry delivery.
// Shopify POSTs { rate: { destination, items, ... } } and expects { rates: [...] }.
import { handleRateRequest, CONFIG } from "./rates.js";

async function geocode(text) {
  const url = `https://geosearch.planninglabs.nyc/v2/search?size=1&text=${encodeURIComponent(text)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(CONFIG.geocodeTimeoutMs) });
  if (!res.ok) return null;
  const f = (await res.json()).features?.[0];
  if (!f) return null;
  const [lng, lat] = f.geometry.coordinates;
  return { lng, lat, borough: f.properties.borough, housenumber: String(f.properties.housenumber || "") };
}

export default {
  async fetch(request) {
    if (request.method === "GET") return new Response("Bottlerocket delivery rates: OK");
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
    let body;
    try {
      body = await request.json();
    } catch {
      return new Response("Bad JSON", { status: 400 });
    }
    let out;
    try {
      out = await handleRateRequest(body, geocode);
    } catch (e) {
      // Shopify Shipping's UPS rate still shows, so checkout always has a way to ship.
      console.error(e);
      out = { rates: [] };
    }
    return Response.json(out);
  },
};
