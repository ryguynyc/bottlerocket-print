"""Shopify, Replicate and maker-page access for the photo standard, plus the checks that keep it honest."""
import html as htmllib
import json
import os
import re
import time
import urllib.parse

import requests

SHOP = os.environ.get("SHOP", "ethc-tyw77f-bp.myshopify.com")
CLIENT_ID = os.environ.get("SHOPIFY_CLIENT_ID", "880568b87da2bef745603ad19896d3ad")
API = "2026-07"
UA = {"User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36"}

# ── Shopify ──
_token = None


def token():
    global _token
    if not _token:
        r = requests.post(f"https://{SHOP}/admin/oauth/access_token", data={
            "grant_type": "client_credentials", "client_id": CLIENT_ID, "client_secret": os.environ["SHOPIFY_CLIENT_SECRET"]}, timeout=30)
        r.raise_for_status()
        _token = r.json()["access_token"]
    return _token


def gql(query, variables=None):
    for attempt in range(5):
        r = requests.post(f"https://{SHOP}/admin/api/{API}/graphql.json", json={"query": query, "variables": variables or {}},
                          headers={"X-Shopify-Access-Token": token()}, timeout=60)
        j = r.json()
        if r.status_code == 429 or (j.get("errors") and "THROTTLED" in json.dumps(j["errors"])):
            time.sleep(2 + attempt * 2)
            continue
        if j.get("errors"):
            raise RuntimeError(f"Shopify: {json.dumps(j['errors'])[:300]}")
        return j["data"]
    raise RuntimeError("Shopify: throttled")


PRODUCT_Q = """query($q: String!, $c: String) { products(first: 50, query: $q, after: $c) { pageInfo { hasNextPage endCursor } nodes {
  id handle title vendor productType createdAt tags
  media(first: 20) { nodes { id alt mediaContentType ... on MediaImage { image { url width height } } } }
  metafields(first: 40, namespace: "brdry") { nodes { key value } }
} } }"""


def products(query, all_pages=False):
    out, cursor = [], None
    while True:
        d = gql(PRODUCT_Q, {"q": query, "c": cursor})["products"]
        out += _shape(d["nodes"])
        if not (all_pages and d["pageInfo"]["hasNextPage"]):
            return out
        cursor = d["pageInfo"]["endCursor"]


def _shape(nodes):
    out = []
    for p in nodes:
        p["mf"] = {m["key"]: m["value"] for m in p.pop("metafields")["nodes"]}
        p["media"] = [m for m in p["media"]["nodes"] if m.get("image")]
        out.append(p)
    return out


def upload_jpg(data, filename, alt):
    """Stores a JPG in Shopify Files (not attached to any product). Returns {id, url}."""
    t = gql("""mutation($i: [StagedUploadInput!]!) { stagedUploadsCreate(input: $i) {
      stagedTargets { url resourceUrl parameters { name value } } userErrors { message } } }""",
            {"i": [{"filename": filename, "mimeType": "image/jpeg", "resource": "IMAGE", "httpMethod": "POST", "fileSize": str(len(data))}]})
    tgt = t["stagedUploadsCreate"]["stagedTargets"][0]
    form = {p["name"]: p["value"] for p in tgt["parameters"]}
    r = requests.post(tgt["url"], data=form, files={"file": (filename, data, "image/jpeg")}, timeout=120)
    r.raise_for_status()
    f = gql("""mutation($f: [FileCreateInput!]!) { fileCreate(files: $f) { files { id } userErrors { message } } }""",
            {"f": [{"originalSource": tgt["resourceUrl"], "contentType": "IMAGE", "alt": alt, "filename": filename}]})
    errs = f["fileCreate"]["userErrors"]
    if errs:
        raise RuntimeError(f"fileCreate: {errs}")
    fid = f["fileCreate"]["files"][0]["id"]
    for _ in range(30):
        n = gql("""query($id: ID!) { node(id: $id) { ... on MediaImage { fileStatus image { url } } } }""", {"id": fid})["node"]
        if n and n.get("image"):
            return {"id": fid, "url": n["image"]["url"]}
        if n and n.get("fileStatus") == "FAILED":
            raise RuntimeError("Shopify could not process the image")
        time.sleep(2)
    return {"id": fid, "url": ""}


def set_review(product_id, review):
    d = gql("""mutation($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { userErrors { message } } }""",
            {"m": [{"ownerId": product_id, "namespace": "brdry", "key": "photo_review", "type": "json", "value": json.dumps(review)}]})
    if d["metafieldsSet"]["userErrors"]:
        raise RuntimeError(str(d["metafieldsSet"]["userErrors"]))
    gql("""mutation($id: ID!, $t: [String!]!) { tagsAdd(id: $id, tags: $t) { userErrors { message } } }""", {"id": product_id, "t": ["photo-review"]})


def set_tag(product_id, tag, on):
    m = "tagsAdd" if on else "tagsRemove"
    gql(f"""mutation($id: ID!, $t: [String!]!) {{ {m}(id: $id, tags: $t) {{ userErrors {{ message }} }} }}""", {"id": product_id, "t": [tag]})


# ── Replicate ──
_versions = {}


def replicate(model, inp):
    H = {"Authorization": f"Bearer {os.environ['REPLICATE_API_TOKEN']}", "Content-Type": "application/json"}
    official = model.startswith("meta/")
    if not official and model not in _versions:
        _versions[model] = requests.get(f"https://api.replicate.com/v1/models/{model}", headers=H, timeout=30).json()["latest_version"]["id"]
    for attempt in range(8):
        if official:
            r = requests.post(f"https://api.replicate.com/v1/models/{model}/predictions", headers={**H, "Prefer": "wait=60"}, json={"input": inp}, timeout=90)
        else:
            r = requests.post("https://api.replicate.com/v1/predictions", headers={**H, "Prefer": "wait=60"},
                              json={"version": _versions[model], "input": inp}, timeout=90)
        p = r.json()
        if r.status_code != 429:
            break
        time.sleep(min(max(float(p.get("retry_after") or 10), 2), 30))
    if r.status_code >= 400:
        raise RuntimeError(f"Replicate {model}: {r.status_code} {str(p.get('detail', ''))[:200]}")
    for _ in range(40):
        if p.get("status") in ("succeeded", "failed", "canceled"):
            break
        time.sleep(5)
        p = requests.get(p["urls"]["get"], headers=H, timeout=30).json()
    if p.get("status") != "succeeded":
        raise RuntimeError(f"Replicate {model}: {p.get('status')} {str(p.get('error', ''))[:200]}")
    return p["output"]


def output_url(out):
    if isinstance(out, str):
        return out
    if isinstance(out, list):
        return output_url(out[0])
    if isinstance(out, dict):
        return out.get("image") or out.get("output") or out.get("png") or out.get("url") or ""
    return ""


def cutout(url):
    return output_url(replicate("men1scus/birefnet", {"image": url}))


def ocr_regions(url):
    """Florence-2 'OCR with Region': (text, [(x0,y0,x1,y1)...], [(label, box)...])."""
    out = replicate("lucataco/florence-2-large", {"image": url, "task_input": "OCR with Region"})
    s = out if isinstance(out, str) else json.dumps(out)
    labels = re.findall(r"labels['\"]?\s*:\s*\[(.*?)\]", s, re.S)
    words = re.findall(r"'([^']*)'|\"([^\"]*)\"", labels[0]) if labels else []
    words = [a or b for a, b in words]
    words = [w.replace("</s>", "").strip() for w in words]
    boxes = []
    m = re.search(r"quad_boxes['\"]?\s*:\s*\[(.*?\])\s*\]", s, re.S)
    if m:
        for q in re.findall(r"\[([^\[\]]+)\]", m.group(1)):
            n = [float(v) for v in q.split(",") if v.strip()]
            if len(n) >= 8:
                xs, ys = n[0:8:2], n[1:8:2]
                boxes.append((min(xs), min(ys), max(xs), max(ys)))
    return (" ".join(words) or s.replace("</s>", " ")), boxes, list(zip(words, boxes))


def llm(prompt):
    out = replicate("meta/meta-llama-3-70b-instruct", {"prompt": prompt, "max_tokens": 1500, "temperature": 0})
    return "".join(out) if isinstance(out, list) else str(out)


# ── The maker's page ──
def fetch(url, timeout=20):
    r = requests.get(url, headers=UA, timeout=timeout)
    r.raise_for_status()
    return r


def page_text(html):
    s = re.sub(r"<script(?![^>]*ld\+json)[\s\S]*?</script>", " ", html, flags=re.I)
    s = re.sub(r"<style[\s\S]*?</style>", " ", s, flags=re.I)
    s = re.sub(r"<(br|/p|/li|/h\d|/div|/tr|/td|/th)\b[^>]*>", "\n", s, flags=re.I)
    s = re.sub(r"<[^>]+>", " ", s)
    s = htmllib.unescape(s)
    s = re.sub(r"[ \t\r\f\v]+", " ", s)
    return re.sub(r"\n\s*\n+", "\n", s).strip()


def maker_page(url):
    """{url, text, images} from the maker's own product page. Shopify-based maker sites also give product JSON."""
    r = fetch(url)
    html = r.text
    text = page_text(html)
    imgs = []
    base = url.split("?")[0].split("#")[0].rstrip("/")
    if "/products/" in base:
        try:
            j = fetch(base + ".js").json()
            imgs += ["https:" + i if i.startswith("//") else i for i in j.get("images", [])]
            text += "\n" + page_text(j.get("description") or "")
        except Exception:
            pass
    for m in re.finditer(r'<meta[^>]+property=["\']og:image(?::secure_url)?["\'][^>]+content=["\']([^"\']+)', html, re.I):
        imgs.append(m.group(1))
    for m in re.finditer(r'<img[^>]+(?:data-src|src)=["\']([^"\']+\.(?:png|jpe?g|webp)[^"\']*)', html, re.I):
        imgs.append(m.group(1))
    clean = []
    for i in imgs:
        i = htmllib.unescape(i)
        if i.startswith("//"):
            i = "https:" + i
        i = urllib.parse.urljoin(url, i)
        if not i.startswith("https://") or re.search(r"logo|icon|favicon|badge|payment|flag|sprite|placeholder", i, re.I):
            continue
        key = re.sub(r"[?&](width|v|crop|height)=[^&]*", "", i)
        if key not in [re.sub(r"[?&](width|v|crop|height)=[^&]*", "", c) for c in clean]:
            clean.append(i)
    return {"url": url, "text": text, "images": clean[:10]}


BACK_WORDS = re.compile(r"nutrition|ingredients|serving size|calories|energy|kcal|kj|carbohydrate|sugars|sodium|per 100|maisting|sudedamosios|energetin|angliavandeni|zutaten|nährwert|ingrédients|valeur énerg|ingredienti|valori nutri|ingredientes", re.I)


def is_back(text):
    return len(BACK_WORDS.findall(text)) >= 2


STOP = set("the and non alcoholic alcohol free zero wine wines beer blend pack bottle bottles can cans product products shop www com "
           "https http html collections with for from drink drinks na ml oz fl".split())


def keywords(title, vendor=""):
    brand = set(re.findall(r"[a-z0-9]+", vendor.lower()))
    words = re.findall(r"[a-z]+", title.lower())
    return [w for w in dict.fromkeys(words) if len(w) >= 3 and w not in STOP and w not in brand]


def hits(text, kws):
    t = text.lower()
    return sum(1 for k in kws if re.search(rf"\b{re.escape(k)}\b", t))


# ── Nutrition panel: values must appear word for word on the maker's page ──
def norm(s):
    s = htmllib.unescape(str(s)).lower()
    s = s.replace("’", "'").replace("‘", "'").replace("“", '"').replace("”", '"').replace(" ", " ")
    s = re.sub(r"(\d)\s+(g|mg|mcg|kcal|kj|cal|ml|%)\b", r"\1\2", s)
    s = re.sub(r"\s*:\s*", ": ", s)
    return re.sub(r"\s+", " ", s).strip()


PANEL_PROMPT = """You copy a drink's nutrition facts from its maker's product page text. Copy labels and values EXACTLY as written there (same words, e.g. "Total carbs" stays "Total carbs"), never compute, convert, rename or guess. Leave out anything you can't copy word for word.
If the page is not in English, copy everything in the page's own language (do NOT translate) and name the language in "language".
Return ONLY JSON: {"found": true|false, "language": "English", "serving": ["..."], "calories": ["Calories" or "Energy", "value as written"], "rows": [["Total Carbohydrate", "5g", false, "2%"], ["Sugars", "4g", true, ""]], "notes": "other lines exactly as written (e.g. Not a significant source of ...), or empty", "ingredients": "ingredient list exactly as written, without the word Ingredients", "allergens": "every allergen / Contains / May contain / warning sentence exactly as written, joined with a space, or empty"}
Include EVERY nutrition row the page lists (vitamins and minerals too), with its % Daily Value as the 4th item when the page gives one, the servings line(s), the full ingredient list and every allergen or warning line.
"serving" is the one header the values refer to (e.g. "Per 100ml" or "Serving size 12 fl oz"). If the table has several columns (e.g. 50ml / 100ml / 500ml), use only the per 100ml column's values (else the per serving column) and put just that column's header in "serving".
Use "found": false when the page has no nutrition facts and no ingredient list. Indented sub-rows (like Sugars under Carbohydrate) get true as a third item.

PAGE TEXT:
"""


NUTRI_RE = re.compile(r"nutrition|ingredients|calories|kcal|serving|carbohydrate|carbs|sugar|sodium|protein|allergen|maisting|sudedamosios|energetin|angliavandeni|zutaten|nährwert|ingrédients|ingredienti|ingredientes", re.I)


def nutrition_excerpt(text, limit=9000):
    """Long pages put nutrition near the end: send the parts around nutrition words, not just the top."""
    if len(text) <= limit:
        return text
    spans = []
    for m in NUTRI_RE.finditer(text):
        a, b = max(0, m.start() - 300), min(len(text), m.end() + 600)
        if spans and a <= spans[-1][1]:
            spans[-1][1] = max(spans[-1][1], b)
        else:
            spans.append([a, b])
    out = " … ".join(text[a:b] for a, b in spans)
    return (out or text)[:limit]


LAST_READ = {"why": ""}


def parse_json(raw):
    """First JSON object in the reply. The model sometimes adds words or a second object after it, which a greedy {...} match chokes on."""
    i = raw.find("{")
    while i >= 0:
        try:
            return json.JSONDecoder().raw_decode(raw[i:])[0]
        except json.JSONDecodeError:
            i = raw.find("{", i + 1)
    return None


def extract_panel(text, title=""):
    who = (f"\nThe product is \"{title}\". If the page shows panels for several products or versions (e.g. a Light version too), copy only this product's panel.\n") if title else ""
    raw = llm(PANEL_PROMPT.replace("\nPAGE TEXT:", who + "\nPAGE TEXT:") + nutrition_excerpt(text))
    p = parse_json(raw)
    if not isinstance(p, dict):
        LAST_READ["why"] = "reader reply wasn't readable: " + re.sub(r"\s+", " ", raw)[:120]
        return None
    if not p.get("found"):
        LAST_READ["why"] = "reader said the page has none"
        return None
    LAST_READ["why"] = ""
    return p


def panel_check(p, page):
    """Keep only what appears word for word on the maker's page. Returns (ok, notes, quote) and prunes p in place.
    ok needs at least the calories or the ingredient list verified; dropped lines are listed in notes."""
    hay = norm(page)
    notes = []
    on = lambda v: bool(v) and norm(v) in hay
    label_on = lambda lab: bool(re.search(re.escape(norm(lab).split(" ")[-1].rstrip(":")), hay))

    serving = []
    for s_ in p.get("serving") or []:
        nums = re.findall(r"\d+(?:[.,]\d+)?\s*(?:fl\s*oz|oz|ml|g|servings?)?", s_, re.I)
        if nums and all(on(n.strip()) for n in nums):
            serving.append(s_)
        else:
            notes.append(f'left out serving "{s_}"')
    p["serving"] = serving
    if p.get("calories") and not (on(p["calories"][1]) and label_on(p["calories"][0])):
        notes.append(f'left out calories "{p["calories"][1]}"')
        p["calories"] = None
    rows = []
    for r in p.get("rows") or []:
        r = list(r)
        if len(r) > 3 and r[3] and not on(r[3]):
            notes.append(f'left out % daily value "{r[3]}" for {r[0]}')
            r[3] = ""
        if on(r[1]) and label_on(r[0]):
            rows.append(r)
        else:
            notes.append(f'left out "{r[0]} {r[1]}"')
    # a sub-row (e.g. Sugars) without its parent would mislead about what it belongs to: keep it only if the parent stayed
    kept = []
    for k, r in enumerate(rows):
        if len(r) > 2 and r[2] and not any(not (len(x) > 2 and x[2]) for x in rows[:k]):
            r = [r[0], r[1]]
        kept.append(r)
    # The calories/energy line is shown big above the rows: don't repeat it as a row.
    cal = norm((p.get("calories") or ["", ""])[1]) if p.get("calories") else ""
    kept = [r for r in kept if not (cal and norm(r[1]) == cal) and not re.match(r"^(calories|energy|energetin)", norm(r[0]))]
    p["rows"] = kept
    ing = (p.get("ingredients") or "").strip().rstrip(".")
    if ing and not on(ing):
        notes.append("left out the ingredient list (not word for word on the page)")
        ing = ""
    p["ingredients"] = ing
    al = (p.get("allergens") or "").strip().strip("*").rstrip(".")
    if al and not on(al):
        notes.append("left out the allergen line (not word for word on the page)")
        al = ""
    p["allergens"] = al
    nt = (p.get("notes") or "").strip().rstrip(".")
    if nt and not on(nt):
        notes.append("left out a footnote (not word for word on the page)")
        nt = ""
    p["notes"] = nt
    ok = bool(p.get("calories") or ing)
    if not ok:
        notes.insert(0, "neither calories nor ingredients could be verified")
    quote = ""
    if ing:
        i = hay.index(norm(ing))
        quote = hay[max(0, i - 40): i + len(norm(ing)) + 10]
    elif p.get("calories"):
        i = hay.find(norm(p["calories"][1]))
        quote = hay[max(0, i - 80): i + 120] if i >= 0 else ""
    return ok, notes, quote


# Fixed label glossary for non-English panels (numbers are never translated, only the words).
GLOSSARY = {
    "energetinė vertė": "Energy", "riebalai": "Fat", "iš kurių sočiosios riebalų rūgštys": "of which saturates",
    "sočiosios riebalų rūgštys": "Saturates", "angliavandeniai": "Carbohydrate", "iš kurių cukrūs": "of which sugars",
    "cukrūs": "Sugars", "baltymai": "Protein", "druska": "Salt", "skaidulinės medžiagos": "Fibre",
    "maistingumas": "Nutrition", "100 ml maistingumas": "Per 100 ml",
}

def gloss(x):
    k = norm(x).rstrip(":")
    return {norm(a): b for a, b in GLOSSARY.items()}.get(k)


TRANSLATE_PROMPT = """Translate this {lang} text from a drink label into English, literally, keeping every item and its order. Do not add, drop or explain anything. Return only the English text.

TEXT:
"""


LANG_NAMES = {"lt": "Lithuanian", "de": "German", "fr": "French", "it": "Italian", "es": "Spanish", "nl": "Dutch", "sv": "Swedish", "da": "Danish"}


def lang_name(x):
    x = (x or "").strip()
    return LANG_NAMES.get(x.lower().split("-")[0], x) if len(x) <= 5 else x


# Stem dictionaries: deterministic, so a translation can be checked. Anything unknown is left out, never guessed.
LABEL_STEMS = [  # (all stems must appear, English)
    (("soč",), "of which saturates"), (("cukr", "iš"), "of which sugars"), (("riebal",), "Fat"),
    (("angliavand",), "Carbohydrate"), (("cukr",), "Sugars"), (("baltym",), "Protein"),
    (("druska",), "Salt"), (("skaidul",), "Fibre"), (("energ",), "Energy"), (("maisting",), "Per 100 ml"),
]
TERM_STEMS = {
    "vanduo": "water", "sultys": "juice", "mėlyn": "blueberry", "juodųjų serbent": "blackcurrant", "aronij": "aronia (chokeberry)",
    "fermentuota arbata": "fermented tea", "cukrus": "sugar", "arbatos": "teas", "arbata": "tea", "kinrož": "hibiscus",
    "pu-erh": "pu-erh", "assam": "assam", "baltoji": "white", "žalioji": "green", "juodoji": "black",
    "angliarūgšt": "carbon dioxide", "prieskoniai": "spices", "cinamon": "cinnamon", "anyž": "anise", "imbier": "ginger",
    "kardamon": "cardamom", "gvazdikėl": "cloves", "juodieji pipirai": "black pepper", "pankolio sėkl": "fennel seeds",
    "druska": "salt", "rožių ekstrakt": "rose extract", "citrinų rūgšt": "citric acid", "ekologišk": "organic",
}


def label_en(lab):
    n = norm(lab)
    for stems, en in LABEL_STEMS:
        if all(st in n for st in stems):
            return en
    return None


def terms_en(text):
    """Translate an ingredient list term by term; None if any term is unknown."""
    out = []
    for part in re.split(r"([,;:()]|\.\s)", text):
        core = part.strip()
        if not core or re.fullmatch(r"[,;:()]|\.", core):
            out.append(part)
            continue
        star = "*" if core.endswith("*") else ""
        key = norm(core.rstrip("*"))
        en = next((v for k, v in sorted(TERM_STEMS.items(), key=lambda kv: -len(kv[0])) if key.startswith(k) or key == k), None)
        if en is None:
            return None
        out.append((" " if part.startswith(" ") else "") + en + star + (" " if part.endswith(" ") else ""))
    s = "".join(out)
    return s[:1].upper() + s[1:]


def translate_panel(p):
    """Words to English after the original was verified on the page: fixed stem dictionaries only.
    Returns (panel, notes). Lines whose words aren't in the dictionaries are left out and listed."""
    q, notes = dict(p), []
    q["original"] = {k: p.get(k) for k in ("serving", "calories", "rows", "ingredients", "allergens")}
    if q.get("calories"):
        q["calories"] = [label_en(q["calories"][0]) or "Energy", q["calories"][1]]
    rows = []
    for r in q.get("rows") or []:
        en = label_en(r[0])
        if en:
            rows.append([en, r[1], en.startswith("of which")] + list(r[3:4]))
        else:
            notes.append(f'left out "{r[0]} {r[1]}" (no fixed translation)')
    q["rows"] = rows
    q["serving"] = [x for x in (label_en(x) for x in q.get("serving") or []) if x]
    if q.get("ingredients"):
        en = terms_en(q["ingredients"])
        if en is None:
            notes.append("left out the ingredient list (a word has no fixed translation)")
        q["ingredients"] = en or ""
    if q.get("allergens"):
        notes.append("left out the allergen line (no fixed translation)")
        q["allergens"] = ""
    return q, notes


def cross_check(p, mf):
    """Flags where the panel disagrees with what the product already says (not a blocker)."""
    flags = []
    cal = (p.get("calories") or [None, ""])[1]
    if cal and mf.get("calories"):
        k = re.search(r"(\d+(?:[.,]\d+)?)\s*k?cal", cal, re.I)
        a = [k.group(1).replace(",", ".")] if k else re.findall(r"\d+(?:\.\d+)?", cal)
        b = re.findall(r"\d+(?:\.\d+)?", mf["calories"])
        if a and b and abs(float(a[0]) - float(b[0])) >= 1:
            flags.append(f"calories differ: panel {cal}, product says {mf['calories']} (serving sizes may differ)")
    return flags


# ── ABV from the bottle label (RyanG, Dec 14 2026: the label first; the maker's site only when the label shows no %) ──
# Same rules as generator/src/abv.js: 0 -> "0.0%", under 0.5 (or "<", "less than", "0-0.5") -> "<0.5%", else as stated.
_LT = r"(<|≤|less than|under|below|max(?:imum)?\.?|(?:does )?not (?:exceed|more than)|not exceeding|up to|0(?:[.,]0+)?\s*[–—-]\s*)?"
_NUM = r"(\d{1,2}(?:[.,]\d{1,3})?)"
_UNIT = r"(?:abv|alc(?:ohol)?\.?(?:\s*(?:/|by)\s*vol(?:ume)?\.?)?|vol\.?)"
_ABV_RES = [re.compile(_LT + r"\s*" + _NUM + r"\s*%\s*" + _UNIT, re.I),
            re.compile(r"(?:abv|alcohol(?:\s+content)?|alc\.?\s*/?\s*vol\.?)\s*[:\-]?\s*" + _LT + r"\s*" + _NUM + r"\s*%", re.I)]


def normalize_abv(less_than, n):
    try:
        v = float(str(n).replace(",", "."))
    except ValueError:
        return ""
    if v == 0 and not less_than:
        return "0.0%"
    if v < 0.5 or (less_than and v <= 0.5):
        return "<0.5%"
    return str(n).replace(",", ".") + "%"


def label_abv(text):
    """First ABV figure printed on a label photo's text: {"value", "quote"} or None (words alone don't count here)."""
    best = None
    for rx in _ABV_RES:
        m = rx.search(text or "")
        if m:
            v = normalize_abv(m.group(1), m.group(2))
            if v and (best is None or m.start() < best[0]):
                best = (m.start(), v, text[max(0, m.start() - 20): m.end() + 10].strip())
    return {"value": best[1], "quote": best[2]} if best else None


# ── Item size (container volume + pack count), quoted from where it is stated; blank when nobody states it ──
# Volume: the label's net contents first (never a "serving size" or "per 100 ml" figure), then the maker page, then the title.
# Pack: only from the title (what the store sells), or a label/maker line like "4 x 9.3 fl oz".
_VOL = re.compile(r"(?<![\d.])(\d{1,4}(?:[.,]\d{1,2})?)\s*(ml|cl|l|ltr|liter|litre|fl\.?\s*oz|oz)\b", re.I)
_NOT_NET = re.compile(r"serv|per\b|values|energy|pour|nutrition|\bfor\b|off|save|\$", re.I)
_PACK_TITLE = re.compile(r"\b(\d{1,2})\s*[- ]?\s*(?:pack|pk)\b|\b(\d{1,2})\s*[x×]\s*\d", re.I)
_PACK_LINE = re.compile(r"\b(\d{1,2})\s*[x×]\s*\d{1,4}(?:[.,]\d+)?\s*(?:ml|cl|fl|oz)", re.I)
_CONT = re.compile(r"\b(can|bottle)s?\b", re.I)


def _vol_text(m):
    n, u = m.group(1).replace(",", "."), re.sub(r"[\s.]+", " ", m.group(2).lower()).strip()
    u = {"ltr": "l", "liter": "l", "litre": "l", "fl oz": "fl oz", "floz": "fl oz"}.get(u.replace(" ", "") if u.replace(" ", "") == "floz" else u, u)
    return f"{n} {'L' if u == 'l' else u}"


def net_volume(text):
    """First volume in the text that isn't a serving / per-100 ml / price figure, with its quote."""
    for m in _VOL.finditer(text or ""):
        try:
            v = float(m.group(1).replace(",", "."))
        except ValueError:
            continue
        before = text[max(0, m.start() - 20): m.start()]
        if v <= 0 or _NOT_NET.search(before) or (m.group(2).lower() in ("ml",) and v < 30):
            continue
        return _vol_text(m), text[max(0, m.start() - 25): m.end() + 20].strip()
    return None


def item_size(sources, title=""):
    """sources: [(name, text)] for the volume, in priority order. Returns {"value", "volume", "pack", "container", "source", "quote"} or None."""
    vol = None
    for name, text in sources + [("title", title)]:
        r = net_volume(text)
        if r:
            vol = (r[0], name, r[1])
            break
    pack = None
    m = _PACK_TITLE.search(title or "")
    if m and int(m.group(1) or m.group(2)) > 1:
        pack = (int(m.group(1) or m.group(2)), "title", title)
    else:
        for name, text in sources:
            m = _PACK_LINE.search(text or "")
            if m and int(m.group(1)) > 1:
                pack = (int(m.group(1)), name, text[max(0, m.start() - 15): m.end() + 10].strip())
                break
    if not vol and not pack:
        return None
    c = _CONT.search(title or "")
    cont = c.group(1).lower() if c else ""
    value = " ".join(x for x in [vol[0] if vol else "", cont] if x) + (f", {pack[0]}-pack" if pack else "")
    return {"value": value.strip(", "), "volume": vol[0] if vol else "", "pack": pack[0] if pack else 1, "container": cont,
            "source": "; ".join(dict.fromkeys(x[1] for x in (vol, pack) if x)),
            "quote": " | ".join(x[2] for x in (vol, pack) if x)[:240]}
