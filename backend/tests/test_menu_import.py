"""Tests for the Excel reader. No database needed."""

import io

from openpyxl import Workbook

from app import menu_import as mi

HEAD = ["Category", "Dish", "Size", "Price", "Description", "Tags", "Allergens", "Bestseller", "Available"]


def make_xlsx(rows, header=HEAD, sheet="Menu"):
    wb = Workbook()
    ws = wb.active
    ws.title = sheet
    if header:
        ws.append(header)
    for r in rows:
        ws.append(r)
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def errors(rows, **kw):
    res = mi.parse_menu(make_xlsx(rows, **kw))
    return [(e.row, e.column, e.message) for e in res.errors]


def test_good_file_groups_sizes_into_one_dish():
    res = mi.parse_menu(make_xlsx([
        ["Biryani", "Chicken Biryani", "Half", 180, "Dum rice", "spicy, Non-Veg", "dairy", "yes", None],
        [None, "chicken biryani", "Full", "₹1,320.50", None, None, None, None, None],
        ["Starters", "Paneer Tikka", None, 240, None, "vegetarian", "none", "no", "no"],
    ]))
    assert res.errors == []
    assert [d.name for d in res.dishes] == ["Chicken Biryani", "Paneer Tikka"]
    biryani, tikka = res.dishes
    assert [(v.label, v.price) for v in biryani.variants] == [("Half", 18000), ("Full", 132050)]
    assert biryani.tags == ["spicy", "non-veg"] and biryani.allergens == ["dairy"]
    assert biryani.is_bestseller and biryani.is_available
    assert tikka.allergens == [] and not tikka.is_available and tikka.variants[0].label is None


def test_blank_allergens_mean_unknown_not_none():
    res = mi.parse_menu(make_xlsx([["A", "Soup", None, 100, None, None, None, None, None]]))
    assert res.dishes[0].allergens is None
    assert res.dishes[0].category == "A"
    res = mi.parse_menu(make_xlsx([[None, "Soup", None, 100, None, None, "unknown", None, None]]))
    assert res.dishes[0].allergens is None and res.dishes[0].category == "Other"


def test_price_problems_name_the_row_and_column():
    errs = errors([
        [None, "A", None, "two hundred"],
        [None, "B", None, -5],
        [None, "C", None, None],
        [None, "D", None, 12.345],
        [None, "E", None, 10**7],
        [None, "F", None, True],
    ])
    assert [(r, c) for r, c, _ in errs] == [(2, "Price"), (3, "Price"), (4, "Price"), (5, "Price"), (6, "Price"), (7, "Price")]
    assert "not a number" in errs[0][2]


def test_missing_dish_name_and_bad_yes_no():
    errs = errors([[None, None, None, 100], [None, "X", None, 100, None, None, None, "maybe", None]])
    assert (2, "Dish") in [(r, c) for r, c, _ in errs]
    assert (3, "Bestseller") in [(r, c) for r, c, _ in errs]


def test_duplicate_size_and_mixed_blank_size():
    errs = errors([
        [None, "Naan", "Large", 50], [None, "naan", "large", 60],
        [None, "Tea", None, 20], [None, "Tea", "Big", 30],
    ])
    msgs = " | ".join(m for _, _, m in errs)
    assert "appears twice" in msgs and "every row needs a size" in msgs


def test_conflicting_dish_details_across_rows():
    errs = errors([
        ["Mains", "Curry", "S", 100, None, None, "nuts, dairy"],
        ["Starters", "Curry", "L", 200, None, None, "dairy, nuts"],  # allergens same set, category differs
    ])
    assert len(errs) == 1 and errs[0][1] == "Category" and "row 2" in errs[0][2]


def test_allergen_order_does_not_matter_but_none_mix_is_rejected():
    res = mi.parse_menu(make_xlsx([
        [None, "Curry", "S", 100, None, None, "nuts, dairy"],
        [None, "Curry", "L", 200, None, None, "dairy, nuts"],
    ]))
    assert res.errors == []
    assert errors([[None, "X", None, 5, None, None, "none, nuts"]])[0][1] == "Allergens"


def test_column_names_are_flexible_and_header_may_be_lower_down():
    res = mi.parse_menu(make_xlsx(
        [["Item Name", "Rate (₹)"], ["Tea", 20]],
        header=["My restaurant menu"],
    ))
    assert res.errors == [] and res.dishes[0].variants[0].price == 2000


def test_wrong_files_get_friendly_errors():
    assert "does not look like" in errors_bytes(b"hello,world\n1,2")
    assert "Could not open" in errors_bytes(b"PK\x03\x04garbage")
    assert "'Dish' and 'Price'" in errors_bytes(make_xlsx([["a", "b"]], header=["x", "y"]))
    assert "no dishes" in errors_bytes(make_xlsx([]))
    assert "too large" in errors_bytes(b"PK" + b"0" * (mi.MAX_FILE_BYTES + 1))


def errors_bytes(data):
    return mi.parse_menu(data).errors[0].message


def test_too_many_rows_and_error_cap():
    big = make_xlsx([[None, f"D{i}", None, 1] for i in range(mi.MAX_DATA_ROWS + 1)])
    assert "Too many rows" in errors_bytes(big)
    many_bad = make_xlsx([[None, f"D{i}", None, "x"] for i in range(100)])
    res = mi.parse_menu(many_bad)
    assert len(res.errors) == mi.MAX_ERRORS + 1 and "first 40" in res.errors[-1].message


def test_ignores_blank_rows_and_zero_price_warns():
    res = mi.parse_menu(make_xlsx([[None] * 4, [None, "Water", None, 0], [None] * 4]))
    assert res.errors == [] and len(res.dishes) == 1 and len(res.warnings) == 1


def test_template_opens_and_is_empty_menu():
    res = mi.parse_menu(mi.build_template())
    assert [e.message for e in res.errors] == ["The menu sheet has no dishes in it."]


def existing_dish(name="Soup", price=100, **kw):
    base = {"id": "1", "name": name, "category": "Other", "description": None, "tags": [], "allergens": None,
            "is_bestseller": False, "is_available": True,
            "variants": {"": {"id": "v", "label": None, "price": price * 100, "is_available": True}}}
    base.update(kw)
    return {name.lower(): base}


def parse_ok(rows):
    res = mi.parse_menu(make_xlsx(rows))
    assert res.errors == []
    return res.dishes


def test_plan_new_same_changed_hidden():
    existing = {**existing_dish("Soup", 100), **existing_dish("Old Dish", 50)}
    plan = mi.plan_changes(parse_ok([[None, "Soup", None, 100], [None, "Pizza", None, 300]]), existing)
    status = {d["name"]: d["status"] for d in plan["dishes"]}
    assert status == {"Soup": "same", "Pizza": "new"}
    assert plan["hidden"] == ["Old Dish"]
    assert plan["summary"] == {"new": 1, "changed": 0, "same": 1, "hidden": 1, "total": 2}

    plan = mi.plan_changes(parse_ok([[None, "Soup", None, 120]]), existing_dish("Soup", 100))
    assert plan["dishes"][0]["status"] == "changed" and "100 → 120" in plan["dishes"][0]["changes"][0]


def test_plan_notices_removed_size_and_already_hidden_dish_is_not_listed():
    old = existing_dish("Soup", 100)
    old["soup"]["variants"] = {
        "small": {"id": "a", "label": "Small", "price": 10000, "is_available": True},
        "large": {"id": "b", "label": "Large", "price": 15000, "is_available": True},
    }
    plan = mi.plan_changes(parse_ok([[None, "Soup", "Small", 100]]), old)
    assert plan["dishes"][0]["changes"] == ["size Large removed (hidden)"]
    gone = existing_dish("Gone", 10, is_available=False)
    assert mi.plan_changes(parse_ok([[None, "Soup", None, 1]]), gone)["hidden"] == []
