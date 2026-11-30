"""Menu import through the real API and the local Docker database."""

import io

import pytest
from openpyxl import Workbook

from app import db
from test_menu_import import HEAD, make_xlsx

pytestmark = pytest.mark.usefixtures("local_db")


def files(data):
    return {"file": ("menu.xlsx", io.BytesIO(data), "application/octet-stream")}


@pytest.fixture
def owner(client, make_user):
    uid, email, headers = make_user("owner")
    slug = f"t-{uid.hex[:10]}"
    r = client.post("/restaurants", json={"name": "Test Place", "slug": slug}, headers=headers)
    assert r.status_code == 201
    return {"id": r.json()["restaurant_id"], "headers": headers, "uid": uid}


def preview(client, o, data):
    return client.post(f"/restaurants/{o['id']}/menu/preview", files=files(data), headers=o["headers"])


def apply(client, o, data):
    return client.post(f"/restaurants/{o['id']}/menu/import", files=files(data), headers=o["headers"])


def menu(client, o):
    r = client.get(f"/restaurants/{o['id']}/menu", headers=o["headers"])
    assert r.status_code == 200
    return {d["name"]: d for d in r.json()["dishes"]}


V1 = make_xlsx([
    ["Biryani", "Chicken Biryani", "Half", 180, "Dum rice", "spicy", "dairy", "yes", None],
    ["Biryani", "Chicken Biryani", "Full", 320],
    ["Starters", "Paneer Tikka", None, 240.5, None, "vegetarian", "none"],
    ["Starters", "Soup", None, 100],
])


def test_template_is_public_and_a_real_xlsx(client):
    r = client.get("/menu-template.xlsx")
    assert r.status_code == 200 and r.content[:2] == b"PK"
    assert "spreadsheetml" in r.headers["content-type"]


def test_preview_changes_nothing_then_import_saves(client, owner):
    p = preview(client, owner, V1).json()
    assert p["ok"] and p["plan"]["summary"]["new"] == 3
    assert menu(client, owner) == {}  # preview wrote nothing

    r = apply(client, owner, V1)
    assert r.status_code == 200 and r.json()["summary"]["new"] == 3
    m = menu(client, owner)
    assert {v["label"]: v["price"] for v in m["Chicken Biryani"]["variants"]} == {"Half": 18000, "Full": 32000}
    assert m["Paneer Tikka"]["variants"][0]["price"] == 24050
    assert m["Paneer Tikka"]["allergens"] == []        # known: none
    assert m["Soup"]["allergens"] is None              # unknown: ask staff
    assert m["Chicken Biryani"]["allergens"] == ["dairy"] and m["Chicken Biryani"]["is_bestseller"]

    with db.get_conn() as conn:
        n = conn.execute("select count(*) n from menu_uploads where restaurant_id=%s and status='applied'",
                         (owner["id"],)).fetchone()["n"]
    assert n == 1


def test_second_upload_updates_hides_and_restores(client, owner):
    apply(client, owner, V1)
    first_ids = {n: d["id"] for n, d in menu(client, owner).items()}

    v2 = make_xlsx([
        ["Biryani", "Chicken Biryani", "Half", 200],        # price change; Full removed
        ["Starters", "Paneer Tikka", None, 240.5, None, "vegetarian", "none"],  # identical
        ["Drinks", "Lassi", None, 90],                       # new; Soup missing
    ])
    p = preview(client, owner, v2).json()["plan"]
    assert p["summary"] == {"new": 1, "changed": 1, "same": 1, "hidden": 1, "total": 3}
    assert p["hidden"] == ["Soup"]
    assert apply(client, owner, v2).status_code == 200

    m = menu(client, owner)
    assert {n: d["id"] for n, d in m.items() if n in first_ids} == first_ids  # same rows, not recreated
    assert m["Soup"]["is_available"] is False
    sizes = {v["label"]: (v["price"], v["is_available"]) for v in m["Chicken Biryani"]["variants"]}
    assert sizes == {"Half": (20000, True), "Full": (32000, False)}  # hidden, not deleted
    assert m["Lassi"]["variants"][0]["price"] == 9000

    assert apply(client, owner, V1).status_code == 200  # bring everything back
    m = menu(client, owner)
    assert m["Soup"]["is_available"] is True and m["Lassi"]["is_available"] is False
    assert all(v["is_available"] for v in m["Chicken Biryani"]["variants"])
    assert len(m["Chicken Biryani"]["variants"]) == 2   # no duplicate sizes


def test_bad_file_is_rejected_and_nothing_is_saved(client, owner):
    bad = make_xlsx([[None, "Good", None, 10], [None, "Bad", None, "free"]])
    p = preview(client, owner, bad).json()
    assert p["ok"] is False and p["plan"] is None
    assert p["errors"][0]["row"] == 3 and p["errors"][0]["column"] == "Price"
    r = apply(client, owner, bad)
    assert r.status_code == 400 and isinstance(r.json()["detail"], str)
    assert menu(client, owner) == {}


def test_empty_upload_and_wrong_field(client, owner):
    r = client.post(f"/restaurants/{owner['id']}/menu/preview", files=files(b""), headers=owner["headers"])
    assert r.status_code == 400
    r = client.post(f"/restaurants/{owner['id']}/menu/preview", headers=owner["headers"])
    assert r.status_code == 422


def test_only_the_owner_may_use_it(client, owner, make_user):
    _, _, stranger = make_user("stranger")
    wid, wemail, waiter = make_user("waiter")
    client.post(f"/restaurants/{owner['id']}/staff", json={"email": wemail, "role": "waiter"}, headers=owner["headers"])

    for who in (stranger, waiter):
        assert client.get(f"/restaurants/{owner['id']}/menu", headers=who).status_code == 403
        r = client.post(f"/restaurants/{owner['id']}/menu/import", files=files(V1), headers=who)
        assert r.status_code == 403
        r = client.post(f"/restaurants/{owner['id']}/menu/preview", files=files(V1), headers=who)
        assert r.status_code == 403
    r = client.post(f"/restaurants/{owner['id']}/menu/import", files=files(V1))
    assert r.status_code == 401
    assert menu(client, owner) == {}


def test_two_restaurants_never_touch_each_other(client, make_user):
    def new_owner(prefix):
        uid, _, h = make_user(prefix)
        rid = client.post("/restaurants", json={"name": "Place", "slug": f"t-{uid.hex[:10]}"}, headers=h).json()["restaurant_id"]
        return {"id": rid, "headers": h}

    a, b = new_owner("a"), new_owner("b")
    apply(client, a, V1)
    apply(client, b, make_xlsx([[None, "Soup", None, 55]]))   # same dish name as in A
    apply(client, b, make_xlsx([[None, "Tea", None, 10]]))    # hides B's Soup only
    assert menu(client, a)["Soup"]["is_available"] is True
    assert menu(client, a)["Soup"]["variants"][0]["price"] == 10000
    assert menu(client, b)["Soup"]["is_available"] is False


def test_an_owner_cannot_use_another_restaurants_id(client, owner, make_user):
    uid, _, other = make_user("other")
    client.post("/restaurants", json={"name": "Mine", "slug": f"t-{uid.hex[:10]}"}, headers=other)
    r = client.post(f"/restaurants/{owner['id']}/menu/import", files=files(V1), headers=other)
    assert r.status_code == 403


def test_a_failure_halfway_saves_nothing(client, owner, monkeypatch):
    from app.routes import menu as menu_routes

    def boom(*_a, **_k):
        raise RuntimeError("simulated crash after the dishes were written")

    monkeypatch.setattr(menu_routes, "Jsonb", boom)  # runs after every dish is already inserted
    with pytest.raises(RuntimeError):
        apply(client, owner, V1)
    monkeypatch.undo()
    assert menu(client, owner) == {}
