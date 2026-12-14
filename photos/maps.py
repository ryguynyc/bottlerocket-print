"""Origin maps in the store's style: the country (or the region, when one is given and known) as one flat
shape in the category colour, the name in white Bebas Neue caps on it, 1440 wide on transparent.
Colours were sampled from the existing migration maps (files *__<palette>.png); RTD is the left-to-right
rainbow of the other category colours. Shapes come from Natural Earth (public domain)."""
import json
import math
import os
import re
import unicodedata

import numpy as np
import requests
from PIL import Image, ImageDraw, ImageFont

NE = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/"
FONT_URL = "https://raw.githubusercontent.com/google/fonts/main/ofl/bebasneue/BebasNeue-Regular.ttf"
CACHE = os.environ.get("MAP_CACHE", "/tmp/ne")

# Sampled from the existing maps (exact RGB of their fill).
PALETTE = {
    "red_wine": (86, 14, 120), "rose": (185, 27, 141), "white_wine": (140, 209, 0), "spirits": (27, 187, 255),
    "beer": (255, 117, 31), "tea_kombucha": (204, 101, 0),
}
RTD_STOPS = [(86, 14, 120), (185, 27, 141), (140, 209, 0), (27, 187, 255), (255, 117, 31)]
ALIASES = {"usa": "united states of america", "us": "united states of america", "united states": "united states of america",
           "uk": "united kingdom", "england": "united kingdom", "scotland": "united kingdom", "wales": "united kingdom",
           "czech republic": "czechia", "holland": "netherlands", "the netherlands": "netherlands"}
W, H = 1440, 1080


def _get(name, url):
    os.makedirs(CACHE, exist_ok=True)
    path = os.path.join(CACHE, name)
    if not os.path.exists(path):
        r = requests.get(url, timeout=300)
        r.raise_for_status()
        with open(path, "wb") as fh:
            fh.write(r.content)
    return path


def _key(s):
    s = unicodedata.normalize("NFKD", str(s)).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


_DATA = {}


def _features(kind):
    if kind not in _DATA:
        name = {"countries": "ne_50m_admin_0_countries.geojson", "admin1": "ne_10m_admin_1_states_provinces.geojson"}[kind]
        with open(_get(name, NE + name)) as fh:
            _DATA[kind] = json.load(fh)["features"]
    return _DATA[kind]


def find_country(name):
    k = ALIASES.get(_key(name), _key(name))
    for fields in (("NAME", "NAME_LONG", "ADMIN", "NAME_EN"), ("FORMAL_EN",)):  # territories share the SOVEREIGNT name: never match on it
        for f in _features("countries"):
            p = f["properties"]
            if k in {_key(p.get(x) or "") for x in fields}:
                return f
    return None


def find_region(country_feature, name):
    iso = country_feature["properties"].get("ADM0_A3")
    k = _key(name)
    for f in _features("admin1"):
        p = f["properties"]
        if p.get("adm0_a3") != iso:
            continue
        names = {_key(p.get(x) or "") for x in ("name", "name_en", "name_alt", "woe_name", "gn_name")}
        names |= {_key(n) for n in str(p.get("name_alt") or "").split("|")}
        if k in names:
            return f
    return None


def _rings(geom):
    polys = geom["coordinates"] if geom["type"] == "MultiPolygon" else [geom["coordinates"]]
    return [poly[0] for poly in polys]  # outer rings (holes are rare at this scale)


def _area(ring):
    return abs(sum(x0 * y1 - x1 * y0 for (x0, y0), (x1, y1) in zip(ring, ring[1:] + ring[:1]))) / 2


def _main_parts(rings):
    """Drops far-off islands and overseas territories: keeps parts near the largest one."""
    rings = sorted(rings, key=_area, reverse=True)
    big = rings[0]
    bx0, by0 = min(x for x, _ in big), min(y for _, y in big)
    bx1, by1 = max(x for x, _ in big), max(y for _, y in big)
    diag = math.hypot(bx1 - bx0, by1 - by0)
    keep = [big]
    for r in rings[1:]:
        if _area(r) < 0.002 * _area(big):
            continue
        cx, cy = sum(x for x, _ in r) / len(r), sum(y for _, y in r) / len(r)
        dx = max(bx0 - cx, 0, cx - bx1)
        dy = max(by0 - cy, 0, cy - by1)
        if math.hypot(dx, dy) <= 0.6 * diag:
            keep.append(r)
    return keep


def _fill(size, rings, palette):
    """Mask and colour layer for the shape, projected (equirectangular, x scaled by cos(latitude)), fitted in 1000x760."""
    lat0 = sum(y for r in rings for _, y in r) / sum(len(r) for r in rings)
    k = math.cos(math.radians(lat0))
    pts = [[(x * k, -y) for x, y in r] for r in rings]
    xs = [x for r in pts for x, _ in r]
    ys = [y for r in pts for _, y in r]
    sc = min(1000 / (max(xs) - min(xs)), 760 / (max(ys) - min(ys)))
    ox = (W - (max(xs) - min(xs)) * sc) / 2 - min(xs) * sc
    oy = (H - (max(ys) - min(ys)) * sc) / 2 - min(ys) * sc
    mask = Image.new("L", size, 0)
    d = ImageDraw.Draw(mask)
    for r in pts:
        d.polygon([(x * sc + ox, y * sc + oy) for x, y in r], fill=255)
    if palette == "rtd":
        box = mask.getbbox()
        grad = Image.new("RGB", size)
        g = ImageDraw.Draw(grad)
        for x in range(size[0]):
            t = min(max((x - box[0]) / max(1, box[2] - box[0]), 0), 1) * (len(RTD_STOPS) - 1)
            i = min(int(t), len(RTD_STOPS) - 2)
            f = t - i
            c = tuple(round(a + (b - a) * f) for a, b in zip(RTD_STOPS[i], RTD_STOPS[i + 1]))
            g.line((x, 0, x, size[1]), fill=c)
        color = grad
    else:
        color = Image.new("RGB", size, PALETTE.get(palette, PALETTE["red_wine"]))
    return mask, color


def _place_label(mask, text):
    """Largest Bebas Neue size whose text box fits fully inside the shape (horizontal), searched on a grid."""
    font_path = _get("BebasNeue-Regular.ttf", FONT_URL)
    m = np.asarray(mask) > 0
    ys, xs = np.where(m)
    cx, cy = xs.mean(), ys.mean()
    for size in range(150, 35, -6):
        font = ImageFont.truetype(font_path, size)
        x0, y0, x1, y1 = font.getbbox(text)
        tw, th = x1 - x0, y1 - y0
        pad = int(size * 0.18)
        best = None
        for py in range(0, mask.height - th, 12):
            for px in range(0, mask.width - tw, 12):
                a, b, c, d_ = px - pad, py - pad, px + tw + pad, py + th + pad
                if a < 0 or b < 0 or c >= mask.width or d_ >= mask.height:
                    continue
                if m[b, a] and m[b, c] and m[d_, a] and m[d_, c] and m[b:d_:6, a:c:6].all():
                    dist = (px + tw / 2 - cx) ** 2 + (py + th / 2 - cy) ** 2
                    if best is None or dist < best[0]:
                        best = (dist, px - x0, py - y0)
        if best:
            return font, best[1], best[2]
    return None


def draw_map(origin, palette):
    """origin: list like ["United States", "California"]. Returns (RGBA image 1440x1080, what it shows) or raises ValueError."""
    origin = [o for o in (origin or []) if o and str(o).strip()]
    if not origin:
        raise ValueError("no origin on the product")
    if "/" in origin[0]:
        raise ValueError(f'origin "{origin[0]}" names more than one country')
    country = find_country(origin[0])
    if not country:
        raise ValueError(f'country "{origin[0]}" not found in Natural Earth')
    shape, label = country, origin[0]
    for reg in origin[1:]:
        if "/" in reg:
            break
        f = find_region(country, reg)
        if f:
            shape, label = f, reg
            break
    rings = _main_parts(_rings(shape["geometry"]))
    mask, color = _fill((W, H), rings, palette)
    out = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    out.paste(color, (0, 0), mask)
    text = label.upper()
    placed = _place_label(mask, text)
    if placed:
        font, x, y = placed
        ImageDraw.Draw(out).text((x, y), text, font=font, fill=(255, 255, 255, 255))
    return out, label
