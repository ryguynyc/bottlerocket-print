"""Origin maps, one style for every product (RyanG: "I want it to be congruent"): a 2000 white square, the country
(or the US state for American products) as one flat shape in the category colour, fitted to the same box on every
map, and one horizontal Bebas Neue label in the same colour, always centred below it ("REGION, COUNTRY").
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
        name = {"countries": "ne_50m_admin_0_countries.geojson", "admin1": "ne_50m_admin_1_states_provinces_lakes.geojson",
                "countries10": "ne_10m_admin_0_countries.geojson"}[kind]
        with open(_get(name, NE + name)) as fh:
            _DATA[kind] = json.load(fh)["features"]
    return _DATA[kind]


def find_country(name, kind="countries"):
    k = ALIASES.get(_key(name), _key(name))
    for fields in (("NAME", "NAME_LONG", "ADMIN", "NAME_EN"), ("FORMAL_EN",)):  # territories share the SOVEREIGNT name: never match on it
        for f in _features(kind):
            p = f["properties"]
            if k in {_key(p.get(x) or "") for x in fields}:
                return f
    return None


def find_region(country_feature, name):
    """The region whose own name is `name`; alternate names only when no region is called that
    (Natural Earth gives DC the English name "Washington", so "Washington" must mean the state)."""
    iso = country_feature["properties"].get("ADM0_A3")
    k = _key(name)
    regions = [f for f in _features("admin1") if f["properties"].get("adm0_a3") == iso]
    for f in regions:
        if _key(f["properties"].get("name") or "") == k:
            return f
    for f in regions:
        p = f["properties"]
        names = {_key(p.get(x) or "") for x in ("name_en", "woe_name", "gn_name")}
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
        if min(y for _, y in r) > 74 and by1 < 74:  # polar islands (Svalbard) far above the mainland
            continue
        cx, cy = sum(x for x, _ in r) / len(r), sum(y for _, y in r) / len(r)
        dx = max(bx0 - cx, 0, cx - bx1)
        dy = max(by0 - cy, 0, cy - by1)
        # Far-off parts (Svalbard, Alaska, Okinawa) only stay when they are big; near islands stay.
        gap = math.hypot(dx, dy)
        if gap <= 0.12 * diag or (gap <= 0.4 * diag and _area(r) > 0.15 * _area(big)):
            keep.append(r)
    return keep


SMALL_DEG = 12  # countries narrower than this (in degrees) are drawn from the detailed 10m outlines


def _extent(feature):
    rings = _main_parts(_rings(feature["geometry"]))
    xs = [x for r in rings for x, _ in r]
    ys = [y for r in rings for _, y in r]
    return max(max(xs) - min(xs), max(ys) - min(ys))


SQ = 2000
BOX = (250, 170, 1750, 1470)  # every shape is fitted into this box (1500 x 1300), centred
LABEL_Y = 1640                # label centre line, the same on every map
LABEL_SIZE = 190              # Bebas Neue px; shrinks only when a long name would pass 1800 wide
US_NAMES = {"united states", "united states of america", "usa", "us"}


def _shape_mask(rings):
    lat0 = sum(y for r in rings for _, y in r) / sum(len(r) for r in rings)
    k = math.cos(math.radians(lat0))
    pts = [[(x * k, -y) for x, y in r] for r in rings]
    xs = [x for r in pts for x, _ in r]
    ys = [y for r in pts for _, y in r]
    bw, bh = BOX[2] - BOX[0], BOX[3] - BOX[1]
    sc = min(bw / (max(xs) - min(xs)), bh / (max(ys) - min(ys)))
    ox = BOX[0] + (bw - (max(xs) - min(xs)) * sc) / 2 - min(xs) * sc
    oy = BOX[1] + (bh - (max(ys) - min(ys)) * sc) / 2 - min(ys) * sc
    mask = Image.new("L", (SQ, SQ), 0)
    d = ImageDraw.Draw(mask)
    for r in pts:
        d.polygon([(x * sc + ox, y * sc + oy) for x, y in r], fill=255)
    return mask


def _colour_layer(palette, box):
    if palette != "rtd":
        return Image.new("RGB", (SQ, SQ), PALETTE.get(palette, PALETTE["red_wine"]))
    grad = Image.new("RGB", (SQ, SQ))
    g = ImageDraw.Draw(grad)
    for x in range(SQ):
        t = min(max((x - box[0]) / max(1, box[2] - box[0]), 0), 1) * (len(RTD_STOPS) - 1)
        i = min(int(t), len(RTD_STOPS) - 2)
        f = t - i
        g.line((x, 0, x, SQ), fill=tuple(round(a + (b - a) * f) for a, b in zip(RTD_STOPS[i], RTD_STOPS[i + 1])))
    return grad


def label_text(origin):
    """REGION, COUNTRY (US: STATE, USA); just COUNTRY when there's no region."""
    country = origin[0].strip()
    us = _key(country) in US_NAMES
    cname = "USA" if us else country
    region = next((r.strip() for r in origin[1:] if r and "/" not in r), "")
    return (f"{region}, {cname}" if region else cname).upper()


def draw_map(origin, palette):
    """origin: list like ["United States", "California", "Lodi"]. Returns (RGB 2000x2000 image, what it shows) or raises ValueError."""
    origin = [str(o).strip() for o in (origin or []) if o and str(o).strip()]
    if not origin:
        raise ValueError("no origin on the product")
    if "/" in origin[0]:
        raise ValueError(f'origin "{origin[0]}" names more than one country')
    country = find_country(origin[0])
    if not country:
        raise ValueError(f'country "{origin[0]}" not found in Natural Earth')
    shape, shows = country, origin[0]
    if _extent(country) < SMALL_DEG:  # small countries (Denmark, Belgium) look blocky at 50m: use the 10m outline
        shape = find_country(origin[0], "countries10") or country
    if _key(origin[0]) in US_NAMES and len(origin) > 1:
        st = find_region(country, origin[1])
        if st:
            shape, shows = st, f"{origin[1]} (state)"
    mask = _shape_mask(_main_parts(_rings(shape["geometry"])))
    text = label_text(origin)
    font_path = _get("BebasNeue-Regular.ttf", FONT_URL)
    size = LABEL_SIZE
    while True:
        font = ImageFont.truetype(font_path, size)
        x0, y0, x1, y1 = font.getbbox(text)
        if x1 - x0 <= 1800 or size <= 90:
            break
        size -= 6
    tmask = Image.new("L", (SQ, SQ), 0)
    ImageDraw.Draw(tmask).text(((SQ - (x1 - x0)) / 2 - x0, LABEL_Y - (y1 + y0) / 2), text, font=font, fill=255)
    both = Image.fromarray(np.maximum(np.asarray(mask), np.asarray(tmask)))
    out = Image.new("RGB", (SQ, SQ), (255, 255, 255))
    out.paste(_colour_layer(palette, mask.getbbox()), (0, 0), both)
    return out, f"{shows}, labelled {text}"
