"""Login and role tests."""

import json
import threading
import uuid
from http.server import BaseHTTPRequestHandler, HTTPServer

import jwt
from cryptography.hazmat.primitives.asymmetric import ec

from app import auth
from app.config import get_settings

# The real key-download function, captured before conftest swaps it for a test double.
REAL_SIGNING_KEY = auth._signing_key


def bearer(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


# ---------- token checks (no database users needed) --------------------
def test_me_needs_login(client):
    r = client.get("/me")
    assert r.status_code == 401


def test_garbage_token_rejected(client):
    assert client.get("/me", headers=bearer("not.a.token")).status_code == 401


def test_valid_token_for_user_without_restaurant(client, make_token):
    uid = uuid.uuid4()
    r = client.get("/me", headers=bearer(make_token(uid, "new@test.local")))
    assert r.status_code == 200
    assert r.json() == {"id": str(uid), "email": "new@test.local", "can_create_restaurant": False, "memberships": []}


def test_expired_token_rejected(client, make_token):
    r = client.get("/me", headers=bearer(make_token(uuid.uuid4(), expires_in=-60)))
    assert r.status_code == 401
    assert "expired" in r.json()["detail"].lower()


def test_wrong_audience_rejected(client, make_token):
    token = make_token(uuid.uuid4(), aud="something-else")
    assert client.get("/me", headers=bearer(token)).status_code == 401


def test_wrong_issuer_rejected(client, make_token):
    token = make_token(uuid.uuid4(), iss="https://evil.example.com/auth/v1")
    assert client.get("/me", headers=bearer(token)).status_code == 401


def test_token_signed_with_other_key_rejected(client, make_token):
    other = ec.generate_private_key(ec.SECP256R1())
    token = make_token(uuid.uuid4(), key=other)
    assert client.get("/me", headers=bearer(token)).status_code == 401


def test_unsigned_token_rejected(client):
    token = jwt.encode(
        {"sub": str(uuid.uuid4()), "aud": "authenticated", "iss": "x", "exp": 9999999999},
        None,
        algorithm="none",
    )
    assert client.get("/me", headers=bearer(token)).status_code == 401


def test_shared_secret_token_rejected_unless_configured(client, make_token):
    token = make_token(uuid.uuid4(), key="a-secret-that-is-long-enough-for-hs256!!", alg="HS256")
    assert client.get("/me", headers=bearer(token)).status_code == 401


def test_shared_secret_token_accepted_when_configured(client, make_token, monkeypatch):
    secret = "a-secret-that-is-long-enough-for-hs256!!"
    monkeypatch.setenv("SUPABASE_JWT_SECRET", secret)
    get_settings.cache_clear()
    try:
        token = make_token(uuid.uuid4(), key=secret, alg="HS256")
        assert client.get("/me", headers=bearer(token)).status_code == 200
    finally:
        monkeypatch.delenv("SUPABASE_JWT_SECRET")
        get_settings.cache_clear()


# ---------- restaurants and roles (local database only) -----------------
def slug():
    return f"t-{uuid.uuid4().hex[:10]}"


def test_create_restaurant_flow(client, make_user):
    _, _, owner_h = make_user("owner")
    _, _, other_h = make_user("other")
    s = slug()

    r = client.post("/restaurants", json={"name": "Test Bistro", "slug": s}, headers=owner_h)
    assert r.status_code == 201, r.text
    rid = r.json()["restaurant_id"]

    me = client.get("/me", headers=owner_h).json()
    assert [(m["restaurant_id"], m["slug"], m["role"]) for m in me["memberships"]] == [
        (rid, s, "owner")
    ]

    # one restaurant per owner
    again = client.post("/restaurants", json={"name": "Second", "slug": slug()}, headers=owner_h)
    assert again.status_code == 409
    assert "already own" in again.json()["detail"]

    # slugs are unique
    taken = client.post("/restaurants", json={"name": "Copycat", "slug": s}, headers=other_h)
    assert taken.status_code == 409
    assert "taken" in taken.json()["detail"]


def test_create_restaurant_validation(client, make_user):
    _, _, h = make_user()
    for bad in ["UPPER", "has space", "ab", "-lead", "trail-", "dou--ble"]:
        r = client.post("/restaurants", json={"name": "Valid Name", "slug": bad}, headers=h)
        assert r.status_code == 422, bad
    assert client.post("/restaurants", json={"name": "x", "slug": slug()}, headers=h).status_code == 422


def test_create_restaurant_needs_login(client):
    r = client.post("/restaurants", json={"name": "No Login", "slug": slug()})
    assert r.status_code == 401


def test_staff_management(client, make_user):
    _, _, owner_h = make_user("owner")
    waiter_id, waiter_email, waiter_h = make_user("waiter")
    _, _, stranger_h = make_user("stranger")
    _, other_owner_email, other_owner_h = make_user("owner2")

    rid = client.post("/restaurants", json={"name": "Staff Test", "slug": slug()}, headers=owner_h).json()[
        "restaurant_id"
    ]
    other_rid = client.post(
        "/restaurants", json={"name": "Other Place", "slug": slug()}, headers=other_owner_h
    ).json()["restaurant_id"]
    staff_url = f"/restaurants/{rid}/staff"

    # owner adds a waiter by email
    r = client.post(staff_url, json={"email": waiter_email.upper(), "role": "waiter"}, headers=owner_h)
    assert r.status_code == 201, r.text
    assert client.get(staff_url, headers=owner_h).json() == [
        {"user_id": str(waiter_id), "email": waiter_email, "role": "waiter"}
    ]

    # the waiter now sees the restaurant in /me with the waiter role
    mine = client.get("/me", headers=waiter_h).json()["memberships"]
    assert [(m["restaurant_id"], m["role"]) for m in mine] == [(rid, "waiter")]

    # changing the role = adding again
    r = client.post(staff_url, json={"email": waiter_email, "role": "kitchen"}, headers=owner_h)
    assert r.status_code == 201
    assert client.get(staff_url, headers=owner_h).json()[0]["role"] == "kitchen"

    # waiters, strangers and other restaurants' owners cannot manage this team
    for h in (waiter_h, stranger_h, other_owner_h):
        assert client.get(staff_url, headers=h).status_code == 403
        assert (
            client.post(staff_url, json={"email": waiter_email, "role": "waiter"}, headers=h).status_code
            == 403
        )
        assert client.delete(f"{staff_url}/{waiter_id}", headers=h).status_code == 403
    assert client.get(staff_url).status_code == 401

    # and the other owner cannot reach this restaurant by pretending: the id comes from the URL
    assert client.get(f"/restaurants/{other_rid}/staff", headers=owner_h).status_code == 403

    # bad input
    assert (
        client.post(staff_url, json={"email": "nobody@test.local", "role": "waiter"}, headers=owner_h).status_code
        == 404
    )
    assert (
        client.post(staff_url, json={"email": waiter_email, "role": "owner"}, headers=owner_h).status_code == 422
    )
    assert (
        client.post(staff_url, json={"email": "not-an-email", "role": "waiter"}, headers=owner_h).status_code
        == 422
    )
    own_email = client.get("/me", headers=owner_h).json()["email"]
    assert (
        client.post(staff_url, json={"email": own_email, "role": "waiter"}, headers=owner_h).status_code == 400
    )
    assert client.get("/restaurants/not-a-uuid/staff", headers=owner_h).status_code == 422

    # removing staff
    assert client.delete(f"{staff_url}/{waiter_id}", headers=owner_h).status_code == 204
    assert client.delete(f"{staff_url}/{waiter_id}", headers=owner_h).status_code == 404
    assert client.get("/me", headers=waiter_h).json()["memberships"] == []


# ---------- the real "download Supabase's public keys" path -------------
def test_keys_are_downloaded_and_used(client, make_token, signing_key, monkeypatch):
    """Serves a key list over HTTP, like Supabase does, and uses the real verification path."""
    jwk = json.loads(jwt.algorithms.ECAlgorithm.to_jwk(signing_key.public_key()))
    jwk.update({"kid": "test", "use": "sig", "alg": "ES256"})
    body = json.dumps({"keys": [jwk]}).encode()

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path == "/auth/v1/.well-known/jwks.json":
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(body)
            else:
                self.send_response(404)
                self.end_headers()

        def log_message(self, *args):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_port}"

    monkeypatch.setenv("SUPABASE_URL", base)
    monkeypatch.setattr(auth, "_signing_key", REAL_SIGNING_KEY)
    get_settings.cache_clear()
    auth._jwks_client.cache_clear()
    try:
        good = make_token(uuid.uuid4(), iss=f"{base}/auth/v1")
        assert client.get("/me", headers=bearer(good)).status_code == 200

        # a token whose key id is not in the list must be refused
        forged = jwt.encode(
            {"sub": str(uuid.uuid4()), "aud": "authenticated", "iss": f"{base}/auth/v1", "exp": 9999999999},
            signing_key,
            algorithm="ES256",
            headers={"kid": "unknown-key"},
        )
        assert client.get("/me", headers=bearer(forged)).status_code == 401
    finally:
        server.shutdown()
        auth._jwks_client.cache_clear()
        get_settings.cache_clear()


# ---------- owner invite list -------------------------------------------
def test_uninvited_user_cannot_create_restaurant(client, make_user):
    _, email, h = make_user("stranger", invited=False)
    assert client.get("/me", headers=h).json()["can_create_restaurant"] is False
    r = client.post("/restaurants", json={"name": "Sneaky", "slug": slug()}, headers=h)
    assert r.status_code == 403
    assert "invite" in r.json()["detail"]
    assert client.get("/me", headers=h).json()["memberships"] == []


def test_invite_is_case_insensitive_and_enables_creation(client, make_user):
    from app import db

    _, email, h = make_user("later", invited=False)
    with db.get_conn() as conn:
        conn.execute("insert into owner_invites (email) values (%s)", (email.lower(),))
    try:
        assert client.get("/me", headers=h).json()["can_create_restaurant"] is True
        assert client.post("/restaurants", json={"name": "Okay", "slug": slug()}, headers=h).status_code == 201
    finally:
        with db.get_conn() as conn:
            conn.execute("delete from owner_invites where email = %s", (email.lower(),))


def test_invite_list_not_readable_by_browser_roles(local_db):
    from app import db

    with db.get_conn() as conn:
        n = conn.execute(
            "select count(*) as n from information_schema.role_table_grants "
            "where table_name = 'owner_invites' and grantee in ('anon','authenticated')"
        ).fetchone()["n"]
        rls = conn.execute("select relrowsecurity from pg_class where relname = 'owner_invites'").fetchone()
    assert n == 0 and rls["relrowsecurity"] is True
