"""Photo standard batch runner (GitHub Actions).

  python photos/run.py batch HANDLE [HANDLE ...]   make the 3 standard photos for these products into the review queue
  python photos/run.py new                         same, for products created in the last 3 hours without photos in review
  python photos/run.py fix [HANDLE ...]           hand-checked fixes from fixes.json into the review queue
  python photos/run.py check                       weekly: tag products whose gallery is off-standard "Needs photos"

Nothing goes live here. Each product gets brdry.photo_review (json) + the "photo-review" tag; staff approve in the admin
("Photo review" card on the product page, or "Approve photos" for selected products).
"""
import datetime as dt
import io
import json
import os
import re
import sys
import time
import traceback
from concurrent.futures import ThreadPoolExecutor
import urllib.parse

import requests
from PIL import Image

import compose as C
import sources as S

ROLES = ("bottle photo", "front label", "back label")
# RyanG Dec 14 2026: no generated nutrition panels (not complete or accurate enough). Real back-label photos stay.
MAKE_PANELS = False

SLOTS = (("bottle", "bottle photo"), ("front", "front label"), ("back", "back label"), ("panel", "nutrition panel"), ("map", "origin map"))
BADGES = re.compile(r"\bgold\b|\bsilver\b|\bbronze\b|\bawards?\b|\bmedal|\bwinner\b|best of|\bcompetition\b", re.I)
NUTRITION_SHOWN = re.compile(r"nutrition facts|nutrition information|calories|kcal|energy|serving size|per 100", re.I)


def role(alt):
    a = (alt or "").lower()
    for r in ROLES + ("nutrition panel", "origin map"):
        if r in a:
            return r
    return ""


def load(url):
    r = requests.get(url, headers=S.UA, timeout=60)
    r.raise_for_status()
    return Image.open(io.BytesIO(r.content))


def jpg(im):
    b = io.BytesIO()
    im.save(b, "JPEG", quality=90, optimize=True)
    return b.getvalue()


def note(msg):
    print(msg, flush=True)


def process(p):
    title, handle = p["title"], p["handle"]
    # Name words on the photo tell the product apart from mood shots. When the title is only the brand (e.g. "Juni"), use the brand.
    kws = S.keywords(title, p.get("vendor", "")) or S.keywords(title) or S.keywords(p.get("vendor", ""))
    flags, srcs = [], {}
    today = dt.date.today().isoformat()

    maker = None
    brand_url = p["mf"].get("brand_url", "")
    if brand_url:
        try:
            maker = S.maker_page(brand_url)
        except Exception as e:  # noqa: BLE001
            flags.append(f"couldn't read the maker's page ({str(e)[:80]})")
    else:
        flags.append("no maker page (brand_url) on the product")

    # Candidate photos: the maker's own images first, then what the product already has.
    cands = []
    for u in (maker or {}).get("images", [])[:8]:
        cands.append({"url": u, "from": "maker"})
    for m in p["media"]:
        if role(m["alt"]) in ROLES:
            cands.append({"url": m["image"]["url"], "from": "product " + role(m["alt"])})

    def read(c):
        try:
            c["text"], c["boxes"], c["words"] = S.ocr_regions(c["url"])
        except Exception as e:  # noqa: BLE001
            c["text"], c["boxes"], c["words"] = "", [], []
            c["err"] = str(e)[:120]
    # Read all photos at once (Replicate runs them side by side since the credit lifted the rate limit).
    with ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(read, cands))
    for c in cands:
        c["back"] = S.is_back(c["text"])
        c["hits"] = S.hits(c["text"], kws)

    # ── Slot 1: the product shot ──
    order = [c for c in cands if not c["back"]]
    # Keep first: the product's current bottle photo, if it passes, is just re-squared. Then the maker's images.
    order.sort(key=lambda c: (0 if c["from"] == "product bottle photo" else 1, -min(c["hits"], 2), 0 if c["from"] == "maker" else 1))
    bottle = None
    for c in order[:6]:
        if not c["hits"] and c["from"] != "product bottle photo":
            continue  # a photo with none of the product's name on it may be a cocktail or mood shot
        if BADGES.search(c["text"]):
            flags.append(f"skipped a photo with award badges over the product ({c['from']})")
            continue
        try:
            src = load(c["url"])
            if C.has_clear_background(src):
                cut = src.convert("RGBA")
            else:
                cut = load(S.cutout(c["url"])).convert("RGBA")
                if cut.size != src.size:
                    cut = cut.resize(src.size, Image.LANCZOS)
            mb = C.keep_main(C.mask_of(cut))
            if mb and mb[1] <= 0.005 * cut.height:
                raise ValueError("the top of the product is cut off in this photo")
            if mb and (mb[3] - mb[1]) < 500:
                raise ValueError(f"too small ({mb[3] - mb[1]}px tall)")
            img, info = C.bottle_slot(cut, 1.6 if re.search(r"\bpack\b", title, re.I) else 0.8)
            bottle = {"img": img, "cut": cut, "cand": c, "info": info, "kept": c["from"] == "product bottle photo"}
            break
        except Exception as e:  # noqa: BLE001
            flags.append(f"bottle candidate failed ({str(e)[:80]})")
    if not bottle:
        flags.append("no usable product photo found")

    # ── Slot 2: front label ──
    # Prefer a crop around the label name on the product cut-out (same look on every product).
    # A separate close-up photo is used only when it sits on a plain background (no lifestyle shots).
    front = None
    # Keep first: the product's current front-label photo, if it is a real close-up (label fills the frame, not the whole can).
    for c in [c for c in cands if c["from"] == "product front label" and c["boxes"] and c["hits"]]:
        try:
            im = load(c["url"])
            mb = C.keep_main(C.mask_of(im))
            whole = mb and (mb[3] - mb[1]) < 0.92 * im.height and mb[1] > 0.02 * im.height
            spanw = (max(b[2] for b in c["boxes"]) - min(b[0] for b in c["boxes"])) / im.width
            if not whole and spanw > 0.4:
                front = {"img": C.front_slot_from_closeup(im), "src": c["url"], "how": "current front label photo, re-squared", "kept": True}
            else:
                flags.append("current front label photo shows the whole product, not a close-up: replaced")
        except Exception:  # noqa: BLE001
            pass
    if not front and bottle and bottle["cand"]["boxes"]:
        # A straightened product: turn the cut-out and the text boxes the same way, so the label crop is upright too.
        rot = bottle["info"]["rotated"]
        cut = bottle["cut"].rotate(rot, resample=Image.BICUBIC, expand=True) if rot else bottle["cut"]
        turn = lambda bs: C.rotate_boxes(bs, bottle["cut"].size, rot)
        box = C.keep_main(C.mask_of(cut))
        # Ignore text on the neck/capsule when the body has text too (sparkling-wine style bottles).
        bxs = turn(bottle["cand"]["boxes"])
        body = [b for b in bxs if ((b[1] + b[3]) / 2 - box[1]) >= 0.35 * (box[3] - box[1])]
        w = C.label_window(body or bxs, box, cut.size)
        named = [b for t, b in zip([t for t, _ in bottle["cand"].get("words", [])], turn([b for _, b in bottle["cand"].get("words", [])])) if S.hits(t, kws)]
        if w and not body and named and all(((b[1] + b[3]) / 2 - box[1]) < 0.35 * (box[3] - box[1]) for b in named):
            flags.append("label name found only on the neck; no front label close-up")
            w = None
        if w:
            front = {"img": C.front_slot_from_window(cut, w), "src": bottle["cand"]["url"], "how": "cropped from the product photo around the label name"}
    if not front:
        closeups = [c for c in cands if not c["back"] and c["hits"] and c is not (bottle or {}).get("cand") and c["boxes"]]
        for c in closeups:
            try:
                im = load(c["url"])
                if not C.has_clear_background(im):
                    continue
                spanw = (max(b[2] for b in c["boxes"]) - min(b[0] for b in c["boxes"])) / im.width
                if spanw > 0.45 and im.height < 1.6 * im.width:
                    front = {"img": C.front_slot_from_closeup(im), "src": c["url"], "how": "label close-up photo"}
                    break
            except Exception:  # noqa: BLE001
                pass
    if not front:
        flags.append("no front label close-up (no label text found on the product photo)")

    # ── Slot 3: back label: a real photo, else a panel from the maker's page text, checked word for word ──
    back, remove_back = None, False
    backs = [c for c in cands if c["back"]]
    for c in backs:
        if "generic panel" in c["text"].lower() or "not the producer" in c["text"].lower():
            c["skip"] = True
            flags.append("current back label is a made-up generic panel: replaced")
    backs.sort(key=lambda c: 0 if c["from"] == "product back label" else 1)  # keep first
    for c in backs:
        if c.get("skip") or "/files/std-" in c["url"]:
            remove_back = True
            continue  # made-up panels and our own earlier renders are not real back photos
        if c["from"] == "maker" or c["hits"] or c["from"].startswith("product"):
            try:
                back = {"img": C.back_slot(load(c["url"]), c.get("words")), "kind": "photo", "src": c["url"], "kept": c["from"] == "product back label", "text": c["text"]}
                break
            except Exception:  # noqa: BLE001
                pass
    # ── Slot 4: nutrition panel from the maker's page, checked word for word; skipped when the back photo already shows it ──
    panel_slot = None
    if not MAKE_PANELS or (back and NUTRITION_SHOWN.search(back.get("text", ""))):
        pass
    elif maker and maker.get("text"):
        try:
            panel = S.extract_panel(maker["text"], title) or S.extract_panel(maker["text"], title)  # one retry: the reader is not deterministic
        except Exception as e:  # noqa: BLE001
            panel = None
            flags.append(f"nutrition reader failed ({str(e)[:80]})")
        if panel:
            ok, problems, quote = S.panel_check(panel, maker["text"])
            if ok:
                domain = urllib.parse.urlparse(maker["url"]).netloc.replace("www.", "")
                lang = S.lang_name(panel.get("language") or "English")
                if lang.lower() not in ("english", "en"):
                    panel, tnotes = S.translate_panel(panel)
                    flags.append(f"nutrition panel translated from {lang} with a fixed word list: numbers and {lang} words checked on the maker's page")
                    flags += ["nutrition panel: " + n for n in tnotes]
                    if "*" in panel.get("ingredients", "") and re.search(r"\*\s*ekologišk", maker["text"], re.I):
                        panel["ingredients"] += ". *Organic"
                    panel["source"] = f"Translated from {lang}. Nutrition and ingredients as published by {p.get('vendor') or 'the maker'} ({domain}), {today}."
                else:
                    panel["source"] = f"Nutrition and ingredients as published by {p.get('vendor') or 'the maker'} ({domain}), {today}."
                panel_slot = {"img": C.render_panel(panel), "kind": "panel", "src": maker["url"], "quote": quote, "panel": panel}
                flags += S.cross_check(panel, p["mf"])
                flags += ["nutrition panel: " + n for n in problems]
            else:
                flags.append("no nutrition panel: the maker's nutrition text didn't match word for word (" + "; ".join(problems[:3]) + ")")
        else:
            flags.append("no nutrition panel: " + (S.LAST_READ["why"] or "the maker publishes no nutrition facts or ingredients"))

    # ── Slot 5: origin map, one style everywhere: redrawn from brdry.origin; the old file only when it can't be drawn ──
    map_slot, why = draw_map_slot(p)
    if why:
        old = next((m for m in p["media"] if role(m["alt"]) == "origin map"), None)
        if old:
            try:
                map_slot = {"img": C.map_slot(load(old["image"]["url"])), "src": old["image"]["url"], "kept": True}
                flags.append(f"origin map kept in the old style (couldn't redraw: {why})")
            except Exception as e:  # noqa: BLE001
                flags.append(f"origin map failed ({str(e)[:80]})")
        else:
            flags.append(f"no origin map: {why}")
    elif map_slot:
        flags.append(map_slot["note"])

    # ── ABV printed on the bottle (label first, the site only when the label shows no %): back labels, then the other photos ──
    label = None
    for c in sorted(cands, key=lambda c: 0 if c["back"] else 1):
        label = S.label_abv(c["text"])
        if label:
            label["source"] = c["url"]
            break
    if label and p["mf"].get("abv") and p["mf"]["abv"] != label["value"]:
        flags.append(f"ABV on the bottle label is {label['value']} (\"{label['quote'][:60]}\"), the product says {p['mf']['abv']}")

    # ── Store the new photos in Files (not on the product) and queue them for review ──
    review = {"version": 1, "created": dt.datetime.utcnow().isoformat(timespec="seconds") + "Z", "slots": {}, "flags": flags}
    if label:
        review["abv"] = label
    # Item size for RyanG's list (not written to any product field): label photos, then the maker page, then the title.
    size = size_of(cands, maker, title)
    if size:
        review["size"] = size
    items = {"bottle": bottle, "front": front, "back": back, "panel": panel_slot, "map": map_slot}
    for key, alt in SLOTS:
        item = items[key]
        if not item:
            continue
        f = S.upload_jpg(jpg(item["img"]), f"std-{handle}-{key}.jpg", f"{title} – {alt}")
        slot = {"file_id": f["id"], "url": f["url"], "kept": bool(item.get("kept"))}
        if key == "bottle":
            slot.update(source=item["cand"]["url"], rotated=item["info"]["rotated"])
        elif key == "front":
            slot.update(source=item["src"], how=item["how"])
        elif key == "panel":
            slot.update(kind="panel", source=item["src"], quote=item["quote"][:400], checked=today)
        else:
            slot.update(source=item["src"], **({"kind": item["kind"]} if "kind" in item else {}))
        review["slots"][key] = slot
    if remove_back and "back" not in review["slots"] and ("panel" in review["slots"] or any(c.get("skip") and not "/files/std-" in c["url"] for c in backs)):
        review["remove"] = ["back"]  # approve takes the made-up / misplaced back label off
    if not MAKE_PANELS and any(role(m["alt"]) == "nutrition panel" for m in p.get("media", [])):
        review.setdefault("remove", []).append("panel")  # approve takes the old generated panel off
        flags.append("generated nutrition panel will be removed on approve")
    S.set_review(p["id"], review)  # also when nothing was found, so the review screen shows why
    return review


def fix(p, spec):
    """Hand-checked fixes from fixes.json (one product): only the slots named there go into the review.
    bottle: {"url"|"file": source, "crop_src": [x0,y0,x1,y1] in source pixels (optional)}; a source without a clear
            background is cut out first. front: {"crop": [x0,y0,x1,y1]} on the 2000 bottle photo (the new one, else
            the product's current one), or {"url"|"file"} of a label close-up. back: "remove" or {"url"|"file"} of a
            real back-label photo. map: true redraws the origin map. Nothing goes live until it's approved."""
    import base64
    today = dt.date.today().isoformat()
    flags, items = [f"hand-checked fix ({today}): {spec.get('note', '')}".strip(": ")], {}

    def source(s):
        if "file" in s:
            path = os.path.join(os.path.dirname(os.path.abspath(__file__)), s["file"])
            return Image.open(path), s["file"]
        return load(s["url"]), s["url"]

    bottle_img = None
    if spec.get("bottle"):
        src, where = source(spec["bottle"])
        if spec["bottle"].get("crop_src"):
            src = src.crop(tuple(spec["bottle"]["crop_src"]))
        if C.has_clear_background(src):
            cut = src.convert("RGBA")
        else:
            b = io.BytesIO()
            src.convert("RGB").save(b, "PNG")
            cut = load(S.cutout("data:image/png;base64," + base64.b64encode(b.getvalue()).decode())).convert("RGBA")
            if cut.size != src.size:
                cut = cut.resize(src.size, Image.LANCZOS)
        bottle_img, info = C.bottle_slot(cut, 1.6 if re.search(r"\bpack\b", p["title"], re.I) else 0.8)
        items["bottle"] = {"img": bottle_img, "src": where, "rotated": info["rotated"]}
    front = spec.get("front")
    if front:
        if "crop" in front:
            base = bottle_img
            if base is None:
                cur = next((m for m in p["media"] if role(m["alt"]) == "bottle photo"), None)
                if not cur:
                    raise RuntimeError("no bottle photo to crop the front label from")
                base = C.flat(load(cur["image"]["url"]))
            x0, y0, x1, y1 = front["crop"]
            items["front"] = {"img": C.front_slot_from_window(base, (x0, y0, x0 + max(x1 - x0, y1 - y0), y0 + max(x1 - x0, y1 - y0))),
                              "src": "cropped from the bottle photo", "how": "label crop chosen by hand"}
        else:
            im, where = source(front)
            items["front"] = {"img": C.front_slot_from_closeup(im), "src": where, "how": "label close-up photo"}
    remove = []
    back = spec.get("back")
    if back == "remove":
        remove.append("back")
        flags.append("back label photo will be taken off on approve (it isn't a usable back-label photo)")
    elif back:
        im, where = source(back)
        items["back"] = {"img": C.back_slot(im), "src": where, "kind": "photo"}
    if spec.get("map"):
        slot, why = draw_map_slot(p)
        if not slot:
            raise RuntimeError(f"no map: {why}")
        items["map"] = slot
        flags.append(slot["note"])
    review = {"version": 1, "created": dt.datetime.utcnow().isoformat(timespec="seconds") + "Z", "slots": {}, "flags": flags}
    for key, alt in SLOTS:
        it = items.get(key)
        if not it:
            continue
        f = S.upload_jpg(jpg(it["img"]), f"std-{p['handle']}-{key}.jpg", f"{p['title']} – {alt}")
        slot = {"file_id": f["id"], "url": f["url"], "kept": False, "source": it["src"]}
        if key == "bottle":
            slot["rotated"] = it["rotated"]
        if key == "front":
            slot["how"] = it["how"]
        if "kind" in it:
            slot["kind"] = it["kind"]
        review["slots"][key] = slot
    if remove:
        review["remove"] = remove
    S.set_review(p["id"], review)
    return review


def draw_map_slot(p):
    """(slot, None) or (None, reason). The map in the one store style (maps.py), in the product's category colour."""
    try:
        import maps
        origin = json.loads(p["mf"].get("origin") or "[]")
        img, shows = maps.draw_map(origin, p["mf"].get("palette") or "")
        return {"img": img, "src": f"drawn from brdry.origin ({', '.join(origin)}), Natural Earth shapes", "kept": False,
                "note": f"origin map drawn: {shows}, {p['mf'].get('palette') or 'default'} colour"}, None
    except Exception as e:  # noqa: BLE001
        return None, str(e)[:120]


def maps_only(p):
    """Redraws just the origin map and adds it to the product's review (keeps any photos already waiting there)."""
    slot, why = draw_map_slot(p)
    if not slot:
        raise RuntimeError(f"no map: {why}")
    try:
        review = json.loads(p["mf"].get("photo_review") or "null") if "photo-review" in p["tags"] else None
    except json.JSONDecodeError:
        review = None
    review = review or {"version": 1, "created": dt.datetime.utcnow().isoformat(timespec="seconds") + "Z", "slots": {}, "flags": []}
    f = S.upload_jpg(jpg(slot["img"]), f"std-{p['handle']}-map.jpg", f"{p['title']} – origin map")
    review["slots"]["map"] = {"file_id": f["id"], "url": f["url"], "kept": False, "source": slot["src"]}
    review["flags"] = [x for x in review.get("flags", []) if "origin map" not in x] + [slot["note"]]
    S.set_review(p["id"], review)
    return review


def size_of(cands, maker, title):
    return S.item_size([("label photo", " ".join(c["text"] for c in cands if c["from"] != "maker")),
                        ("maker photo", " ".join(c["text"] for c in cands if c["from"] == "maker")),
                        ("maker page", (maker or {}).get("text", "")[:20000])], title)


def sizes_only(p):
    """Item size only (no photos made): OCR of the product's photos + maker photos, the maker page, the title; merged into the review."""
    maker = None
    if p["mf"].get("brand_url"):
        try:
            maker = S.maker_page(p["mf"]["brand_url"])
        except Exception:  # noqa: BLE001
            maker = None
    cands = [{"url": m["image"]["url"], "from": "product"} for m in p["media"] if role(m["alt"]) in ("bottle photo", "front label", "back label")]
    cands += [{"url": u, "from": "maker"} for u in (maker or {}).get("images", [])[:4]]
    def read(c):
        try:
            c["text"] = S.ocr_regions(c["url"])[0]
        except Exception:  # noqa: BLE001
            c["text"] = ""
    with ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(read, cands))
    size = size_of(cands, maker, p["title"])
    try:
        review = json.loads(p["mf"].get("photo_review") or "null") or {}
    except json.JSONDecodeError:
        review = {}
    if review.get("slots"):
        if size:
            review["size"] = size
        else:
            review.pop("size", None)
        S.set_review(p["id"], review)
    return {"slots": {}, "flags": [f"size: {size['value']} ({size['source']}: {size['quote'][:80]})" if size else "size: not stated"]}


def full_set(review):
    s = set((review or {}).get("slots", {}))
    return {"bottle", "front", "map"} <= s and (MAKE_PANELS is False or bool({"back", "panel"} & s))


def approve(p):
    """Same as the admin "Approve photos" action (extensions/photo-review/src/photoReview.js): back up the old photos,
    swap in the reviewed ones, order the gallery, clear the review."""
    review = json.loads(p["mf"].get("photo_review") or "null")
    if not review or not (review.get("slots") or review.get("remove")):
        raise RuntimeError("no photos waiting for review")
    alt_of = dict(SLOTS)
    slots = list(review["slots"]) + list(review.get("remove", []))
    old = [m for m in p["media"] if role(m["alt"]) in {alt_of[k] for k in slots}]
    sets = [{"ownerId": p["id"], "namespace": "brdry", "key": "photo_backup", "type": "json",
             "value": json.dumps({"date": dt.datetime.utcnow().isoformat() + "Z", "media": [{"id": m["id"], "alt": m["alt"], "url": m["image"]["url"]} for m in old],
                                 "earlier": json.loads(p["mf"].get("photo_backup") or "null")})}]
    back = review["slots"].get("panel") or (review["slots"].get("back") if review["slots"].get("back", {}).get("kind") == "panel" else None)
    if back:
        sets.append({"ownerId": p["id"], "namespace": "brdry", "key": "back_label_source", "type": "json",
                     "value": json.dumps({"url": back.get("source", ""), "quote": back.get("quote", ""), "checked": back.get("checked", "")})})
    d = S.gql("""mutation($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { userErrors { message } } }""", {"m": sets})
    if d["metafieldsSet"]["userErrors"]:
        raise RuntimeError(str(d["metafieldsSet"]["userErrors"]))
    files = [{"id": m["id"], "referencesToRemove": [p["id"]]} for m in old] + [{"id": s_["file_id"], "referencesToAdd": [p["id"]]} for s_ in review["slots"].values()]
    d = S.gql("""mutation($f: [FileUpdateInput!]!) { fileUpdate(files: $f) { userErrors { field message } } }""", {"f": files})
    if d["fileUpdate"]["userErrors"]:
        raise RuntimeError(str(d["fileUpdate"]["userErrors"]))
    want = {s_["file_id"] for s_ in review["slots"].values()}
    for _ in range(8):
        media = S.gql("""query($id: ID!) { product(id: $id) { media(first: 50) { nodes { id alt } } } }""", {"id": p["id"]})["product"]["media"]["nodes"]
        if want <= {m["id"] for m in media}:
            break
        time.sleep(2)
    order = sorted(enumerate(media), key=lambda x: (RANK.get(role(x[1]["alt"]), 4), x[0]))
    moves = [{"id": m["id"], "newPosition": str(i)} for i, (_, m) in enumerate(order)]
    S.gql("""mutation($id: ID!, $m: [MoveInput!]!) { productReorderMedia(id: $id, moves: $m) { mediaUserErrors { message } } }""", {"id": p["id"], "m": moves})
    S.gql("""mutation($m: [MetafieldIdentifierInput!]!) { metafieldsDelete(metafields: $m) { userErrors { message } } }""",
          {"m": [{"ownerId": p["id"], "namespace": "brdry", "key": "photo_review"}]})
    S.gql("""mutation($id: ID!, $t: [String!]!) { tagsRemove(id: $id, tags: $t) { userErrors { message } } }""", {"id": p["id"], "t": ["photo-review", "Needs photos"]})
    return {"slots": review["slots"], "flags": [f"approved: {len(review['slots'])} photos in, {len(old)} old photos detached (backed up)"]}


def apply_hints(p, hints):
    """Fills brand_url / origin / palette from the generator's hints (only safe, expected values)."""
    if not isinstance(hints, dict):
        return
    if isinstance(hints.get("brand_url"), str) and hints["brand_url"].startswith("https://"):
        p["mf"]["brand_url"] = hints["brand_url"]
    if isinstance(hints.get("origin"), list) and hints["origin"]:
        p["mf"]["origin"] = json.dumps([str(x) for x in hints["origin"]][:4])
    if isinstance(hints.get("palette"), str) and re.fullmatch(r"[a-z_]{1,20}", hints["palette"]):
        p["mf"]["palette"] = hints["palette"]


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else "batch"
    if mode == "check":
        return weekly_check()
    if mode == "report":
        return weekly_check(report=True)
    if mode == "dump":
        # Read-only: every product waiting in Photo review, as JSON lines in the log (for a review sheet outside the admin).
        for p in S.products("tag:photo-review", all_pages=True):
            print("DUMP " + json.dumps({"id": p["id"], "handle": p["handle"], "title": p["title"],
                                        "review": json.loads(p["mf"].get("photo_review") or "null"),
                                        "media": [{"alt": m["alt"], "url": m["image"]["url"]} for m in p["media"]]}))
        return
    if mode == "new":
        since = (dt.datetime.utcnow() - dt.timedelta(hours=3)).strftime("%Y-%m-%dT%H:%M:%SZ")
        # Products made in the last 20 minutes are usually still being generated (Save adds photos-queue): wait for that.
        until = (dt.datetime.utcnow() - dt.timedelta(minutes=20)).strftime("%Y-%m-%dT%H:%M:%SZ")
        # Products the generator just filled (tag photos-queue, re-run even if already in review: the maker page may be new),
        # then products created in the last 3 hours (not ones whose photos were already approved, e.g. in Generate). At most 10 an hour (Replicate's rate limit).
        queued = S.products("tag:photos-queue")
        fresh = [p for p in S.products(f"created_at:>'{since}' AND created_at:<'{until}'") if "photo-review" not in p["tags"] and "photo_backup" not in p["mf"] and p["id"] not in {q["id"] for q in queued}]
        items = (queued + fresh)[:10]
    elif mode == "approve-full":
        # RyanG's go-ahead (Dec 14): approve every waiting review that has the full set (bottle, front, back/panel, map).
        items = [p for p in S.products("status:active AND tag:photo-review", all_pages=True)
                 if full_set(json.loads(p["mf"].get("photo_review") or "null"))]
        only = {h.strip() for a in sys.argv[2:] for h in a.replace(",", " ").split() if h.strip()}
        if only:
            items = [p for p in items if p["handle"] in only]
        print(f"::notice title=approve-full::{len(items)} products with a full set")
    elif mode == "approve-all":
        # RyanG's go-ahead: approve every waiting review, full set or not (same steps as the admin action).
        items = S.products("tag:photo-review", all_pages=True)
        print(f"::notice title=approve-all::{len(items)} products waiting")
    elif mode == "fix":
        # Hand-checked fixes (fixes.json); handles given = only those, else every product listed there.
        with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixes.json")) as fh:
            FIXES = json.load(fh)
        only = [h.strip() for a in sys.argv[2:] for h in a.replace(",", " ").split() if h.strip()] or list(FIXES)
        items = []
        for h in only:
            found = S.products(f"handle:{h}")
            if found and h in FIXES:
                found[0]["fix"] = FIXES[h]
                items.append(found[0])
            else:
                print(f"::warning::No product or no fix for {h}")
    elif mode == "sizes":
        i, n = (int(x) for x in (sys.argv[2] if len(sys.argv) > 2 else "0/1").split("/"))
        todo = sorted(S.products("status:active", all_pages=True), key=lambda p: p["handle"])
        items = [p for k, p in enumerate(todo) if k % n == i]
    elif mode == "fill":
        # Whole-store pass, keep-first: every active product without a full photo set yet (only a map, or nothing),
        # skipping ones already approved. "fill 2/6" = shard 2 of 6, so several runs can share the store.
        i, n = (int(x) for x in (sys.argv[2] if len(sys.argv) > 2 else "0/1").split("/"))
        def needs(p):
            if "photo_backup" in p["mf"]:
                return False
            try:
                r = json.loads(p["mf"].get("photo_review") or "null") or {}
            except json.JSONDecodeError:
                r = {}
            return not any(k != "map" for k in r.get("slots", {})) and not any("origin map" not in f for f in r.get("flags", []))
        todo = sorted((p for p in S.products("status:active", all_pages=True) if needs(p)), key=lambda p: p["handle"])
        items = [p for k, p in enumerate(todo) if k % n == i]
        print(f"::notice title=fill {i}/{n}::{len(items)} of {len(todo)} products without a full photo set")
    else:
        handles = [h.strip() for a in sys.argv[2:] for h in a.replace(",", " ").split() if h.strip()]
        items = []
        for h in (handles if mode == "maps" else handles[:10]):  # maps need no Replicate calls, so no limit
            found = S.products(f"handle:{h}")
            if found:
                items.append(found[0])
            else:
                print(f"::warning::No product with handle {h}")
    # Generate starts this job before Save: what it found (maker page, origin, colour) stands in for the product's fields.
    try:
        hints = json.loads(os.environ.get("PHOTO_HINTS") or "{}") if mode in ("batch", "maps") else {}
    except json.JSONDecodeError:
        hints = {}
    for p in items:
        apply_hints(p, hints)
    summary = []
    for p in items:
        try:
            if "photos-queue" in p["tags"]:
                S.set_tag(p["id"], "photos-queue", False)  # first, so the schedule doesn't start the same product again
            r = fix(p, p["fix"]) if mode == "fix" else maps_only(p) if mode == "maps" else sizes_only(p) if mode == "sizes" else approve(p) if mode in ("approve-full", "approve-all") else process(p)
            got = ", ".join(r["slots"].keys()) or "nothing"
            line = f"{p['title']}: {got}" + (f" | {'; '.join(r['flags'])}" if r["flags"] else "")
            print(f"::notice title={p['handle']}::{line[:900]}")
            summary.append(line)
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            print(f"::error title={p['handle']}::{str(e)[:400]}")
            summary.append(f"{p['title']}: FAILED {str(e)[:200]}")
    with open("photo-summary.txt", "w") as fh:
        fh.write("\n".join(summary))


RANK = {"bottle photo": 0, "front label": 1, "back label": 2, "nutrition panel": 3, "origin map": 5}


def audit(p, ocr=False):
    """Problems with one product's gallery against the 5-slot standard."""
    ms = p["media"]
    roles = [role(m["alt"]) for m in ms]
    out = []
    for need in ("bottle photo", "front label"):
        if need not in roles:
            out.append(f"missing {need}")
    for r in set(roles):
        if r and roles.count(r) > 1:
            out.append(f"{roles.count(r)} photos labelled {r}")
    if not MAKE_PANELS and "nutrition panel" in roles:
        out.append("has a generated nutrition panel (no longer used)")
    if "" in roles:
        out.append(f"{roles.count('')} photo(s) without a slot label in the alt text")
    for m, r in zip(ms, roles):
        im = m["image"]
        if (im["width"], im["height"]) != (2000, 2000):
            out.append(f"{r or 'unlabelled'} is {im['width']}x{im['height']}, not 2000x2000")
    ranks = [RANK.get(r, 4) for r in roles]
    if ranks != sorted(ranks):
        out.append("gallery out of order")
    for m, r in zip(ms, roles):
        if r == "back label" and "/files/std-" in m["image"]["url"] and "-back" in m["image"]["url"]:
            out.append("back label slot holds a made nutrition panel (should be the nutrition panel slot)")
        if r == "back label" and ocr:
            try:
                txt = S.ocr_regions(m["image"]["url"])[0].lower()
                if "generic panel" in txt or "not the producer" in txt:
                    out.append("back label is a made-up generic panel")
                elif "nutrition panel" in roles and NUTRITION_SHOWN.search(txt):
                    out.append("duplicate: back photo already shows nutrition and there is also a nutrition panel")
            except Exception:  # noqa: BLE001
                pass
    return out


def weekly_check(report=False):
    """Tags off-standard galleries 'Needs photos' (and clears it once fixed). report=True also writes report/photo-check.csv (with OCR of back labels)."""
    rows, n = [], 0
    for p in S.products("status:active", all_pages=True):
        probs = audit(p, ocr=report)
        rows.append((p["handle"], p["title"], len(p["media"]), "; ".join(probs)))
        bad = bool(probs)
        if not report and bad != ("Needs photos" in p["tags"]):  # the one-off report is read-only
            S.set_tag(p["id"], "Needs photos", bad)
            n += 1
    print(f"::notice::Photo check: {sum(1 for r in rows if r[3])} of {len(rows)} active products off-standard; {n} tags changed")
    # Breakdown by kind of problem (numbers and sizes stripped), so the summary is readable without the CSV.
    import collections
    kinds = collections.Counter()
    for r in rows:
        for prob in {re.sub(r"\d+x\d+", "WxH", re.sub(r"^\d+ ", "", x)) for x in r[3].split("; ") if x}:
            kinds[prob] += 1
    print("::notice title=Photo check by problem::" + " | ".join(f"{k}: {v}" for k, v in kinds.most_common(25)))
    if report:
        import csv
        import os
        os.makedirs("report", exist_ok=True)
        with open("report/photo-check.csv", "w", newline="") as fh:
            w = csv.writer(fh)
            w.writerow(["handle", "title", "photos", "problems"])
            w.writerows(sorted(rows, key=lambda r: (not r[3], r[0])))


if __name__ == "__main__":
    main()
