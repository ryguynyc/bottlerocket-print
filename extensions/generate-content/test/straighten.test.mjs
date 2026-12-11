import test from "node:test";
import assert from "node:assert/strict";
import { maskAngle, shouldRotate, straightenRgba, decodePng, encodePngRgb } from "../src/pixels.js";

// A 40x160 "bottle" rotated clockwise by `deg` (screen coords, y down), drawn into a 300x300 alpha mask.
function bottle(deg) {
  const W = 300, H = 300, data = new Uint8ClampedArray(W * H * 4);
  const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const dx = x - 150, dy = y - 150;
    // rotate the point back (counter-clockwise) and test against the upright rectangle
    const ux = dx * c + dy * s, uy = -dx * s + dy * c;
    if (Math.abs(ux) <= 20 && Math.abs(uy) <= 80) data[(y * W + x) * 4 + 3] = 255; // black, opaque
  }
  return { data, width: W, height: H };
}

test("maskAngle finds the clockwise tilt", () => {
  for (const d of [0, 12, -20, 35]) {
    const a = maskAngle(bottle(d));
    assert.ok(Math.abs(a.tilt - d) < 1.5, `tilt ${d} -> ${a.tilt}`);
    assert.ok(a.elong > 3);
  }
});

test("shouldRotate: only leaning, elongated shapes", () => {
  assert.equal(shouldRotate({ tilt: 1, elong: 4 }), false);
  assert.equal(shouldRotate({ tilt: 20, elong: 4 }), true);
  assert.equal(shouldRotate({ tilt: 20, elong: 1.2 }), false);
  assert.equal(shouldRotate({ tilt: 70, elong: 4 }), false);
});

test("straightenRgba: a tilted bottle comes out upright and fills 85% of the height", () => {
  const out = straightenRgba(bottle(25), { size: 200 });
  assert.equal(out.rotated, 25);
  // treat non-white output pixels as the mask
  const W = 200, data = new Uint8ClampedArray(W * W * 4);
  let top = W, bottom = -1;
  for (let i = 0; i < W * W; i++) {
    const dark = out.rgb[i * 3] < 128;
    data[i * 4 + 3] = dark ? 255 : 0;
    if (dark) { const y = Math.floor(i / W); top = Math.min(top, y); bottom = Math.max(bottom, y); }
  }
  assert.ok(Math.abs(maskAngle({ data, width: W, height: W }).tilt) < 1.5);
  assert.ok(Math.abs((bottom - top + 1) / W - 0.85) < 0.03, `height share ${(bottom - top + 1) / W}`);
});

test("PNG round trip", () => {
  const rgb = new Uint8Array(3 * 3 * 3).map((_, i) => (i * 37) % 256);
  const img = decodePng(encodePngRgb(rgb, 3, 3));
  assert.equal(img.width, 3);
  assert.deepEqual([...img.data.slice(0, 8)], [rgb[0], rgb[1], rgb[2], 255, rgb[3], rgb[4], rgb[5], 255]);
});
