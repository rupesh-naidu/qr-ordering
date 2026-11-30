"""Guest menu (no login) and the owner's table tools."""

import pytest

from app import db
from test_menu_import import make_xlsx
from test_menu_routes import apply, files, menu, owner  # noqa: F401  (owner is a fixture)

pytestmark = pytest.mark.usefixtures("local_db")

SHEET = make_xlsx([
    ["Starters", "Paneer Tikka", None, 240, "Grilled", "vegetarian", "none"],
    ["Mains", "Chicken Biryani", "Half", 180, None, "non-veg", "dairy", "yes"],
    ["Mains", "Chicken Biryani", "Full", 320],
    ["Starters", "Soup", None, 100],
    ["Drinks", "Lassi", None, 90],
])


def set_tables(client, o, count=3):
    r = client.put(f"/restaurants/{o['id']}/tables", json={"count": count}, headers=o["headers"])
    assert r.status_code == 200
    return {t["table_number"]: t for t in r.json()}


def guest(client, slug, table, token):
    return client.get(f"/public/restaurants/{slug}/menu", params={"table": table, "t": token})


@pytest.fixture
def place(client, owner):  # noqa: F811
    apply(client, owner, SHEET)
    tables = set_tables(client, owner)
    with db.get_conn() as conn:
        slug = conn.execute("select slug from restaurants where id=%s", (owner["id"],)).fetchone()["slug"]
    return {**owner, "slug": slug, "tables": tables}


def test_guest_sees_menu_in_sheet_order_without_login(client, place):
    t = place["tables"][2]
    r = guest(client, place["slug"], 2, t["token"])
    assert r.status_code == 200
    body = r.json()
    assert body["table"] == 2 and body["restaurant"]["is_open"] is True
    assert [c["name"] for c in body["categories"]] == ["Starters", "Mains", "Drinks"]  # not A-Z
    assert [d["name"] for d in body["categories"][0]["dishes"]] == ["Paneer Tikka", "Soup"]
    biryani = body["categories"][1]["dishes"][0]
    assert [(v["label"], v["price"]) for v in biryani["variants"]] == [("Half", 18000), ("Full", 32000)]
    assert all(len(v["id"]) == 36 for v in biryani["variants"])
    assert body["categories"][0]["dishes"][1]["allergens"] is None   # unknown stays unknown
    assert body["categories"][0]["dishes"][0]["allergens"] == []


def test_response_never_leaks_secrets(client, place):
    t = place["tables"][1]
    text = guest(client, place["slug"], 1, t["token"]).text
    for other in place["tables"].values():
        assert other["token"] not in text
    assert str(place["id"]) not in text


def test_every_kind_of_wrong_answer_looks_identical(client, place):
    good = place["tables"][1]["token"]
    bad = [
        guest(client, place["slug"], 1, "x" * 32),                 # wrong token
        guest(client, place["slug"], 1, good[:-1] + ("0" if good[-1] != "0" else "1")),  # one character off
        guest(client, place["slug"], 9, good),                      # table does not exist
        guest(client, "no-such-place", 1, good),                    # restaurant does not exist
        guest(client, place["slug"], 2, good),                      # token of another table
    ]
    assert {r.status_code for r in bad} == {404}
    assert len({r.text for r in bad}) == 1


def test_bad_input_is_rejected_cleanly(client, place):
    assert client.get(f"/public/restaurants/{place['slug']}/menu").status_code == 422
    assert client.get(f"/public/restaurants/{place['slug']}/menu", params={"table": 0, "t": "abcdefgh"}).status_code == 422
    assert client.get(f"/public/restaurants/{place['slug']}/menu", params={"table": 1, "t": "a"}).status_code == 422
    assert client.get("/public/restaurants/BAD SLUG/menu", params={"table": 1, "t": "abcdefgh"}).status_code == 422


def test_hidden_dishes_and_sizes_are_not_shown(client, place):
    # new sheet: Soup gone, Biryani loses its Full size, Lassi hidden by the owner
    apply(client, place, make_xlsx([
        ["Starters", "Paneer Tikka", None, 240, "Grilled", "vegetarian", "none"],
        ["Mains", "Chicken Biryani", "Half", 180],
        ["Drinks", "Lassi", None, 90, None, None, None, None, "no"],
    ]))
    body = guest(client, place["slug"], 1, place["tables"][1]["token"]).json()
    names = {d["name"]: d for c in body["categories"] for d in c["dishes"]}
    assert set(names) == {"Paneer Tikka", "Chicken Biryani"}
    assert [v["label"] for v in names["Chicken Biryani"]["variants"]] == ["Half"]
    assert "Drinks" not in [c["name"] for c in body["categories"]]


def test_reordering_the_sheet_changes_guest_order(client, place):
    apply(client, place, make_xlsx([
        ["Drinks", "Lassi", None, 90],
        ["Mains", "Chicken Biryani", "Half", 180], ["Mains", "Chicken Biryani", "Full", 320],
        ["Starters", "Paneer Tikka", None, 240, "Grilled", "vegetarian", "none"],
        ["Starters", "Soup", None, 100],
    ]))
    body = guest(client, place["slug"], 1, place["tables"][1]["token"]).json()
    assert [c["name"] for c in body["categories"]] == ["Drinks", "Mains", "Starters"]


def test_closed_restaurant_is_flagged(client, place):
    with db.get_conn() as conn:
        conn.execute("update restaurants set is_open=false where id=%s", (place["id"],))
    r = guest(client, place["slug"], 1, place["tables"][1]["token"])
    assert r.status_code == 200 and r.json()["restaurant"]["is_open"] is False


def test_other_restaurants_dishes_never_appear(client, place, make_user):
    uid, _, h = make_user("rival")
    rid = client.post("/restaurants", json={"name": "Rival", "slug": f"t-{uid.hex[:10]}"}, headers=h).json()["restaurant_id"]
    rival = {"id": rid, "headers": h}
    apply(client, rival, make_xlsx([["X", "Secret Dish", None, 1]]))
    body = guest(client, place["slug"], 1, place["tables"][1]["token"]).json()
    assert "Secret Dish" not in str(body)


# ---------- owner table tools -------------------------------------------
def test_table_setup_is_repeatable_and_keeps_tokens(client, owner):  # noqa: F811
    first = set_tables(client, owner, 3)
    assert sorted(first) == [1, 2, 3]
    again = set_tables(client, owner, 5)
    assert sorted(again) == [1, 2, 3, 4, 5]
    assert all(again[n]["token"] == first[n]["token"] for n in first)  # nothing re-issued
    assert len({t["token"] for t in again.values()}) == 5
    assert again[1]["path"].endswith(f"?table=1&t={again[1]['token']}") and again[1]["path"].startswith("/r/t-")
    assert len(set_tables(client, owner, 2)) == 5  # lowering the number never deletes


def test_table_count_limits(client, owner):  # noqa: F811
    for bad in (0, -1, 101):
        r = client.put(f"/restaurants/{owner['id']}/tables", json={"count": bad}, headers=owner["headers"])
        assert r.status_code == 422


def test_regenerate_kills_the_old_qr_code(client, place):
    old = place["tables"][1]["token"]
    assert guest(client, place["slug"], 1, old).status_code == 200
    r = client.post(f"/restaurants/{place['id']}/tables/1/regenerate", headers=place["headers"])
    assert r.status_code == 200
    new = {t["table_number"]: t["token"] for t in r.json()}
    assert new[1] != old and new[2] == place["tables"][2]["token"]  # only table 1 changed
    assert guest(client, place["slug"], 1, old).status_code == 404
    assert guest(client, place["slug"], 1, new[1]).status_code == 200
    r = client.post(f"/restaurants/{place['id']}/tables/99/regenerate", headers=place["headers"])
    assert r.status_code == 404


def test_only_the_owner_manages_tables(client, place, make_user):
    _, _, stranger = make_user("stranger")
    wid, wemail, waiter = make_user("waiter")
    client.post(f"/restaurants/{place['id']}/staff", json={"email": wemail, "role": "waiter"}, headers=place["headers"])
    base = f"/restaurants/{place['id']}/tables"
    for who in (stranger, waiter):
        assert client.get(base, headers=who).status_code == 403
        assert client.put(base, json={"count": 2}, headers=who).status_code == 403
        assert client.post(f"{base}/1/regenerate", headers=who).status_code == 403
    assert client.get(base).status_code == 401
