"""Attacker's-eye tests. Each one tries something a malicious guest, staff member or
rival restaurant might try, and checks that it fails and nothing changes."""

import json
import uuid

import pytest
from fastapi.testclient import TestClient

from app import auth, db
from app.main import app
from test_menu_routes import apply
from test_public_and_tables import SHEET, guest, set_tables

pytestmark = pytest.mark.usefixtures("local_db")

# ---------------------------------------------------------------------------
# 1. Every route is locked unless it is on this short, deliberate list.
#    A route added later without a login check makes the sweep below fail.
# ---------------------------------------------------------------------------
OPEN_ROUTES = {
    ("GET", "/health"),
    ("GET", "/health/db"),
    ("GET", "/menu-template.xlsx"),
    ("GET", "/public/restaurants/{slug}/menu"),
    ("POST", "/public/restaurants/{slug}/orders"),
    ("GET", "/public/orders/{order_id}"),
    ("POST", "/public/orders/{order_id}/cancel"),
}


def all_routes():
    """Every (method, path) the API serves, read from its own OpenAPI description."""
    for path, ops in app.openapi()["paths"].items():
        for method in ops:
            yield method.upper(), path


def fill(path: str) -> str:
    return (path.replace("{restaurant_id}", str(uuid.uuid4())).replace("{order_id}", str(uuid.uuid4()))
            .replace("{user_id}", str(uuid.uuid4())).replace("{table_number}", "1").replace("{slug}", "some-place"))


def test_the_list_of_open_routes_is_exactly_what_we_meant():
    assert {(m, p) for m, p in all_routes() if not p.startswith("/restaurants") and p != "/me"} == OPEN_ROUTES


@pytest.mark.parametrize("method, path", sorted((m, p) for m, p in all_routes() if (m, p) not in OPEN_ROUTES))
@pytest.mark.parametrize("headers", [{}, {"Authorization": "Bearer garbage"}, {"Authorization": "Basic abc"}])
def test_every_other_route_needs_a_real_login(client, method, path, headers):
    r = client.request(method, fill(path), headers=headers, json={} if method in ("POST", "PUT") else None)
    assert r.status_code == 401


# ---------------------------------------------------------------------------
# Two restaurants, each with a full team and an order
# ---------------------------------------------------------------------------
def make_place(client, make_user, prefix):
    uid, email, headers = make_user(prefix)
    slug = f"t-{uid.hex[:10]}"
    rid = client.post("/restaurants", json={"name": f"{prefix} place", "slug": slug}, headers=headers).json()["restaurant_id"]
    p = {"id": rid, "slug": slug, "uid": uid, "headers": headers}
    apply(client, p, __import__("test_public_and_tables").SHEET)
    p["tables"] = set_tables(client, p, 2)
    menu = guest(client, slug, 1, p["tables"][1]["token"]).json()
    p["variant"] = menu["categories"][0]["dishes"][0]["variants"][0]["id"]
    p["team"] = {"owner": headers}
    for role in ("waiter", "kitchen"):
        w_uid, w_email, w_headers = make_user(f"{prefix}-{role}")
        assert client.post(f"/restaurants/{rid}/staff", json={"email": w_email, "role": role}, headers=headers).status_code == 201
        p["team"][role] = w_headers
        p[role + "_uid"] = w_uid
    r = client.post(f"/public/restaurants/{slug}/orders", json={
        "table": 1, "token": p["tables"][1]["token"], "items": [{"variant_id": p["variant"], "quantity": 1}]})
    assert r.status_code == 201
    p["order"] = r.json()["id"]
    return p


@pytest.fixture
def world(client, make_user):
    a, b = make_place(client, make_user, "alpha"), make_place(client, make_user, "bravo")
    _, _, nobody = make_user("nobody")
    return {"a": a, "b": b, "nobody": nobody}


def order_row(oid):
    with db.get_conn() as conn:
        return conn.execute("select status, edited_by_waiter from orders where id=%s", (oid,)).fetchone()


# ---------------------------------------------------------------------------
# 2. Who may call what. One table drives every restaurant route.
# ---------------------------------------------------------------------------
ALL, STAFF, FLOOR = {"owner", "waiter", "kitchen"}, {"owner", "waiter", "kitchen"}, {"owner", "waiter"}
ROUTES = [  # (method, path, who may call it)
    ("GET", "/restaurants/{r}/staff", {"owner"}),
    ("POST", "/restaurants/{r}/staff", {"owner"}),
    ("DELETE", "/restaurants/{r}/staff/{u}", {"owner"}),
    ("GET", "/restaurants/{r}/tables", {"owner"}),
    ("PUT", "/restaurants/{r}/tables", {"owner"}),
    ("POST", "/restaurants/{r}/tables/1/regenerate", {"owner"}),
    ("GET", "/restaurants/{r}/menu", {"owner"}),
    ("POST", "/restaurants/{r}/menu/preview", {"owner"}),
    ("POST", "/restaurants/{r}/menu/import", {"owner"}),
    ("GET", "/restaurants/{r}/orders", STAFF),
    ("GET", "/restaurants/{r}/orderable", STAFF),
    ("POST", "/restaurants/{r}/orders/{o}/status", STAFF),
    ("PUT", "/restaurants/{r}/orders/{o}/items", FLOOR),
]


def test_the_table_above_covers_every_restaurant_route():
    ours = {(m, p.replace("{r}", "{restaurant_id}").replace("{u}", "{user_id}").replace("{o}", "{order_id}")
             .replace("/tables/1/", "/tables/{table_number}/")) for m, p, _ in ROUTES}
    assert ours == {(m, p) for m, p in all_routes() if p.startswith("/restaurants/{restaurant_id}/")}


@pytest.mark.parametrize("method, path, allowed", ROUTES)
def test_each_role_gets_exactly_the_access_it_should(client, world, method, path, allowed):
    a, b = world["a"], world["b"]
    url = path.replace("{r}", a["id"]).replace("{u}", str(uuid.uuid4())).replace("{o}", a["order"])
    callers = {"owner": a["team"]["owner"], "waiter": a["team"]["waiter"], "kitchen": a["team"]["kitchen"],
               "rival owner": b["team"]["owner"], "rival waiter": b["team"]["waiter"], "no role": world["nobody"]}
    for who, headers in callers.items():
        before = order_row(a["order"])
        r = client.request(method, url, headers=headers, json={})
        if who in allowed:
            assert r.status_code not in (401, 403), f"{who} should be let in to {method} {path}"
        else:
            assert r.status_code == 403, f"{who} should be refused {method} {path}, got {r.status_code}"
        if who not in allowed:
            assert order_row(a["order"]) == before


# ---------------------------------------------------------------------------
# 3. Rival restaurants: staff of one cannot reach the other through their own door
# ---------------------------------------------------------------------------
def test_an_order_id_from_another_restaurant_is_never_found(client, world):
    a, b = world["a"], world["b"]
    foreign = b["order"]
    for who in ("owner", "waiter", "kitchen"):
        h = a["team"][who]
        move = "preparing" if who == "kitchen" else "accepted"   # a move that role is allowed to make
        r = client.post(f"/restaurants/{a['id']}/orders/{foreign}/status", json={"status": move}, headers=h)
        assert r.status_code == 404, who
    r = client.put(f"/restaurants/{a['id']}/orders/{foreign}/items", json={"items": []}, headers=a["team"]["waiter"])
    assert r.status_code in (400, 404)
    r = client.put(f"/restaurants/{a['id']}/orders/{foreign}/items",
                   json={"items": [{"variant_id": a["variant"], "quantity": 9}]}, headers=a["team"]["waiter"])
    assert r.status_code == 404
    assert order_row(foreign) == {"status": "placed", "edited_by_waiter": False}


def test_queues_only_show_your_own_orders(client, world):
    a, b = world["a"], world["b"]
    for who in ("owner", "waiter", "kitchen"):
        ids = {o["id"] for o in client.get(f"/restaurants/{a['id']}/orders", headers=a["team"][who]).json()["orders"]}
        assert ids == {a["order"]}


def test_a_waiter_cannot_swap_in_another_restaurants_dish(client, world):
    a, b = world["a"], world["b"]
    r = client.put(f"/restaurants/{a['id']}/orders/{a['order']}/items",
                   json={"items": [{"variant_id": b["variant"], "quantity": 2}]}, headers=a["team"]["waiter"])
    assert r.status_code in (400, 404, 409)
    with db.get_conn() as conn:
        n = conn.execute("select count(*) n from order_items where order_id=%s", (a["order"],)).fetchone()["n"]
    assert n == 1


def test_one_restaurants_owner_cannot_manage_anothers_team_or_tables(client, world):
    a, b = world["a"], world["b"]
    rival = b["team"]["owner"]
    assert client.delete(f"/restaurants/{a['id']}/staff/{a['waiter_uid']}", headers=rival).status_code == 403
    assert client.post(f"/restaurants/{a['id']}/tables/1/regenerate", headers=rival).status_code == 403
    assert client.get(f"/restaurants/{a['id']}/tables", headers=rival).status_code == 403
    still = client.get(f"/restaurants/{a['id']}/staff", headers=a["team"]["owner"]).json()
    assert {s["role"] for s in still} == {"waiter", "kitchen"}


def test_staff_of_one_place_are_not_staff_of_another(client, world):
    me = client.get("/me", headers=world["a"]["team"]["waiter"]).json()
    assert [m["restaurant_id"] for m in me["memberships"]] == [world["a"]["id"]]


def test_the_owner_role_cannot_be_handed_out_or_removed(client, world):
    a = world["a"]
    owner = a["team"]["owner"]
    with db.get_conn() as conn:
        email = conn.execute("select email from auth.users where id=%s", (a["waiter_uid"],)).fetchone()["email"]
    assert client.post(f"/restaurants/{a['id']}/staff", json={"email": email, "role": "owner"}, headers=owner).status_code == 422
    assert client.delete(f"/restaurants/{a['id']}/staff/{a['uid']}", headers=owner).status_code == 404
    assert client.get("/me", headers=owner).json()["memberships"][0]["role"] == "owner"


def test_a_removed_waiter_loses_access_at_once(client, world):
    a = world["a"]
    assert client.get(f"/restaurants/{a['id']}/orders", headers=a["team"]["waiter"]).status_code == 200
    assert client.delete(f"/restaurants/{a['id']}/staff/{a['waiter_uid']}", headers=a["team"]["owner"]).status_code == 204
    assert client.get(f"/restaurants/{a['id']}/orders", headers=a["team"]["waiter"]).status_code == 403
    assert client.post(f"/restaurants/{a['id']}/orders/{a['order']}/status", json={"status": "accepted"},
                       headers=a["team"]["waiter"]).status_code == 403


def test_a_token_for_a_non_uuid_user_is_rejected(client, make_token):
    assert client.get("/me", headers={"Authorization": f"Bearer {make_token('not-a-uuid')}"}).status_code == 401


# ---------------------------------------------------------------------------
# 4. Guests are strangers with a QR code: hostile input must never cause a crash
# ---------------------------------------------------------------------------
NASTY = [
    "' OR 1=1 --", "'; drop table orders; --", "\" OR \"\"=\"", "%00", "..%2f..%2fetc%2fpasswd",
    "<script>alert(1)</script>", "{{7*7}}", "${jndi:ldap://x}", "😀" * 30, "‮", "a" * 5000,
]


@pytest.mark.parametrize("nasty", NASTY)
def test_hostile_text_in_the_address_or_token_never_crashes(client, world, nasty):
    a = world["a"]
    for r in (client.get(f"/public/restaurants/{a['slug']}/menu", params={"table": 1, "t": nasty}),
              client.get(f"/public/restaurants/{a['slug']}/menu", params={"table": nasty, "t": "x" * 16}),
              client.get(f"/public/restaurants/{nasty}/menu", params={"table": 1, "t": "x" * 16}),
              client.get(f"/public/orders/{nasty}"), client.post(f"/public/orders/{nasty}/cancel")):
        assert r.status_code in (404, 405, 422), (nasty[:20], r.status_code)


@pytest.mark.parametrize("nasty", NASTY[:-1])
def test_hostile_text_in_notes_is_stored_as_plain_text(client, world, nasty):
    a = world["a"]
    body = {"table": 1, "token": a["tables"][1]["token"], "note": nasty[:200],
            "items": [{"variant_id": a["variant"], "quantity": 1, "note": nasty[:100]}]}
    r = client.post(f"/public/restaurants/{a['slug']}/orders", json=body)
    assert r.status_code == 201
    got = client.get(f"/public/orders/{r.json()['id']}").json()
    assert got["note"] == " ".join(nasty[:200].split()) or got["note"] is None
    with db.get_conn() as conn:  # the tables are all still there
        assert conn.execute("select count(*) n from orders").fetchone()["n"] >= 2


@pytest.mark.parametrize("where", ["note", "item_note"])
def test_a_null_byte_in_a_note_is_refused_not_a_crash(client, world, where):
    a = world["a"]
    item = {"variant_id": a["variant"], "quantity": 1}
    body = {"table": 1, "token": a["tables"][1]["token"], "items": [item]}
    if where == "note":
        body["note"] = "hello\u0000world"
    else:
        item["note"] = "hello\u0000world"
    r = TestClient(app, raise_server_exceptions=False).post(f"/public/restaurants/{a['slug']}/orders", json=body)
    assert r.status_code in (201, 422), r.status_code  # never 500
    if r.status_code == 201:
        assert "\u0000" not in json.dumps(r.json())


def test_a_null_byte_in_a_restaurant_name_is_refused_not_a_crash(make_user):
    _, _, h = make_user("nul")
    r = TestClient(app, raise_server_exceptions=False).post(
        "/restaurants", json={"name": "Bad\u0000Name", "slug": "bad-name-x1"}, headers=h)
    assert r.status_code in (201, 422)


def test_guests_never_see_internal_fields(client, world):
    a, b = world["a"], world["b"]
    pages = [guest(client, a["slug"], 1, a["tables"][1]["token"]).text,
             client.get(f"/public/orders/{a['order']}").text]
    secrets = [a["id"], b["id"], str(a["uid"]), *[t["token"] for t in a["tables"].values()], *[t["token"] for t in b["tables"].values()]]
    for text in pages:
        for forbidden in ("owner_id", "qr_secret", "restaurant_id", "email", "user_id", "@test.local"):
            assert forbidden not in text, forbidden
    assert a["tables"][2]["token"] not in pages[0]      # not even the neighbouring table's secret
    assert all(s not in pages[1] for s in secrets)


def test_a_guest_cannot_order_from_a_table_of_another_restaurant(client, world):
    a, b = world["a"], world["b"]
    r = client.post(f"/public/restaurants/{a['slug']}/orders", json={
        "table": 1, "token": b["tables"][1]["token"], "items": [{"variant_id": a["variant"], "quantity": 1}]})
    assert r.status_code == 404


def test_a_guest_cannot_cancel_an_order_that_staff_already_accepted(client, world):
    a = world["a"]
    assert client.post(f"/restaurants/{a['id']}/orders/{a['order']}/status", json={"status": "accepted"},
                       headers=a["team"]["waiter"]).status_code == 200
    assert client.post(f"/public/orders/{a['order']}/cancel").status_code == 409
    assert order_row(a["order"])["status"] == "accepted"


def test_a_guest_cannot_flood_one_table_with_orders(client, world):
    a = world["a"]
    body = {"table": 2, "token": a["tables"][2]["token"], "items": [{"variant_id": a["variant"], "quantity": 1}]}
    codes = [client.post(f"/public/restaurants/{a['slug']}/orders", json=body).status_code for _ in range(5)]
    assert codes == [201, 201, 201, 429, 429]


# ---------------------------------------------------------------------------
# 5. The browser rules and error hygiene
# ---------------------------------------------------------------------------
def test_only_our_own_website_may_call_the_api_from_a_browser(client):
    good = client.get("/health", headers={"Origin": "http://localhost:3000"})
    evil = client.get("/health", headers={"Origin": "https://evil.example"})
    assert good.headers.get("access-control-allow-origin") == "http://localhost:3000"
    assert "access-control-allow-origin" not in evil.headers
    pre = client.options("/me", headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "GET"})
    assert "access-control-allow-origin" not in pre.headers


def test_unexpected_errors_do_not_leak_details(make_user, monkeypatch):
    uid, _, h = make_user("boom")

    def explode(_):
        raise RuntimeError("password=hunter2 host=db.internal")

    monkeypatch.setattr("app.routes.restaurants.get_memberships", explode)
    r = TestClient(app, raise_server_exceptions=False).get("/me", headers=h)
    assert r.status_code == 500 and "hunter2" not in r.text and "db.internal" not in r.text and "Traceback" not in r.text


def test_responses_carry_basic_security_headers(client):
    r = client.get("/health")
    assert r.headers["x-content-type-options"] == "nosniff"
    assert r.headers["cache-control"] == "no-store"
    assert r.headers["referrer-policy"] == "no-referrer"
