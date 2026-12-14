"""Photo standard batch runner (GitHub Actions).

  python photos/run.py batch HANDLE [HANDLE ...]   make the 3 standard photos for these products into the review queue
  python photos/run.py new                         same, for products created in the last 3 hours without photos in review
  python photos/run.py check                       weekly: tag products whose gallery is off-standard "Needs photos"

Nothing goes live here. Each product gets brdry.photo_review (json) + the "photo-review" tag; staff approve in the admin
("Photo review" card on the product page, or "Approve photos" for selected products).
"""
import datetime as dt
import io
import json
import re
import sys
import traceback
import urllib.parse

import requests
from PIL import Image

import compose as C
import sources as S

ROLES = ("bottle photo", "front label", "back label")


def role(alt):
    a = (alt or "").lower()
    for r in ROLES + ("origin map",):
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
    kws = S.keywords(title, p.get("vendor", ""))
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

    for c in cands:
        try:
            c["text"], c["boxes"], c["words"] = S.ocr_regions(c["url"])
        except Exception as e:  # noqa: BLE001
            c["text"], c["boxes"], c["words"] = "", [], []
            c["err"] = str(e)[:120]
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
    if not front and bottle and bottle["cand"]["boxes"] and not bottle["info"]["rotated"]:
        box = C.keep_main(C.mask_of(bottle["cut"]))
        # Ignore text on the neck/capsule when the body has text too (sparkling-wine style bottles).
        bxs = bottle["cand"]["boxes"]
        body = [b for b in bxs if ((b[1] + b[3]) / 2 - box[1]) >= 0.35 * (box[3] - box[1])]
        w = C.label_window(body or bxs, box, bottle["cut"].size)
        named = [b for t, b in bottle["cand"].get("words", []) if S.hits(t, kws)]
        if w and not body and named and all(((b[1] + b[3]) / 2 - box[1]) < 0.35 * (box[3] - box[1]) for b in named):
            flags.append("label name found only on the neck; no front label close-up")
            w = None
        if w:
            front = {"img": C.front_slot_from_window(bottle["cut"], w), "src": bottle["cand"]["url"], "how": "cropped from the product photo around the label name"}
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
        flags.append("no front label close-up (no readable label text)")

    # ── Slot 3: back label: a real photo, else a panel from the maker's page text, checked word for word ──
    back = None
    backs = [c for c in cands if c["back"]]
    for c in backs:
        if "generic panel" in c["text"].lower() or "not the producer" in c["text"].lower():
            c["skip"] = True
            flags.append("current back label is a made-up generic panel: replaced")
    backs.sort(key=lambda c: 0 if c["from"] == "product back label" else 1)  # keep first
    for c in backs:
        if c.get("skip"):
            continue
        if c["from"] == "maker" or c["hits"] or c["from"].startswith("product"):
            try:
                back = {"img": C.back_slot(load(c["url"]), c.get("words")), "kind": "photo", "src": c["url"], "kept": c["from"] == "product back label"}
                break
            except Exception:  # noqa: BLE001
                pass
    if not back and maker and maker.get("text"):
        try:
            panel = S.extract_panel(maker["text"])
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
                    flags.append(f"back label translated from {lang} with a fixed word list: numbers and {lang} words checked on the maker's page")
                    flags += ["back label: " + n for n in tnotes]
                    if "*" in panel.get("ingredients", "") and re.search(r"\*\s*ekologišk", maker["text"], re.I):
                        panel["ingredients"] += ". *Organic"
                    panel["source"] = f"Translated from {lang}. Nutrition and ingredients as published by {p.get('vendor') or 'the maker'} ({domain}), {today}."
                else:
                    panel["source"] = f"Nutrition and ingredients as published by {p.get('vendor') or 'the maker'} ({domain}), {today}."
                back = {"img": C.render_panel(panel), "kind": "panel", "src": maker["url"], "quote": quote, "panel": panel}
                flags += S.cross_check(panel, p["mf"])
                flags += ["back label: " + n for n in problems]
            else:
                flags.append("no back label: the maker's nutrition text didn't match word for word (" + "; ".join(problems[:3]) + ")")
        elif not back:
            flags.append("no back label: the maker publishes no nutrition facts or ingredients")

    # ── Store the new photos in Files (not on the product) and queue them for review ──
    review = {"version": 1, "created": dt.datetime.utcnow().isoformat(timespec="seconds") + "Z", "slots": {}, "flags": flags}
    for key, item, alt in (("bottle", bottle, "bottle photo"), ("front", front, "front label"), ("back", back, "back label")):
        if not item:
            continue
        f = S.upload_jpg(jpg(item["img"]), f"std-{handle}-{key}.jpg", f"{title} – {alt}")
        slot = {"file_id": f["id"], "url": f["url"], "kept": bool(item.get("kept"))}
        if key == "bottle":
            slot.update(source=item["cand"]["url"], rotated=item["info"]["rotated"])
        elif key == "front":
            slot.update(source=item["src"], how=item["how"])
        else:
            slot.update(kind=item["kind"], source=item["src"])
            if item["kind"] == "panel":
                slot.update(quote=item["quote"][:400], checked=today)
        review["slots"][key] = slot
    S.set_review(p["id"], review)  # also when nothing was found, so the review screen shows why
    return review


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else "batch"
    if mode == "check":
        return weekly_check()
    if mode == "new":
        since = (dt.datetime.utcnow() - dt.timedelta(hours=3)).strftime("%Y-%m-%dT%H:%M:%SZ")
        items = [p for p in S.products(f"created_at:>'{since}'") if "photo-review" not in p["tags"]]
    else:
        handles = [h.strip() for a in sys.argv[2:] for h in a.replace(",", " ").split() if h.strip()]
        items = []
        for h in handles[:10]:
            found = S.products(f"handle:{h}")
            if found:
                items.append(found[0])
            else:
                print(f"::warning::No product with handle {h}")
    summary = []
    for p in items:
        try:
            r = process(p)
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


def weekly_check():
    """Tags off-standard galleries 'Needs photos' (and clears it once fixed)."""
    cursor, n = None, 0
    while True:
        d = S.gql("""query($c: String) { products(first: 100, after: $c, query: "status:active") {
          nodes { id tags media(first: 10) { nodes { alt ... on MediaImage { image { width height } } } } }
          pageInfo { hasNextPage endCursor } } }""", {"c": cursor})["products"]
        for p in d["nodes"]:
            ms = [m for m in p["media"]["nodes"] if m.get("image")]
            have = {role(m["alt"]): m["image"] for m in ms}
            ok = all(r in have and have[r]["width"] == 2000 and have[r]["height"] == 2000 for r in ROLES)
            order = [role(m["alt"]) for m in ms if role(m["alt"]) in ROLES]
            ok = ok and order[:3] == list(ROLES) and role(ms[0]["alt"]) == "bottle photo"
            if ok == ("Needs photos" in p["tags"]):
                S.set_tag(p["id"], "Needs photos", not ok)
                n += 1
        if not d["pageInfo"]["hasNextPage"]:
            break
        cursor = d["pageInfo"]["endCursor"]
    print(f"::notice::Weekly photo check changed {n} product tags")


if __name__ == "__main__":
    main()
