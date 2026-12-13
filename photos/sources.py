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


PRODUCT_Q = """query($q: String!) { products(first: 50, query: $q) { nodes {
  id handle title vendor productType createdAt tags
  media(first: 20) { nodes { id alt mediaContentType ... on MediaImage { image { url width height } } } }
  metafields(first: 40, namespace: "brdry") { nodes { key value } }
} } }"""


def products(query):
    out = []
    for p in gql(PRODUCT_Q, {"q": query})["products"]["nodes"]:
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


BACK_WORDS = re.compile(r"nutrition|ingredients|serving size|calories|energy|kcal|kj|carbohydrate|sugars|sodium|per 100", re.I)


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
    return re.sub(r"\s+", " ", s).strip()


PANEL_PROMPT = """You copy a drink's nutrition facts from its maker's product page text. Copy values EXACTLY as written there, never compute, convert or guess.
Return ONLY JSON: {"found": true|false, "serving": ["..."], "calories": ["Calories" or "Energy", "value as written"], "rows": [["Total Carbohydrate", "5g"], ["Sugars", "4g", true]], "ingredients": "ingredient list exactly as written, without the word Ingredients", "allergens": "allergen/warning sentence exactly as written, or empty"}
Use "found": false when the page has no nutrition facts and no ingredient list. Indented sub-rows (like Sugars under Carbohydrate) get true as a third item.

PAGE TEXT:
"""


def extract_panel(text):
    raw = llm(PANEL_PROMPT + text[:9000])
    m = re.search(r"\{[\s\S]*\}", raw)
    if not m:
        return None
    try:
        p = json.loads(m.group(0))
    except json.JSONDecodeError:
        return None
    return p if p.get("found") else None


def panel_check(p, page):
    """Every value on the panel must appear verbatim in the maker's page text. Returns (ok, problems, quote)."""
    hay = norm(page)
    problems = []

    def need(v, what):
        if v and norm(v) not in hay:
            problems.append(f'{what} "{v}" is not on the maker\'s page')

    for s in p.get("serving") or []:
        for num in re.findall(r"\d+(?:[.,]\d+)?\s*(?:fl\s*oz|oz|ml|g|servings?)?", s, re.I):
            need(num.strip(), "serving")
    if p.get("calories"):
        need(p["calories"][1], "calories")
    for r in p.get("rows") or []:
        need(r[1], r[0])
        if not re.search(re.escape(norm(r[0]).split(" ")[-1]), hay):
            problems.append(f'row "{r[0]}" is not on the maker\'s page')
    ing = (p.get("ingredients") or "").strip().rstrip(".")
    need(ing, "ingredients")
    need((p.get("allergens") or "").strip().rstrip("."), "allergen line")
    if not (p.get("rows") or p.get("calories") or ing):
        problems.append("nothing to show")
    quote = ""
    if ing and norm(ing) in hay:
        i = hay.index(norm(ing))
        quote = hay[max(0, i - 40): i + len(norm(ing)) + 10]
    elif p.get("calories"):
        v = norm(p["calories"][1])
        i = hay.find(v)
        quote = hay[max(0, i - 80): i + 120] if i >= 0 else ""
    return not problems, problems, quote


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
