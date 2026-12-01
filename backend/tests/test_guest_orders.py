"""Guests placing, viewing and cancelling orders."""

import uuid

import pytest

from app import db
from test_menu_import import make_xlsx
from test_menu_routes import apply, owner  # noqa: F401
from test_public_and_tables import SHEET, guest, set_tables

pytestmark = pytest.mark.usefixtures("local_db")


@pytest.fixture
def place(client, owner):  # noqa: F811
    apply(client, owner, SHEET)
    tables = set_tables(client, owner, 3)
    with db.get_conn() as conn:
        slug = conn.execute("select slug from restaurants where id=%s", (owner["id"],)).fetchone()["slug"]
    menu = guest(client, slug, 1, tables[1]["token"]).json()
    dishes = {d["name"]: d for c in menu["categories"] for d in c["dishes"]}
    return {**owner, "slug": slug, "tables": tables, "dishes": dishes}


def vid(place, dish, label=None):
    return next(v["id"] for v in place["dishes"][dish]["variants"] if v["label"] == label)


def order(client, place, items, table=1, token=None, **extra):
    body = {"table": table, "token": token or place["tables"].get(table, {"token": "x" * 32})["token"], "items": items, **extra}
    return client.post(f"/public/restaurants/{place['slug']}/orders", json=body)


def set_status(order_id, status):
    with db.get_conn() as conn:
        conn.execute("update orders set status=%s where id=%s", (status, order_id))


def test_place_order_uses_database_prices_and_numbers(client, place):
    r = order(client, place, [
        {"variant_id": vid(place, "Chicken Biryani", "Full"), "quantity": 2},
        {"variant_id": vid(place, "Soup"), "quantity": 1, "note": "  no   pepper "},
    ], note="Birthday table")
    assert r.status_code == 201
    o = r.json()
    assert o["order_number"] == 1 and o["status"] == "placed" and o["table"] == 1
    assert o["total"] == 2 * 32000 + 10000 and o["can_cancel"] is True
    assert o["note"] == "Birthday table"
    soup = next(i for i in o["items"] if i["name"] == "Soup")
    assert soup["note"] == "no pepper" and soup["price"] == 10000
    assert [t["status"] for t in o["timeline"]] == ["placed"]
    assert order(client, place, [{"variant_id": vid(place, "Soup"), "quantity": 1}], table=2).json()["order_number"] == 2


def test_the_browser_cannot_set_prices_or_extra_fields(client, place):
    v = vid(place, "Soup")
    assert order(client, place, [{"variant_id": v, "quantity": 1, "price": 1}]).status_code == 422
    assert order(client, place, [{"variant_id": v, "quantity": 1}], total=1).status_code == 422


def test_past_orders_keep_their_price_when_the_menu_changes(client, place):
    o = order(client, place, [{"variant_id": vid(place, "Soup"), "quantity": 1}]).json()
    apply(client, place, make_xlsx([["Starters", "Soup", None, 999]]))  # price change, everything else hidden
    again = client.get(f"/public/orders/{o['id']}").json()
    assert again["total"] == 10000 and again["items"][0]["price"] == 10000


def test_bad_token_closed_and_validation(client, place):
    v = [{"variant_id": vid(place, "Soup"), "quantity": 1}]
    for r in (order(client, place, v, token="x" * 32), order(client, place, v, table=9),
              order(client, place, v, table=2, token=place["tables"][1]["token"])):
        assert r.status_code == 404 and r.json()["detail"].startswith("This QR code is not valid")
    assert client.post("/public/restaurants/no-such-place/orders",
                       json={"table": 1, "token": "x" * 32, "items": v}).status_code == 404
    assert order(client, place, []).status_code == 422
    assert order(client, place, [{"variant_id": vid(place, "Soup"), "quantity": 0}]).status_code == 422
    assert order(client, place, [{"variant_id": vid(place, "Soup"), "quantity": 51}]).status_code == 422
    two = [{"variant_id": vid(place, "Soup"), "quantity": 30}] * 2  # adds up to 60
    assert order(client, place, two).status_code == 400
    with db.get_conn() as conn:
        conn.execute("update restaurants set is_open=false where id=%s", (place["id"],))
    r = order(client, place, v)
    assert r.status_code == 409 and "not taking orders" in r.json()["detail"]


def test_cannot_order_hidden_unknown_or_other_restaurants_dishes(client, place, make_user):
    soup = vid(place, "Soup")
    apply(client, place, make_xlsx([["Starters", "Paneer Tikka", None, 240]]))  # Soup is now hidden
    r = order(client, place, [{"variant_id": soup, "quantity": 1}])
    assert r.status_code == 409 and "Soup" in r.json()["detail"]
    assert order(client, place, [{"variant_id": str(uuid.uuid4()), "quantity": 1}]).status_code == 400
    uid, _, h = make_user("rival")
    rid = client.post("/restaurants", json={"name": "Rival", "slug": f"t-{uid.hex[:10]}"}, headers=h).json()["restaurant_id"]
    apply(client, {"id": rid, "headers": h}, make_xlsx([["X", "Rival Dish", None, 5]]))
    with db.get_conn() as conn:
        foreign = conn.execute("select v.id from dish_variants v join dishes d on d.id=v.dish_id where d.restaurant_id=%s", (rid,)).fetchone()["id"]
    r = order(client, place, [{"variant_id": str(foreign), "quantity": 1}])
    assert r.status_code == 400
    assert client.get(f"/restaurants/{place['id']}/menu", headers=place["headers"]).status_code == 200  # nothing was created
    with db.get_conn() as conn:
        assert conn.execute("select count(*) n from orders where restaurant_id=%s", (place["id"],)).fetchone()["n"] == 0


def test_a_table_cannot_flood_the_waiter(client, place):
    v = [{"variant_id": vid(place, "Soup"), "quantity": 1}]
    assert [order(client, place, v).status_code for _ in range(3)] == [201, 201, 201]
    assert order(client, place, v).status_code == 429
    assert order(client, place, v, table=2).status_code == 201  # other tables are unaffected


def test_viewing_an_order(client, place):
    o = order(client, place, [{"variant_id": vid(place, "Soup"), "quantity": 1}]).json()
    set_status(o["id"], "accepted")
    got = client.get(f"/public/orders/{o['id']}").json()
    assert got["status"] == "accepted" and got["can_cancel"] is False
    assert [t["status"] for t in got["timeline"]] == ["placed", "accepted"]
    assert client.get(f"/public/orders/{uuid.uuid4()}").status_code == 404
    assert client.get("/public/orders/not-a-uuid").status_code == 422


def test_cancel_while_placed_is_recorded_and_repeatable(client, place):
    o = order(client, place, [{"variant_id": vid(place, "Soup"), "quantity": 1}]).json()
    r = client.post(f"/public/orders/{o['id']}/cancel")
    assert r.status_code == 200 and r.json()["status"] == "cancelled" and r.json()["can_cancel"] is False
    assert client.post(f"/public/orders/{o['id']}/cancel").status_code == 200  # double tap is fine
    with db.get_conn() as conn:
        ev = conn.execute("select from_status, to_status, role from order_events where order_id=%s order by changed_at", (o["id"],)).fetchall()
    assert [(e["from_status"], e["to_status"], e["role"]) for e in ev] == [(None, "placed", "customer"), ("placed", "cancelled", "customer")]


@pytest.mark.parametrize("status", ["accepted", "preparing", "ready", "served"])
def test_cannot_cancel_once_staff_accepted(client, place, status):
    o = order(client, place, [{"variant_id": vid(place, "Soup"), "quantity": 1}]).json()
    path = ["accepted", "preparing", "ready", "served"]
    for s in path[: path.index(status) + 1]:
        set_status(o["id"], s)
    r = client.post(f"/public/orders/{o['id']}/cancel")
    assert r.status_code == 409 and "ask your waiter" in r.json()["detail"]
    assert client.get(f"/public/orders/{o['id']}").json()["status"] == status  # untouched


def test_declined_order_cannot_be_cancelled_and_unknown_is_404(client, place):
    o = order(client, place, [{"variant_id": vid(place, "Soup"), "quantity": 1}]).json()
    set_status(o["id"], "declined")
    assert client.post(f"/public/orders/{o['id']}/cancel").status_code == 409
    assert client.post(f"/public/orders/{uuid.uuid4()}/cancel").status_code == 404


def test_a_failure_halfway_creates_no_order(client, place, monkeypatch):
    from app.routes import guest_orders as g

    def boom(*a, **k):
        raise RuntimeError("crash after the order row exists")

    monkeypatch.setattr(g, "order_view", boom)
    with pytest.raises(RuntimeError):
        order(client, place, [{"variant_id": vid(place, "Soup"), "quantity": 1}])
    monkeypatch.undo()
    with db.get_conn() as conn:
        assert conn.execute("select count(*) n from orders where restaurant_id=%s", (place["id"],)).fetchone()["n"] == 0
        # the order number was rolled back too: the next real order is still number 1
    assert order(client, place, [{"variant_id": vid(place, "Soup"), "quantity": 1}]).json()["order_number"] == 1
