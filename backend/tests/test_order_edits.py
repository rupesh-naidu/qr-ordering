"""The waiter's editor for pending orders."""

import pytest

from app import db
from test_menu_import import make_xlsx
from test_menu_routes import apply, owner  # noqa: F401
from test_guest_orders import place, vid, order  # noqa: F401  (place is a fixture)
from test_staff_orders import team, new_order, move, status_of  # noqa: F401  (team is a fixture)

pytestmark = pytest.mark.usefixtures("local_db")


def put(client, place, team, who, order_id, items):  # noqa: F811
    headers = team[who]["headers"] if who else {}
    return client.put(f"/restaurants/{place['id']}/orders/{order_id}/items", json={"items": items}, headers=headers)


def line(place, dish, qty, label=None, **kw):  # noqa: F811
    return {"variant_id": vid(place, dish, label), "quantity": qty, **kw}


def items_of(order_id):
    with db.get_conn() as conn:
        rows = conn.execute("select dish_name, variant_label, quantity, price_at_order from order_items where order_id=%s", (order_id,)).fetchall()
    return {(r["dish_name"], r["variant_label"]): (r["quantity"], r["price_at_order"]) for r in rows}


def make_order(client, place, lines):  # noqa: F811
    r = order(client, place, lines)
    assert r.status_code == 201
    return r.json()["id"]


def test_change_remove_and_add_in_one_save(client, place, team):  # noqa: F811
    oid = make_order(client, place, [line(place, "Soup", 3), line(place, "Chicken Biryani", 1, "Full")])
    r = put(client, place, team, "waiter", oid, [
        line(place, "Soup", 2),                              # 3 -> 2
        line(place, "Chicken Biryani", 1, "Half"),           # Full removed, Half added
        line(place, "Paneer Tikka", 1),                      # added
    ])
    assert r.status_code == 200
    o = r.json()
    assert items_of(oid) == {("Soup", None): (2, 10000), ("Chicken Biryani", "Half"): (1, 18000), ("Paneer Tikka", None): (1, 24000)}
    assert o["total"] == 2 * 10000 + 18000 + 24000 and o["edited_by_waiter"] is True
    texts = sorted(e["text"] for e in o["edits"])
    assert texts == ["Added 1 × Chicken Biryani (Half)", "Added 1 × Paneer Tikka",
                     "Removed 1 × Chicken Biryani (Full)", "Soup: 3 → 2"]
    with db.get_conn() as conn:
        log = conn.execute("select action, edited_by from order_item_edits where order_id=%s", (oid,)).fetchall()
    assert sorted(e["action"] for e in log) == ["added", "added", "changed", "removed"]
    assert {e["edited_by"] for e in log} == {team["waiter"]["uid"]}


def test_the_guest_sees_what_changed(client, place, team):  # noqa: F811
    oid = make_order(client, place, [line(place, "Soup", 2)])
    assert client.get(f"/public/orders/{oid}").json()["edits"] == []
    put(client, place, team, "owner", oid, [line(place, "Soup", 1)])
    g = client.get(f"/public/orders/{oid}").json()
    assert g["edited_by_waiter"] is True and [e["text"] for e in g["edits"]] == ["Soup: 2 → 1"]
    assert g["can_cancel"] is True  # still pending, guest may still cancel


def test_existing_lines_keep_their_price_new_ones_use_todays(client, place, team):  # noqa: F811
    oid = make_order(client, place, [line(place, "Soup", 1)])
    apply(client, place, make_xlsx([["Starters", "Soup", None, 150], ["Starters", "Paneer Tikka", None, 240]]))
    put(client, place, team, "waiter", oid, [line(place, "Soup", 2), line(place, "Paneer Tikka", 1)])
    got = items_of(oid)
    assert got[("Soup", None)] == (2, 10000)           # still what the guest saw when ordering
    assert got[("Paneer Tikka", None)] == (1, 24000)


def test_saving_without_changes_changes_nothing(client, place, team):  # noqa: F811
    oid = make_order(client, place, [line(place, "Soup", 2)])
    r = put(client, place, team, "waiter", oid, [line(place, "Soup", 2)])
    assert r.status_code == 200 and r.json()["edited_by_waiter"] is False and r.json()["edits"] == []


def test_same_line_twice_is_added_up_and_notes_survive(client, place, team):  # noqa: F811
    oid = make_order(client, place, [line(place, "Soup", 1, note="no pepper")])
    put(client, place, team, "waiter", oid, [line(place, "Soup", 1, note="no pepper"), line(place, "Soup", 1, note="no  pepper ")])
    with db.get_conn() as conn:
        rows = conn.execute("select quantity, item_note from order_items where order_id=%s", (oid,)).fetchall()
    assert [(r["quantity"], r["item_note"]) for r in rows] == [(2, "no pepper")]


def test_an_order_cannot_be_emptied_and_bad_input_is_refused(client, place, team):  # noqa: F811
    oid = make_order(client, place, [line(place, "Soup", 1)])
    r = put(client, place, team, "waiter", oid, [])
    assert r.status_code == 400 and "decline" in r.json()["detail"]
    assert put(client, place, team, "waiter", oid, [line(place, "Soup", 0)]).status_code == 422
    assert put(client, place, team, "waiter", oid, [line(place, "Soup", 51)]).status_code == 422
    assert put(client, place, team, "waiter", oid, [{**line(place, "Soup", 1), "price": 1}]).status_code == 422
    assert put(client, place, team, "waiter", oid, [line(place, "Soup", 30)] * 2).status_code == 400
    assert put(client, place, team, "waiter", oid, [line(place, "Soup", 1)] * 31).status_code == 422
    assert items_of(oid) == {("Soup", None): (1, 10000)}


@pytest.mark.parametrize("status", ["accepted", "preparing", "ready", "served", "declined", "cancelled"])
def test_only_pending_orders_can_be_edited(client, place, team, status):  # noqa: F811
    oid = make_order(client, place, [line(place, "Soup", 1)])
    path = ["accepted", "preparing", "ready", "served"]
    with db.get_conn() as conn:
        if status in path:
            for s in path[: path.index(status) + 1]:
                conn.execute("update orders set status=%s where id=%s", (s, oid))
        else:
            conn.execute("update orders set status=%s where id=%s", (status, oid))
    r = put(client, place, team, "waiter", oid, [line(place, "Soup", 5)])
    assert r.status_code == 409 and "can no longer be changed" in r.json()["detail"]
    assert items_of(oid) == {("Soup", None): (1, 10000)}


def test_accept_then_edit_and_edit_then_accept(client, place, team):  # noqa: F811
    a = make_order(client, place, [line(place, "Soup", 1)])
    assert move(client, place, team, "waiter", a, "accepted").status_code == 200
    assert put(client, place, team, "waiter", a, [line(place, "Soup", 2)]).status_code == 409
    b = make_order(client, place, [line(place, "Soup", 1)])
    assert put(client, place, team, "waiter", b, [line(place, "Soup", 2)]).status_code == 200
    assert move(client, place, team, "waiter", b, "accepted").status_code == 200
    assert items_of(b) == {("Soup", None): (2, 10000)}


def test_who_may_edit(client, place, team):  # noqa: F811
    oid = make_order(client, place, [line(place, "Soup", 1)])
    for who in ("kitchen", "stranger"):
        assert put(client, place, team, who, oid, [line(place, "Soup", 2)]).status_code == 403
    assert put(client, place, team, None, oid, [line(place, "Soup", 2)]).status_code == 401
    assert put(client, place, team, "owner", oid, [line(place, "Soup", 2)]).status_code == 200
    assert items_of(oid) == {("Soup", None): (2, 10000)}


def test_cannot_add_hidden_or_foreign_items_or_touch_foreign_orders(client, place, team, make_user):  # noqa: F811
    oid = make_order(client, place, [line(place, "Soup", 1), line(place, "Paneer Tikka", 1)])
    soup, tikka = vid(place, "Soup"), vid(place, "Paneer Tikka")
    apply(client, place, make_xlsx([["Starters", "Paneer Tikka", None, 240]]))  # Soup now hidden
    r = client.put(f"/restaurants/{place['id']}/orders/{oid}/items",
                   json={"items": [{"variant_id": tikka, "quantity": 1}, {"variant_id": soup, "quantity": 1}]},
                   headers=team["waiter"]["headers"])
    assert r.status_code == 200  # Soup was already on the order, so keeping it is fine
    r = client.put(f"/restaurants/{place['id']}/orders/{oid}/items",
                   json={"items": [{"variant_id": tikka, "quantity": 1}, {"variant_id": soup, "quantity": 1}, {"variant_id": vid(place, "Chicken Biryani", "Half"), "quantity": 1}]},
                   headers=team["waiter"]["headers"])
    assert r.status_code == 409 and "Chicken Biryani" in r.json()["detail"]  # hidden by the re-upload
    uid, _, h = make_user("rival")
    rid = client.post("/restaurants", json={"name": "Rival", "slug": f"t-{uid.hex[:10]}"}, headers=h).json()["restaurant_id"]
    apply(client, {"id": rid, "headers": h}, make_xlsx([["X", "Foreign", None, 5]]))
    with db.get_conn() as conn:
        foreign_v = str(conn.execute("select v.id from dish_variants v join dishes d on d.id=v.dish_id where d.restaurant_id=%s", (rid,)).fetchone()["id"])
    r = client.put(f"/restaurants/{place['id']}/orders/{oid}/items",
                   json={"items": [{"variant_id": tikka, "quantity": 1}, {"variant_id": foreign_v, "quantity": 1}]},
                   headers=team["waiter"]["headers"])
    assert r.status_code == 400


def test_cannot_edit_another_restaurants_order(client, place, team, make_user):  # noqa: F811
    from test_public_and_tables import set_tables
    uid, _, h = make_user("rival")
    rid = client.post("/restaurants", json={"name": "Rival", "slug": f"t-{uid.hex[:10]}"}, headers=h).json()["restaurant_id"]
    rival = {"id": rid, "headers": h}
    apply(client, rival, make_xlsx([["X", "Dish", None, 5]]))
    tokens = set_tables(client, rival, 1)
    with db.get_conn() as conn:
        slug = conn.execute("select slug from restaurants where id=%s", (rid,)).fetchone()["slug"]
        v = str(conn.execute("select v.id from dish_variants v join dishes d on d.id=v.dish_id where d.restaurant_id=%s", (rid,)).fetchone()["id"])
    foreign = client.post(f"/public/restaurants/{slug}/orders", json={"table": 1, "token": tokens[1]["token"], "items": [{"variant_id": v, "quantity": 1}]}).json()["id"]
    r = client.put(f"/restaurants/{place['id']}/orders/{foreign}/items",
                   json={"items": [{"variant_id": vid(place, "Soup"), "quantity": 1}]}, headers=team["waiter"]["headers"])
    assert r.status_code == 404
    assert items_of(foreign) == {("Dish", None): (1, 500)}


def test_a_crash_halfway_leaves_the_order_untouched(client, place, team, monkeypatch):  # noqa: F811
    from app.routes import staff_orders as s
    oid = make_order(client, place, [line(place, "Soup", 1)])

    def boom(*a, **k):
        raise RuntimeError("crash after the items were rewritten")

    monkeypatch.setattr(s, "order_view", boom)
    with pytest.raises(RuntimeError):
        put(client, place, team, "waiter", oid, [line(place, "Soup", 4), line(place, "Paneer Tikka", 1)])
    monkeypatch.undo()
    assert items_of(oid) == {("Soup", None): (1, 10000)}
    with db.get_conn() as conn:
        assert conn.execute("select count(*) n from order_item_edits where order_id=%s", (oid,)).fetchone()["n"] == 0
        assert conn.execute("select edited_by_waiter from orders where id=%s", (oid,)).fetchone()["edited_by_waiter"] is False


def test_orderable_lists_only_what_is_on_sale(client, place, team):  # noqa: F811
    apply(client, place, make_xlsx([["Starters", "Paneer Tikka", None, 240], ["Mains", "Chicken Biryani", "Half", 180]]))
    for who in ("waiter", "kitchen", "owner"):
        r = client.get(f"/restaurants/{place['id']}/orderable", headers=team[who]["headers"])
        assert r.status_code == 200
        assert [(i["dish"], i["label"], i["price"]) for i in r.json()["items"]] == [("Paneer Tikka", None, 24000), ("Chicken Biryani", "Half", 18000)]
    assert client.get(f"/restaurants/{place['id']}/orderable", headers=team["stranger"]["headers"]).status_code == 403


def test_the_queue_gives_the_editor_what_it_needs(client, place, team):  # noqa: F811
    oid = make_order(client, place, [line(place, "Soup", 2, note="no pepper")])
    got = client.get(f"/restaurants/{place['id']}/orders", headers=team["waiter"]["headers"]).json()["orders"][0]
    assert got["id"] == oid
    assert got["items"][0]["variant_id"] == vid(place, "Soup") and got["items"][0]["note"] == "no pepper"
    # and what the queue returns can be sent straight back unchanged
    same = [{"variant_id": i["variant_id"], "quantity": i["quantity"], "note": i["note"]} for i in got["items"]]
    r = client.put(f"/restaurants/{place['id']}/orders/{oid}/items", json={"items": same}, headers=team["waiter"]["headers"])
    assert r.status_code == 200 and r.json()["edited_by_waiter"] is False
