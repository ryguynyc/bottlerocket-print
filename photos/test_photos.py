"""python -m pytest photos  (or: python photos/test_photos.py)"""
import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
import numpy as np
from PIL import Image, ImageDraw

import compose as C
import sources as S


def bottle(angle=0, size=(800, 1200)):
    im = Image.new("RGBA", size, (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rectangle((330, 150, 470, 1050), fill=(120, 20, 40, 255))
    d.rectangle((370, 60, 430, 150), fill=(200, 200, 200, 255))
    return im.rotate(angle, resample=Image.BICUBIC, expand=False)


def test_bottle_slot_standard():
    img, info = C.bottle_slot(bottle())
    assert img.size == (2000, 2000)
    m = C.mask_of(img)
    ys, xs = np.nonzero(m)
    assert abs((ys.max() + 1) - 1850) <= 2 and abs((ys.max() - ys.min() + 1) - 1700) <= 4
    assert abs((xs.min() + xs.max()) / 2 - 1000) <= 3


def test_straightens_tilt():
    for a in (12, -20):
        img, info = C.bottle_slot(bottle(a))
        assert abs(abs(info["rotated"]) - abs(a)) < 2, info
        ys, xs = np.nonzero(C.mask_of(img))
        # Upright again: the product is much taller than wide.
        assert (ys.max() - ys.min()) > 4 * (xs.max() - xs.min()) * 0.9


def test_label_window_is_close_up():
    w = C.label_window([(340, 600, 460, 640), (350, 650, 450, 670)], (330, 60, 470, 1050), (800, 1200))
    side = w[2] - w[0]
    assert side == w[3] - w[1]
    assert 140 * 1.2 - 1 <= side <= 140 * 1.7 + 1
    assert w[1] <= 600 and w[3] >= 670


def test_panel_must_match_page_word_for_word():
    page = "Nutrition Facts Serving size 12 fl oz Calories 55 Total Carbs 12 g Sugar 9g INGREDIENTS: Coconut cream, organic pineapple juice concentrate."
    good = {"serving": ["Serving size 12 fl oz"], "calories": ["Calories", "55"], "rows": [["Total Carbs", "12g"], ["Sugar", "9g", True]],
            "ingredients": "Coconut cream, organic pineapple juice concentrate"}
    ok, problems, quote = S.panel_check(good, page)
    assert ok, problems
    assert "coconut cream" in quote
    bad = dict(good, rows=[["Total Carbs", "14g"]])
    ok, notes, _ = S.panel_check(bad, page)
    assert ok and bad["rows"] == [] and "14g" in notes[0]  # the wrong line is left out, not shown
    made_up = dict(good, ingredients="Coconut milk, dairy")
    assert S.panel_check(made_up, page)[0] and made_up["ingredients"] == ""
    nothing = {"calories": ["Calories", "60"], "ingredients": "Milk"}
    assert not S.panel_check(nothing, page)[0]


def test_panel_label_colon_pages():
    page = "NUTRITIONAL INFO Calories : 65 kcal Carbohydrates : 14 g Protein : <1 g Fat : 0 g INGREDIENTS : Water, Malted Barley, Oats"
    p = {"calories": ["Calories", "65 kcal"], "rows": [["Carbohydrates", "14 g"], ["Protein", "<1 g"]], "ingredients": "Water, Malted Barley, Oats"}
    ok, notes, _ = S.panel_check(p, page)
    assert ok and len(p["rows"]) == 2 and not notes, notes
    long = "x " * 8000 + page
    assert "Calories" in S.nutrition_excerpt(long)


def test_render_panel():
    im = C.render_panel({"calories": ["Calories", "55"], "rows": [["Total Carbs", "12g"]], "ingredients": "Water.", "source": "As published."})
    assert im.size == (2000, 2000)


def test_keywords():
    assert S.keywords("Newblood NA Red Blend", "Newblood") == ["red"]
    assert S.is_back("Nutrition Facts Serving size 1 can Calories 20")




def test_nutrition_box_drops_side_panel():
    words = [("Nutrition Facts", (100, 100, 700, 180)), ("Calories 20", (100, 400, 700, 460)),
             ("Ingredients: Water", (100, 1500, 700, 1560)), ("THE SPIRIT OF", (1000, 150, 1800, 230)),
             ("BOURBON", (950, 250, 1850, 350))]
    b = C.nutrition_box(words, (2000, 2000))
    assert b and b[2] < 900 and b[0] < 100


def test_tidy_case_keeps_words():
    q = C.tidy_case({"calories": ["ENERGY", "88.3 KJ (21.1 KCAL)"], "rows": [["SALT", "<0.1G"]], "ingredients": "WATER, SUGAR: CANE"})
    assert q["calories"] == ["Energy", "88.3 kJ (21.1 kcal)"] and q["rows"][0][1] == "<0.1g"
    assert q["ingredients"].lower() == "water, sugar: cane"


def test_translated_panel_keeps_numbers():
    p = {"language": "lt-LT", "serving": ["100 ml maistingumas"], "calories": ["Energetinė vertė", "57 kJ / 13 kcal"],
         "rows": [["Riebalai", "0 g"], ["iš kurių sočiosios riebalų rūgštys", "0 g"], ["iš kurių cukrūs", "3,22 g"], ["Keistas", "1 g"]],
         "ingredients": "vanduo, sultys (mėlynių*, aronijų*), pankolio sėklos*, rožių ekstraktas*"}
    q, notes = S.translate_panel(p)
    assert S.lang_name("lt-LT") == "Lithuanian"
    assert q["serving"] == ["Per 100 ml"] and q["calories"] == ["Energy", "57 kJ / 13 kcal"]
    assert [r[0] for r in q["rows"]] == ["Fat", "of which saturates", "of which sugars"] and "Keistas" in notes[0]
    assert q["ingredients"] == "Water, juice (blueberry*, aronia (chokeberry)*), fennel seeds*, rose extract*", q["ingredients"]
    assert S.translate_panel(dict(p, ingredients="vanduo, nežinomas"))[0]["ingredients"] == ""


def test_map_slot_square():
    im = Image.new("RGBA", (1440, 1080), (0, 0, 0, 0))
    ImageDraw.Draw(im).rectangle((200, 300, 1200, 800), fill=(86, 14, 120, 255))
    out = C.map_slot(im)
    assert out.size == (2000, 2000)
    a = np.asarray(out)
    ys, xs = np.where(a[:, :, 0] < 200)
    assert xs.min() == 100 and xs.max() == 1899  # 1000 wide map fitted to 1800, centred


def test_audit_flags_order_size_and_labels():
    import run as R
    img = lambda w=2000, h=2000, u="https://x/a.jpg": {"url": u, "width": w, "height": h}
    p = {"media": [{"alt": "X – front label", "image": img()}, {"alt": "X – bottle photo", "image": img(1600, 1600)},
                   {"alt": "X", "image": img()}, {"alt": "X – back label", "image": img(u="https://cdn/files/std-x-back.jpg")}]}
    probs = "; ".join(R.audit(p))
    assert "out of order" in probs and "1600x1600" in probs and "without a slot label" in probs and "made nutrition panel" in probs


def test_rotate_boxes_follow_the_image():
    # A straightened product: the label text boxes must move with it, so the front-label crop still finds the name.
    im = Image.new("L", (400, 800), 0)
    ImageDraw.Draw(im).rectangle((100, 300, 200, 340), fill=255)
    for ang in (5, -2.4, -7):
        r = im.rotate(ang, expand=True)
        b = C.rotate_boxes([(100, 300, 200, 340)], im.size, ang)[0]
        bb = r.getbbox()
        assert all(abs(x - y) <= 3 for x, y in zip(b, bb)), (ang, b, bb)


def test_generator_hints_fill_fields():
    import run as R
    p = {"mf": {"palette": "white_wine"}}
    R.apply_hints(p, {"brand_url": "https://woodys.wine/products/x", "origin": ["United States", "California"], "palette": "rose"})
    assert p["mf"] == {"brand_url": "https://woodys.wine/products/x", "origin": '["United States", "California"]', "palette": "rose"}
    q = {"mf": {}}
    R.apply_hints(q, {"brand_url": "javascript:x", "palette": "Rose; rm"})
    assert q["mf"] == {}


def test_label_abv():
    assert S.label_abv("DRINK RESPONSIBLY 0% ABV 187 ML")["value"] == "0.0%"
    assert S.label_abv("ALC. <0.5% VOL")["value"] == "<0.5%"
    assert S.label_abv("alcohol less than 0.5% by volume")["value"] == "<0.5%"
    assert S.label_abv("0.05% ABV")["value"] == "<0.5%"
    assert S.label_abv("non-alcoholic sparkling") is None


def test_item_size():
    z = S.item_size([("label photo", "WOODY'S 187 ML NON GMO"), ("maker page", "24 - 187ml bottles")], "Woody's Rose")
    assert z["volume"] == "187 ml" and z["pack"] == 1, z
    z = S.item_size([("label photo", "Serving Size 1T/15mL Amount 8.5 FL OZ / 251 ML GUAPO")], "El Guapo Orgeat Syrup")
    assert z["volume"] == "8.5 fl oz", z
    z = S.item_size([("maker page", "Typical values per 200ml Energy")], "Fever Tree Tonic")
    assert z is None
    z = S.item_size([("label photo", "12 FL OZ (355 ML)")], "Do'Mo Spicy Margarita 4-Pack")
    assert z["value"] == "12 fl oz, 4-pack" and z["source"] == "label photo; title", z
    z = S.item_size([("maker photo", "4 x 9.3 fl oz Bottles")], "Fentimans Ginger Beer")
    assert z["pack"] == 4, z
    assert S.item_size([("title", "")], "Juni") is None



if __name__ == "__main__":
    for k, v in list(globals().items()):
        if k.startswith("test_"):
            v()
            print("ok", k)
