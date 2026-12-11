// Straightens a cut-out product photo in the browser (OffscreenCanvas), since Shopify's CDN
// can't rotate and the bridge Worker can't do pixel work. Reads the bottle's long axis from
// the cut-out's alpha mask, rotates it upright, trims it and centres it on a white square at
// 85% height (the store's product photo standard).

/** Clockwise tilt of the long axis from vertical (degrees, + = top leans right) and how elongated the shape is. */
export function maskAngle({ data, width, height }, threshold = 128) {
  let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] < threshold) continue;
      n++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
    }
  }
  if (n < 50) return { tilt: 0, elong: 1, n };
  const mx = sx / n, my = sy / n;
  const cxx = sxx / n - mx * mx, cyy = syy / n - my * my, cxy = sxy / n - mx * my;
  const theta = 0.5 * Math.atan2(2 * cxy, cxx - cyy); // long axis, from the x axis (y points down)
  const d = Math.sqrt(((cxx - cyy) / 2) ** 2 + cxy ** 2);
  const l1 = (cxx + cyy) / 2 + d, l2 = Math.max((cxx + cyy) / 2 - d, 1e-6);
  // Clockwise tilt of the top from vertical: the long axis sits at (tilt - 90) degrees, modulo 180.
  let tilt = (theta * 180) / Math.PI + 90;
  if (tilt > 90) tilt -= 180;
  return { tilt, elong: Math.sqrt(l1 / l2), n };
}

/** Bounding box of the opaque pixels, or null. */
export function alphaBox({ data, width, height }, threshold = 128) {
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] < threshold) continue;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
  }
  return x1 < 0 ? null : { x0, y0, x1: x1 + 1, y1: y1 + 1 };
}

/** Only bottle- or can-shaped cut-outs get rotated: clearly longer than wide, and leaning but not lying down. */
export const shouldRotate = ({ tilt, elong }) => Math.abs(tilt) >= 2 && Math.abs(tilt) <= 45 && elong >= 1.6;

export const canStraighten = () => typeof OffscreenCanvas !== 'undefined' && typeof createImageBitmap !== 'undefined';

function small(bmpOrCanvas, w, h, max = 480) {
  const k = Math.min(1, max / Math.max(w, h));
  const c = new OffscreenCanvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
  const ctx = c.getContext('2d');
  ctx.drawImage(bmpOrCanvas, 0, 0, c.width, c.height);
  return { img: ctx.getImageData(0, 0, c.width, c.height), k };
}

/** Returns { blob, rotated } (a 2000px JPEG on white), or null if this browser can't do it. */
export async function straightenToSquare(url, { size = 2000, fill = 0.85 } = {}) {
  if (!canStraighten()) return null;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Couldn't load the cut-out (${res.status})`);
  const bmp = await createImageBitmap(await res.blob());
  const { width: w, height: h } = bmp;

  const a = maskAngle(small(bmp, w, h).img);
  const rotate = shouldRotate(a) ? -a.tilt : 0;

  // Rotate onto a canvas big enough for any angle, with transparent edges.
  const D = Math.ceil(Math.hypot(w, h));
  const rot = new OffscreenCanvas(D, D);
  const rc = rot.getContext('2d');
  rc.imageSmoothingQuality = 'high';
  rc.translate(D / 2, D / 2);
  rc.rotate((rotate * Math.PI) / 180);
  rc.drawImage(bmp, -w / 2, -h / 2);

  // Trim to the product (faint shadow pixels below the threshold don't count).
  const s = small(rot, D, D, 600);
  const b = alphaBox(s.img, 96);
  if (!b) throw new Error('The cut-out is empty');
  const bx = b.x0 / s.k, by = b.y0 / s.k, bw = (b.x1 - b.x0) / s.k, bh = (b.y1 - b.y0) / s.k;

  // Centre on white: product 85% of the height (or 90% of the width for wide items).
  const out = new OffscreenCanvas(size, size);
  const oc = out.getContext('2d');
  oc.fillStyle = '#ffffff';
  oc.fillRect(0, 0, size, size);
  oc.imageSmoothingQuality = 'high';
  const scale = Math.min((size * fill) / bh, (size * 0.9) / bw);
  const dw = bw * scale, dh = bh * scale;
  oc.drawImage(rot, bx, by, bw, bh, (size - dw) / 2, (size - dh) / 2, dw, dh);
  const blob = await out.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
  return { blob, rotated: Math.round(rotate) };
}
