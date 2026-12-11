import test from "node:test";
import assert from "node:assert/strict";
import { maskAngle, alphaBox, shouldRotate } from "../src/straighten.js";

// A 40x160 "bottle" rotated clockwise by `deg` (screen coords, y down), drawn into a 300x300 alpha mask.
function bottle(deg) {
  const W = 300, H = 300, data = new Uint8ClampedArray(W * H * 4);
  const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const dx = x - 150, dy = y - 150;
    // rotate the point back (counter-clockwise) and test against the upright rectangle
    const ux = dx * c + dy * s, uy = -dx * s + dy * c;
    if (Math.abs(ux) <= 20 && Math.abs(uy) <= 80) data[(y * W + x) * 4 + 3] = 255;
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

test("alphaBox trims to the opaque pixels", () => {
  const b = alphaBox(bottle(0));
  assert.deepEqual([b.x0, b.y0, b.x1, b.y1], [130, 70, 171, 231]);
});
