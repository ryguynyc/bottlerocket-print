import re
"""Pixel work for the uniform photo standard (RyanG, Dec 13 2026).

Slot 1 "– bottle photo": 2000x2000 white, product trimmed, height 1700 (max width 1800), bottom at y=1850, centred.
Slot 2 "– front label":  2000x2000 square close-up of the front label (brand/product name), never the whole pack.
Slot 3 "– back label":   the real back label / Nutrition Facts art, whole panel on 2000x2000 white, 100px margin.
"""
import math
import numpy as np
from PIL import Image, ImageDraw, ImageFont

S = 2000
HEIGHT, MAX_W, BASE = 1700, 1800, 1850


def flat(im):
    """RGBA (or anything) onto white, as RGB."""
    im = im.convert("RGBA")
    bg = Image.new("RGBA", im.size, (255, 255, 255, 255))
    bg.alpha_composite(im)
    return bg.convert("RGB")


def has_clear_background(im):
    """True when the image already has a transparent background (a cutout)."""
    if im.mode not in ("RGBA", "LA", "P"):
        return False
    a = np.asarray(im.convert("RGBA"))[:, :, 3]
    edge = np.concatenate([a[0], a[-1], a[:, 0], a[:, -1]])
    return (edge < 20).mean() > 0.9


def mask_of(im):
    """Product mask: alpha when there is one, else 'not near-white'."""
    if im.mode == "RGBA":
        a = np.asarray(im)[:, :, 3]
        if (a < 250).any():
            return a > 96
    g = np.asarray(flat(im).convert("L"))
    return g < 242


def keep_main(mask):
    """Drops specks: keep rows/cols that belong to the biggest blob, approximated by trimming sparse edges."""
    ys, xs = np.nonzero(mask)
    if not len(xs):
        return None
    # Ignore stray pixels: use the 0.2%..99.8% quantiles of the mask's pixels.
    x0, x1 = np.quantile(xs, [0.002, 0.998]).astype(int)
    y0, y1 = np.quantile(ys, [0.002, 0.998]).astype(int)
    return int(x0), int(y0), int(x1) + 1, int(y1) + 1


def mask_angle(mask):
    """Tilt of the product's long axis from vertical, in degrees (second moments), and its elongation."""
    ys, xs = np.nonzero(mask)
    if len(xs) < 100:
        return 0.0, 1.0
    x, y = xs - xs.mean(), ys - ys.mean()
    cxx, cyy, cxy = (x * x).mean(), (y * y).mean(), (x * y).mean()
    theta = 0.5 * math.atan2(2 * cxy, cxx - cyy)  # angle of the major axis from the x axis
    tilt = math.degrees(theta) - 90 if math.degrees(theta) > 0 else math.degrees(theta) + 90
    ev = np.linalg.eigvalsh(np.array([[cxx, cxy], [cxy, cyy]]))
    elong = math.sqrt(max(ev) / max(min(ev), 1e-6))
    return tilt, elong


def straighten(im):
    """Rotates a tilted cutout upright (2-45 degrees off, clearly elongated). Returns (image, degrees)."""
    im = im.convert("RGBA")
    tilt, elong = mask_angle(mask_of(im))
    if 2 <= abs(tilt) <= 45 and elong >= 1.6:
        return im.rotate(tilt, resample=Image.BICUBIC, expand=True), round(tilt, 1)
    return im, 0.0


def bottle_slot(cutout, max_aspect=0.8):
    """Slot 1 from a background-removed product image."""
    im, rotated = straighten(cutout)
    box = keep_main(mask_of(im))
    if not box:
        raise ValueError("no product in the image")
    if (box[2] - box[0]) > max_aspect * (box[3] - box[1]):
        raise ValueError("styled photo (props or a glass beside the product), not a pack shot")
    im = im.crop(box)
    w, h = im.size
    sc = min(HEIGHT / h, MAX_W / w)
    im = im.resize((max(1, round(w * sc)), max(1, round(h * sc))), Image.LANCZOS)
    canvas = Image.new("RGBA", (S, S), (255, 255, 255, 255))
    canvas.alpha_composite(im, ((S - im.width) // 2, BASE - im.height))
    return canvas.convert("RGB"), {"rotated": rotated, "box": box}


def rotate_boxes(boxes, size, angle):
    """Boxes (x0,y0,x1,y1) moved with the image when it is turned by im.rotate(angle, expand=True)."""
    if not angle:
        return list(boxes)
    w, h = size
    a = math.radians(angle)
    c, s_ = math.cos(a), math.sin(a)
    nw, nh = abs(w * c) + abs(h * s_), abs(w * s_) + abs(h * c)
    out = []
    for x0, y0, x1, y1 in boxes:
        pts = []
        for x, y in ((x0, y0), (x1, y0), (x0, y1), (x1, y1)):
            dx, dy = x - w / 2, y - h / 2
            pts.append((dx * c + dy * s_ + nw / 2, -dx * s_ + dy * c + nh / 2))
        out.append((min(p[0] for p in pts), min(p[1] for p in pts), max(p[0] for p in pts), max(p[1] for p in pts)))
    return out


def label_window(boxes, product_box, img_size):
    """Square window around the label's biggest text (brand/product name).

    boxes: OCR text boxes (x0,y0,x1,y1) in image pixels. product_box: the product's own bbox.
    Side is 1.2-1.7x the product's width, and at least the name block plus a margin.
    """
    px0, py0, px1, py1 = product_box
    pw = px1 - px0
    inside = [b for b in boxes if b[0] >= px0 - 5 and b[2] <= px1 + 5 and b[1] >= py0 - 5 and b[3] <= py1 + 5]
    if not inside:
        return None
    tallest = max(b[3] - b[1] for b in inside)
    big = [b for b in inside if (b[3] - b[1]) >= 0.45 * tallest]
    ux0, uy0 = min(b[0] for b in big), min(b[1] for b in big)
    ux1, uy1 = max(b[2] for b in big), max(b[3] for b in big)
    # Bring in nearby smaller lines (the product line under the brand) within one name-height.
    near = [b for b in inside if b[1] <= uy1 + 2.5 * tallest and b[3] >= uy0 - 1.5 * tallest]
    ux0, uy0 = min([ux0] + [b[0] for b in near]), min([uy0] + [b[1] for b in near])
    ux1, uy1 = max([ux1] + [b[2] for b in near]), max([uy1] + [b[3] for b in near])
    side = max((uy1 - uy0) * 1.25, (ux1 - ux0) * 1.1, pw * 1.2)
    side = min(side, pw * 1.7, py1 - py0)
    cx, cy = (ux0 + ux1) / 2, (uy0 + uy1) / 2
    x0 = cx - side / 2
    y0 = min(max(cy - side / 2, py0), py1 - side)
    return int(round(x0)), int(round(y0)), int(round(x0 + side)), int(round(y0 + side))


def front_slot_from_window(cutout, window):
    """Slot 2: the window cropped from the product (white outside the product), scaled to 2000."""
    x0, y0, x1, y1 = window
    side = x1 - x0
    base = flat(cutout)
    canvas = Image.new("RGB", (side, side), "white")
    sx0, sy0 = max(0, x0), max(0, y0)
    sx1, sy1 = min(base.width, x1), min(base.height, y1)
    canvas.paste(base.crop((sx0, sy0, sx1, sy1)), (sx0 - x0, sy0 - y0))
    return canvas.resize((S, S), Image.LANCZOS)


def contain(im, box=None, fit=1800):
    """Crop to box (if given) and CONTAIN it on the 2000 white square: nothing of the crop is cut off."""
    base = flat(im)
    if box:
        x0, y0, x1, y1 = [int(v) for v in box]
        base = base.crop((max(0, x0), max(0, y0), min(base.width, x1), min(base.height, y1)))
    sc = min(fit / base.width, fit / base.height)
    base = base.resize((max(1, round(base.width * sc)), max(1, round(base.height * sc))), Image.LANCZOS)
    canvas = Image.new("RGB", (S, S), "white")
    canvas.paste(base, ((S - base.width) // 2, (S - base.height) // 2))
    return canvas


def label_box(boxes, product_box):
    """The whole front label: full bottle width at the label, from the top of the label text to its bottom, plus a margin."""
    px0, py0, px1, py1 = product_box
    ph = py1 - py0
    y0 = min(b[1] for b in boxes) - 0.06 * ph
    y1 = max(b[3] for b in boxes) + 0.06 * ph
    return (px0 - 0.02 * (px1 - px0), max(py0, y0), px1 + 0.02 * (px1 - px0), min(py1, y1))


def front_slot_from_closeup(im):
    """Slot 2 from a photo that is already a label close-up: trim, centre-square crop, 2000."""
    base = flat(im)
    box = keep_main(mask_of(im)) or (0, 0, base.width, base.height)
    base = base.crop(box)
    w, h = base.size
    s = min(w, h)
    x0, y0 = (w - s) // 2, (h - s) // 2
    return base.crop((x0, y0, x0 + s, y0 + s)).resize((S, S), Image.LANCZOS)


NUTRI = re.compile(r"nutrition|ingredients|serving|calories|energy|kcal|carbohydrate|sugars|sodium|protein|fat|daily value|per 100", re.I)


ANCHOR = re.compile(r"nutrition facts|nutrition information|serving size|servings per|amount per|% ?daily value|^\s*ingredients|typical values|per 100 ?ml", re.I)


def nutrition_box(words, size):
    """The column of a back image that holds the nutrition facts + ingredients (drops marketing panels beside it)."""
    W, H = size
    # Anchor on panel headings only: words like "calories" also turn up in marketing copy beside the panel.
    hit = [b for t, b in (words or []) if ANCHOR.search(t or "")]
    if not hit:
        return None
    nx0, nx1 = min(b[0] for b in hit), max(b[2] for b in hit)
    cw = nx1 - nx0
    lo, hi = nx0 - 0.05 * W, nx1 + 0.05 * W
    col = [b for t, b in words if lo <= (b[0] + b[2]) / 2 <= hi and (b[2] - b[0]) <= cw * 1.3]
    x0, y0 = min(b[0] for b in col), min(b[1] for b in col)
    x1, y1 = max(b[2] for b in col), max(b[3] for b in col)
    if (x1 - x0) > 0.8 * W:
        return None  # the nutrition text already fills the image
    m = 0.03 * max(W, H)
    return (int(max(0, x0 - m)), int(max(0, y0 - m)), int(min(W, x1 + m)), int(min(H, y1 + m)))


def back_slot(im, words=None):
    """Slot 3 from a real back-label / nutrition image: whole panel, 100px margin."""
    base = flat(im)
    nb = None  # RyanG: show the WHOLE back label (no crop to the nutrition column)
    if nb:
        base = base.crop(nb)
        im = base
    box = keep_main(mask_of(im)) or (0, 0, base.width, base.height)
    base = base.crop(box)
    w, h = base.size
    sc = min(1800 / w, 1800 / h)
    base = base.resize((max(1, round(w * sc)), max(1, round(h * sc))), Image.LANCZOS)
    canvas = Image.new("RGB", (S, S), "white")
    canvas.paste(base, ((S - base.width) // 2, (S - base.height) // 2))
    return canvas


def map_slot(im):
    """Slot 5: the origin map (transparent PNG) trimmed and fitted within 1800, centred on the 2000 white square."""
    im = im.convert("RGBA")
    box = im.getchannel("A").point(lambda a: 255 if a > 8 else 0).getbbox() or (0, 0, im.width, im.height)
    im = im.crop(box)
    sc = min(1800 / im.width, 1800 / im.height)
    im = im.resize((max(1, round(im.width * sc)), max(1, round(im.height * sc))), Image.LANCZOS)
    canvas = Image.new("RGBA", (S, S), (255, 255, 255, 255))
    canvas.alpha_composite(im, ((S - im.width) // 2, (S - im.height) // 2))
    return canvas.convert("RGB")


# ── Nutrition panel from the maker's own published values (see panel_check in sources.py) ──
FONT_DIR = "/usr/share/fonts/opentype/inter/"
K = 2


def _f(weight, size):
    name = {"b": "Inter-Bold.otf", "x": "Inter-ExtraBold.otf", "r": "Inter-Regular.otf"}[weight]
    return ImageFont.truetype(FONT_DIR + name, int(size * K))


def _wrap(d, text, font, width):
    lines, cur = [], ""
    for w in text.split():
        t = (cur + " " + w).strip()
        if d.textlength(t, font=font) <= width:
            cur = t
        else:
            lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return lines


def _caps(s):
    letters = [ch for ch in str(s) if ch.isalpha()]
    return bool(letters) and all(ch.isupper() for ch in letters)


def _units(s):
    s = re.sub(r"(?<=[\d\s(])(KCAL|MCG|MG|ML|G|CAL)\b", lambda m: m.group(1).lower(), s)
    return re.sub(r"(?<=[\d\s(])KJ\b", "kJ", s)


def _sentence(s):
    s = _units(s.lower().replace("kj", "kJ")) if _caps(s) else s
    return re.sub(r"(^|[.]\s+)([a-z])", lambda m: m.group(1) + m.group(2).upper(), s) if s != s.upper() else s


def tidy_case(p):
    """Some makers publish their panel in ALL CAPS. Same words, normal casing, so every panel looks alike."""
    q = dict(p)
    val = lambda v: _units(v) if _caps(v) else v
    lab = lambda v: v.title() if _caps(v) else v
    if q.get("calories"):
        q["calories"] = [lab(q["calories"][0]), _units(q["calories"][1].replace("KJ", "kJ")) if _caps(q["calories"][1]) else q["calories"][1]]
    q["rows"] = [[lab(r[0]), val(r[1])] + list(r[2:]) for r in q.get("rows") or []]
    q["serving"] = [_units(x) if _caps(x) else x for x in q.get("serving") or []]
    for k in ("ingredients", "allergens"):
        if q.get(k) and _caps(q[k]):
            q[k] = _sentence(q[k])
    return q


def render_panel(p):
    """Narrows the panel until it is about square, so short panels fill the 2000 frame like the back photos."""
    best = None
    for w in (1100, 960, 840, 740, 660):
        im, ratio = _render_panel(p, w)
        best = im
        if ratio >= 0.85:
            break
    return best


def _render_panel(p, width_units):
    """p: {header, serving:[..], calories:[label, value], rows:[[label, value, indent?]], ingredients, allergens, source}."""
    p = tidy_case(p)
    PW = int(width_units * K)
    pad = int(40 * K)
    inner = PW - 2 * pad
    tmp = Image.new("RGB", (PW, 8000), "white")
    t = ImageDraw.Draw(tmp)
    y = pad

    def text(s, font, x=pad, right=None):
        nonlocal y
        t.text((x, y), s, font=font, fill="black")
        if right:
            t.text((PW - pad - t.textlength(right, font=font), y), right, font=font, fill="black")
        y += int(font.size * 1.28)

    def rule(h):
        nonlocal y
        t.rectangle((pad, y, PW - pad, y + h * K), fill="black")
        y += int((h + 10) * K)

    header = p.get("header") or "Nutrition Facts"
    hs = 96 if len(header) < 16 else 72
    while hs > 40 and t.textlength(header, font=_f("x", hs)) > inner:
        hs -= 4  # narrow panels: the title always fits
    text(header, _f("x", hs))
    rule(4)
    for s in p.get("serving") or []:
        text(s, _f("r", 34))
    if p.get("serving"):
        rule(22)
    if p.get("calories"):
        lab, val = p["calories"]
        t.text((pad, y), lab, font=_f("x", 60), fill="black")
        t.text((PW - pad - t.textlength(val, font=_f("x", 76)), y - 10 * K), val, font=_f("x", 76), fill="black")
        y += int(86 * K)
        rule(12)
    for r in p.get("rows") or []:
        lab, val = r[0], r[1]
        ind = len(r) > 2 and r[2]
        dv = r[3] if len(r) > 3 and r[3] else ""
        fo = _f("r", 34) if ind else _f("b", 34)
        text(f"{lab}  {val}" if dv else lab, fo, x=pad + (40 if ind else 0), right=dv or val)
        t.line((pad, y - 6 * K, PW - pad, y - 6 * K), fill="black", width=2 * K)
    rule(10)
    if p.get("notes"):
        for line in _wrap(t, p["notes"], _f("r", 26), inner):
            text(line, _f("r", 26))
        rule(4)
    if p.get("ingredients"):
        for line in _wrap(t, "INGREDIENTS: " + p["ingredients"], _f("r", 30), inner):
            text(line, _f("r", 30))
    if p.get("allergens"):
        y += 6 * K
        for line in _wrap(t, p["allergens"], _f("b", 30), inner):
            text(line, _f("b", 30))
    y += 10 * K
    for line in _wrap(t, p.get("source", ""), _f("r", 22), inner):
        t.text((pad, y), line, font=_f("r", 22), fill=(90, 90, 90))
        y += 30 * K
    y += pad
    panel = tmp.crop((0, 0, PW, y))
    ImageDraw.Draw(panel).rectangle((0, 0, PW - 1, y - 1), outline="black", width=6 * K)
    ratio = y / PW
    sc = min(1800 / PW, 1800 / y)
    panel = panel.resize((int(PW * sc), int(y * sc)), Image.LANCZOS)
    im = Image.new("RGB", (S, S), "white")
    im.paste(panel, ((S - panel.width) // 2, (S - panel.height) // 2))
    return im, ratio
