"""The staff order queue and who may move an order where."""

import uuid

import pytest

from app import db
from test_guest_orders import order, place, vid  # noqa: F401  (place is a fixture)
from test_menu_routes import owner  # noqa: F401

pytestmark = pytest.mark.usefixtures("local_db")


@pytest.fixture
def team(client, place, make_user):  # noqa: F811
    """A waiter, a kitchen account and a stranger, all with real logins."""
    out = {"owner": {"uid": place["uid"], "headers": place["headers"]}}
    for role in ("waiter", "kitchen"):
        uid, email, headers = make_user(role)
        r = client.post(f"/restaurants/{place['id']}/staff", json={"email": email, "role": role}, headers=place["headers"])
        assert r.status_code == 201
        out[role] = {"uid": uid, "headers": headers}
    uid, _, headers = make_user("stranger")
    out["stranger"] = {"uid": uid, "headers": headers}
    return out


def new_order(client, place, table=1, dish="Soup", qty=1):  # noqa: F811
    r = order(client, place, [{"variant_id": vid(place, dish), "quantity": qty}], table=table)
    assert r.status_code == 201
    return r.json()["id"]


def move(client, place, team, who, order_id, status):  # noqa: F811
    return client.post(f"/restaurants/{place['id']}/orders/{order_id}/status",
                       json={"status": status}, headers=team[who]["headers"])


def status_of(order_id):
    with db.get_conn() as conn:
        return conn.execute("select status from orders where id=%s", (order_id,)).fetchone()["status"]


def test_queue_lists_orders_with_items_oldest_first(client, place, team):  # noqa: F811
    a = new_order(client, place, table=1, dish="Soup", qty=2)
    b = new_order(client, place, table=2, dish="Paneer Tikka")
    for who in ("waiter", "kitchen", "owner"):
        r = client.get(f"/restaurants/{place['id']}/orders", headers=team[who]["headers"])
        assert r.status_code == 200
        body = r.json()
        assert [o["id"] for o in body["orders"]] == [a, b]
        first = body["orders"][0]
        assert first["table"] == 1 and first["status"] == "placed" and first["total"] == 20000
        assert first["items"][0]["name"] == "Soup" and first["items"][0]["quantity"] == 2
        assert body["currency"] == "INR"


def test_queue_hides_other_restaurants_and_strangers(client, place, team, make_user):  # noqa: F811
    new_order(client, place)
    assert client.get(f"/restaurants/{place['id']}/orders", headers=team["stranger"]["headers"]).status_code == 403
    assert client.get(f"/restaurants/{place['id']}/orders").status_code == 401
    uid, _, h = make_user("rival")
    rid = client.post("/restaurants", json={"name": "Rival", "slug": f"t-{uid.hex[:10]}"}, headers=h).json()["restaurant_id"]
    assert client.get(f"/restaurants/{rid}/orders", headers=h).json()["orders"] == []  # not ours
    assert client.get(f"/restaurants/{rid}/orders", headers=team["waiter"]["headers"]).status_code == 403


def test_old_finished_orders_drop_off_the_queue(client, place, team):  # noqa: F811
    old, fresh = new_order(client, place), new_order(client, place, table=2)
    with db.get_conn() as conn:
        conn.execute("update orders set status='cancelled', created_at = now() - interval '20 hours' where id=%s", (old,))
    ids = [o["id"] for o in client.get(f"/restaurants/{place['id']}/orders", headers=team["waiter"]["headers"]).json()["orders"]]
    assert ids == [fresh]


def test_full_happy_path_by_the_right_people(client, place, team):  # noqa: F811
    oid = new_order(client, place)
    steps = [("waiter", "accepted"), ("kitchen", "preparing"), ("kitchen", "ready"), ("waiter", "served")]
    for who, to in steps:
        r = move(client, place, team, who, oid, to)
        assert r.status_code == 200 and r.json()["status"] == to
    with db.get_conn() as conn:
        ev = conn.execute("select to_status, role, changed_by from order_events where order_id=%s order by changed_at, id", (oid,)).fetchall()
    assert [(e["to_status"], e["role"]) for e in ev] == [
        ("placed", "customer"), ("accepted", "waiter"), ("preparing", "kitchen"), ("ready", "kitchen"), ("served", "waiter")]
    assert ev[1]["changed_by"] == team["waiter"]["uid"] and ev[2]["changed_by"] == team["kitchen"]["uid"]


def test_owner_can_run_the_whole_flow_alone(client, place, team):  # noqa: F811
    oid = new_order(client, place)
    for to in ("accepted", "preparing", "ready", "served"):
        assert move(client, place, team, "owner", oid, to).status_code == 200
    with db.get_conn() as conn:
        roles = {e["role"] for e in conn.execute("select role from order_events where order_id=%s and to_status<>'placed'", (oid,)).fetchall()}
    assert roles == {"owner"}


def test_waiter_can_decline(client, place, team):  # noqa: F811
    oid = new_order(client, place)
    assert move(client, place, team, "waiter", oid, "declined").json()["status"] == "declined"
    assert move(client, place, team, "waiter", oid, "accepted").status_code == 409  # a declined order stays declined


@pytest.mark.parametrize("who,to,needs", [
    ("waiter", "preparing", "accepted"), ("waiter", "ready", "preparing"),
    ("kitchen", "accepted", "placed"), ("kitchen", "declined", "placed"), ("kitchen", "served", "ready"),
])
def test_roles_cannot_do_each_others_jobs(client, place, team, who, to, needs):  # noqa: F811
    oid = new_order(client, place)
    path = ["placed", "accepted", "preparing", "ready"]
    with db.get_conn() as conn:
        conn.execute("select set_config('app.role','owner',true)")
        for s in path[1: path.index(needs) + 1]:
            conn.execute("update orders set status=%s where id=%s", (s, oid))
    assert move(client, place, team, who, oid, to).status_code == 403
    assert status_of(oid) == needs


def test_cannot_skip_steps_or_go_backwards(client, place, team):  # noqa: F811
    oid = new_order(client, place)
    assert move(client, place, team, "owner", oid, "ready").status_code == 409
    assert move(client, place, team, "owner", oid, "served").status_code == 409
    assert status_of(oid) == "placed"
    move(client, place, team, "waiter", oid, "accepted")
    assert move(client, place, team, "waiter", oid, "declined").status_code == 409  # too late to decline


def test_two_people_pressing_at_once_one_wins_the_other_is_told(client, place, team):  # noqa: F811
    oid = new_order(client, place)
    assert move(client, place, team, "waiter", oid, "declined").status_code == 200
    r = move(client, place, team, "owner", oid, "accepted")
    assert r.status_code == 409 and "declined" in r.json()["detail"]
    assert move(client, place, team, "waiter", oid, "declined").status_code == 200  # same click twice is harmless


def test_guest_cancel_and_staff_accept_cannot_both_win(client, place, team):  # noqa: F811
    oid = new_order(client, place)
    assert client.post(f"/public/orders/{oid}/cancel").status_code == 200
    assert move(client, place, team, "waiter", oid, "accepted").status_code == 409
    assert status_of(oid) == "cancelled"


def test_bad_requests(client, place, team, make_user):  # noqa: F811
    oid = new_order(client, place)
    base = f"/restaurants/{place['id']}/orders"
    h = team["waiter"]["headers"]
    assert client.post(f"{base}/{oid}/status", json={"status": "cancelled"}, headers=h).status_code == 422
    assert client.post(f"{base}/{oid}/status", json={"status": "placed"}, headers=h).status_code == 422
    assert client.post(f"{base}/{oid}/status", json={"status": "accepted", "x": 1}, headers=h).status_code == 422
    assert client.post(f"{base}/{uuid.uuid4()}/status", json={"status": "accepted"}, headers=h).status_code == 404
    assert client.post(f"{base}/{oid}/status", json={"status": "accepted"}, headers=team["stranger"]["headers"]).status_code == 403
    assert client.post(f"{base}/{oid}/status", json={"status": "accepted"}).status_code == 401
    assert status_of(oid) == "placed"


def test_you_cannot_touch_another_restaurants_order(client, place, team, make_user):  # noqa: F811
    from test_menu_import import make_xlsx
    from test_menu_routes import apply
    from test_public_and_tables import set_tables
    uid, _, h = make_user("rival")
    rid = client.post("/restaurants", json={"name": "Rival", "slug": f"t-{uid.hex[:10]}"}, headers=h).json()["restaurant_id"]
    rival = {"id": rid, "headers": h}
    apply(client, rival, make_xlsx([["X", "Dish", None, 5]]))
    tokens = set_tables(client, rival, 1)
    with db.get_conn() as conn:
        slug = conn.execute("select slug from restaurants where id=%s", (rid,)).fetchone()["slug"]
        v = conn.execute("select v.id from dish_variants v join dishes d on d.id=v.dish_id where d.restaurant_id=%s", (rid,)).fetchone()["id"]
    foreign = client.post(f"/public/restaurants/{slug}/orders",
                          json={"table": 1, "token": tokens[1]["token"], "items": [{"variant_id": str(v), "quantity": 1}]}).json()["id"]
    # our waiter, using OUR restaurant id in the address, aims at THEIR order
    r = move(client, place, team, "waiter", foreign, "accepted")
    assert r.status_code == 404 and status_of(foreign) == "placed"


def test_queue_tells_the_kitchen_when_each_order_was_accepted(client, place, team):  # noqa: F811
    a, b = new_order(client, place, table=1), new_order(client, place, table=2)
    move(client, place, team, "waiter", b, "accepted")   # b is accepted first
    move(client, place, team, "waiter", a, "accepted")
    rows = {o["id"]: o for o in client.get(f"/restaurants/{place['id']}/orders", headers=team["kitchen"]["headers"]).json()["orders"]}
    assert rows[b]["accepted_at"] < rows[a]["accepted_at"]
    c = new_order(client, place, table=3)
    assert {o["id"]: o for o in client.get(f"/restaurants/{place['id']}/orders", headers=team["kitchen"]["headers"]).json()["orders"]}[c]["accepted_at"] is None
