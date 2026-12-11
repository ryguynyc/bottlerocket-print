// Pure-JS image work for the product shot, because the admin extension sandbox has no canvas:
// decode the cut-out PNG, find the bottle's tilt from its alpha mask, rotate it upright, trim it,
// centre it on white at 85% height, and encode a PNG. No browser image APIs needed.
import inflate from 'tiny-inflate';

// ── PNG decode (8-bit, non-interlaced; grey, RGB, palette, grey+alpha, RGBA) ──
export function decodePng(buf) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (b[0] !== 0x89 || b[1] !== 0x50 || b[2] !== 0x4e || b[3] !== 0x47) throw new Error('Not a PNG');
  const u32 = (i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
  let i = 8, w = 0, h = 0, depth = 0, type = 0, interlace = 0, palette = null, trns = null;
  const idat = [];
  let idatLen = 0;
  while (i < b.length) {
    const len = u32(i), t = String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7]), d = i + 8;
    if (t === 'IHDR') { w = u32(d); h = u32(d + 4); depth = b[d + 8]; type = b[d + 9]; interlace = b[d + 12]; }
    else if (t === 'PLTE') palette = b.subarray(d, d + len);
    else if (t === 'tRNS') trns = b.subarray(d, d + len);
    else if (t === 'IDAT') { idat.push(b.subarray(d, d + len)); idatLen += len; }
    else if (t === 'IEND') break;
    i = d + len + 4;
  }
  if (depth !== 8 || interlace) throw new Error(`Unsupported PNG (depth ${depth}, interlace ${interlace})`);
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  if (!ch) throw new Error(`Unsupported PNG colour type ${type}`);
  const z = new Uint8Array(idatLen);
  let o = 0;
  for (const part of idat) { z.set(part, o); o += part.length; }
  const stride = w * ch;
  const raw = new Uint8Array(h * (stride + 1));
  inflate(z.subarray(2), raw); // skip the 2-byte zlib header

  // Undo the per-row filters in place, into px.
  const px = new Uint8Array(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, row = y * stride, up = row - stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? px[row + x - ch] : 0, c = y ? px[up + x] : 0, d = x >= ch && y ? px[up + x - ch] : 0;
      let v = raw[src + x];
      if (f === 1) v += a;
      else if (f === 2) v += c;
      else if (f === 3) v += (a + c) >> 1;
      else if (f === 4) { const p = a + c - d, pa = Math.abs(p - a), pb = Math.abs(p - c), pc = Math.abs(p - d); v += pa <= pb && pa <= pc ? a : pb <= pc ? c : d; }
      px[row + x] = v & 255;
    }
  }
  const data = new Uint8ClampedArray(w * h * 4);
  for (let p = 0, q = 0; p < w * h; p++, q += ch) {
    let r, g, bl, al = 255;
    if (type === 6) { r = px[q]; g = px[q + 1]; bl = px[q + 2]; al = px[q + 3]; }
    else if (type === 2) { r = px[q]; g = px[q + 1]; bl = px[q + 2]; }
    else if (type === 4) { r = g = bl = px[q]; al = px[q + 1]; }
    else if (type === 0) { r = g = bl = px[q]; }
    else { const k = px[q]; r = palette[k * 3]; g = palette[k * 3 + 1]; bl = palette[k * 3 + 2]; al = trns && k < trns.length ? trns[k] : 255; }
    data[p * 4] = r; data[p * 4 + 1] = g; data[p * 4 + 2] = bl; data[p * 4 + 3] = al;
  }
  return { data, width: w, height: h };
}

// ── PNG encode (RGB, stored deflate blocks: no compressor needed; Shopify recompresses) ──
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(bytes, start, end) { let c = 0xffffffff; for (let i = start; i < end; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

export function encodePngRgb(rgb, w, h) {
  const stride = w * 3, rawLen = h * (stride + 1);
  const blocks = Math.ceil(rawLen / 65535);
  const zLen = 2 + rawLen + blocks * 5 + 4;
  const out = new Uint8Array(8 + 25 + 12 + zLen + 12);
  const put32 = (i, v) => { out[i] = v >>> 24; out[i + 1] = (v >>> 16) & 255; out[i + 2] = (v >>> 8) & 255; out[i + 3] = v & 255; };
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  let p = 8;
  put32(p, 13); out.set([73, 72, 68, 82], p + 4); put32(p + 8, w); put32(p + 12, h); out.set([8, 2, 0, 0, 0], p + 16);
  put32(p + 21, crc32(out, p + 4, p + 21)); p += 25;
  put32(p, zLen); out.set([73, 68, 65, 84], p + 4);
  const dStart = p + 4;
  let q = p + 8;
  out[q++] = 0x78; out[q++] = 0x01;
  let a = 1, bsum = 0, written = 0, y = 0, x = -1; // x = -1 means the row's filter byte
  for (let k = 0; k < blocks; k++) {
    const n = Math.min(65535, rawLen - written);
    out[q++] = k === blocks - 1 ? 1 : 0; out[q++] = n & 255; out[q++] = n >>> 8; out[q++] = ~n & 255; out[q++] = (~n >>> 8) & 255;
    for (let j = 0; j < n; j++) {
      const v = x < 0 ? 0 : rgb[y * stride + x];
      out[q++] = v; a = (a + v) % 65521; bsum = (bsum + a) % 65521;
      if (++x === stride) { x = -1; y++; }
    }
    written += n;
  }
  put32(q, ((bsum << 16) | a) >>> 0); q += 4;
  put32(q, crc32(out, dStart, q)); q += 4;
  put32(q, 0); out.set([73, 69, 78, 68], q + 4); put32(q + 8, crc32(out, q + 4, q + 8));
  return out;
}

// ── Geometry ──
/** Clockwise tilt of the long axis from vertical (degrees, + = top leans right) and how elongated the shape is. */
export function maskAngle({ data, width, height }, threshold = 128, step = 1) {
  let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      if (data[(y * width + x) * 4 + 3] < threshold) continue;
      n++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
    }
  }
  if (n < 50) return { tilt: 0, elong: 1, n };
  const mx = sx / n, my = sy / n;
  const cxx = sxx / n - mx * mx, cyy = syy / n - my * my, cxy = sxy / n - mx * my;
  const theta = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
  const d = Math.sqrt(((cxx - cyy) / 2) ** 2 + cxy ** 2);
  const l1 = (cxx + cyy) / 2 + d, l2 = Math.max((cxx + cyy) / 2 - d, 1e-6);
  // The long axis sits at (tilt - 90) degrees, modulo 180.
  let tilt = (theta * 180) / Math.PI + 90;
  if (tilt > 90) tilt -= 180;
  return { tilt, elong: Math.sqrt(l1 / l2), n };
}

/** Only bottle- or can-shaped cut-outs get rotated: clearly longer than wide, and leaning but not lying down. */
export const shouldRotate = ({ tilt, elong }) => Math.abs(tilt) >= 2 && Math.abs(tilt) <= 45 && elong >= 1.6;

/**
 * Rotates the cut-out upright (if it leans), trims it to the opaque pixels and centres it on a white
 * size x size canvas at `fill` of the height (or 90% of the width for wide items). Returns RGB bytes.
 */
export function straightenRgba(img, { size = 1600, fill = 0.85, threshold = 96 } = {}) {
  const { data, width: w, height: h } = img;
  const step = Math.max(1, Math.floor(Math.max(w, h) / 500));
  const a = maskAngle(img, 128, step);
  const rot = shouldRotate(a) ? a.tilt : 0; // rotate counter-clockwise by the tilt
  const r = (rot * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  const cx = w / 2, cy = h / 2;
  // Upright position of a source point: rotate counter-clockwise by rot around the centre.
  const fwd = (x, y) => [c * (x - cx) + s * (y - cy), -s * (x - cx) + c * (y - cy)];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let y = 0; y < h; y += step) {
    for (let x = 0; x < w; x += step) {
      if (data[(y * w + x) * 4 + 3] < threshold) continue;
      const [u, v] = fwd(x, y);
      if (u < x0) x0 = u; if (u > x1) x1 = u; if (v < y0) y0 = v; if (v > y1) y1 = v;
    }
  }
  if (!Number.isFinite(x0)) throw new Error('The cut-out is empty');
  x0 -= step; y0 -= step; x1 += step; y1 += step;
  const bw = x1 - x0, bh = y1 - y0;
  const k = Math.min((size * fill) / bh, (size * 0.9) / bw); // output px per upright px
  const ux = (x0 + x1) / 2, uy = (y0 + y1) / 2;
  const out = new Uint8Array(size * size * 3).fill(255);
  for (let oy = 0; oy < size; oy++) {
    const v = uy + (oy + 0.5 - size / 2) / k;
    for (let ox = 0; ox < size; ox++) {
      const u = ux + (ox + 0.5 - size / 2) / k;
      // Back to source: rotate clockwise by rot.
      const sx = c * u - s * v + cx - 0.5, sy = s * u + c * v + cy - 0.5;
      if (sx < -1 || sy < -1 || sx > w || sy > h) continue;
      const fx = Math.floor(sx), fy = Math.floor(sy), dx = sx - fx, dy = sy - fy;
      let R = 0, G = 0, B = 0, A = 0;
      for (let j = 0; j < 2; j++) {
        const yy = fy + j;
        if (yy < 0 || yy >= h) continue;
        for (let i = 0; i < 2; i++) {
          const xx = fx + i;
          if (xx < 0 || xx >= w) continue;
          const wgt = (i ? dx : 1 - dx) * (j ? dy : 1 - dy), p = (yy * w + xx) * 4, al = data[p + 3] * wgt;
          R += data[p] * al; G += data[p + 1] * al; B += data[p + 2] * al; A += al;
        }
      }
      if (A <= 0) continue;
      const alpha = Math.min(1, A / 255), q = (oy * size + ox) * 3;
      // Faint shadow left in the cut-out is dropped instead of tinting the white.
      if (alpha < threshold / 255 / 2) continue;
      out[q] = Math.round((R / A) * alpha + 255 * (1 - alpha));
      out[q + 1] = Math.round((G / A) * alpha + 255 * (1 - alpha));
      out[q + 2] = Math.round((B / A) * alpha + 255 * (1 - alpha));
    }
  }
  return { rgb: out, size, rotated: Math.round(rot) };
}

/** Cut-out URL (Shopify CDN, PNG with alpha) -> straightened PNG bytes on white. */
export async function straightenFromUrl(url, { size = 1600 } = {}) {
  const src = url + (url.includes('?') ? '&' : '?') + 'width=1600&format=png';
  const res = await fetch(src);
  if (!res.ok) throw new Error(`Couldn't load the cut-out (${res.status})`);
  const img = decodePng(new Uint8Array(await res.arrayBuffer()));
  const { rgb, rotated } = straightenRgba(img, { size });
  return { bytes: encodePngRgb(rgb, size, size), rotated };
}
