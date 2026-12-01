"""Shared test setup.

Login tokens in these tests are signed with a throw-away key made here, so no
real Supabase project is involved. Tests that need users in the database only
run against the LOCAL Docker database (it has a stand-in auth.users table).
They skip themselves on anything else, so you cannot damage Supabase by accident.
"""

import time
import uuid

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi.testclient import TestClient

from app import auth, db
from app.config import get_settings
from app.main import app

SUPABASE_URL = "https://test-project.supabase.co"
ISSUER = f"{SUPABASE_URL}/auth/v1"


@pytest.fixture(scope="session")
def signing_key():
    return ec.generate_private_key(ec.SECP256R1())


@pytest.fixture(scope="session", autouse=True)
def _auth_settings(signing_key):
    """Point the app at a fake Supabase project and trust our test key."""
    mp = pytest.MonkeyPatch()
    mp.setenv("SUPABASE_URL", SUPABASE_URL)
    mp.delenv("SUPABASE_JWT_SECRET", raising=False)
    get_settings.cache_clear()
    mp.setattr(auth, "_signing_key", lambda token, url: signing_key.public_key())
    yield
    mp.undo()
    get_settings.cache_clear()


@pytest.fixture(scope="session")
def client():
    with TestClient(app) as c:
        yield c


@pytest.fixture(scope="session")
def make_token(signing_key):
    def _make(
        user_id,
        email="someone@test.local",
        *,
        aud="authenticated",
        iss=ISSUER,
        expires_in=3600,
        key=None,
        alg="ES256",
    ):
        now = int(time.time())
        payload = {
            "sub": str(user_id),
            "email": email,
            "aud": aud,
            "iss": iss,
            "iat": now,
            "exp": now + expires_in,
        }
        return jwt.encode(payload, key or signing_key, algorithm=alg, headers={"kid": "test"})

    return _make


@pytest.fixture(scope="session")
def local_db(client):
    """Skip unless this is the local Docker database with the stand-in auth schema."""
    with db.get_conn() as conn:
        ok = conn.execute(
            "select to_regprocedure('auth.is_local_stub()') is not null as ok"
        ).fetchone()["ok"]
    if not ok:
        pytest.skip("needs the local Docker database (never run these against Supabase)")


@pytest.fixture
def make_user(local_db, make_token):
    """Creates throw-away users. Returns (user_id, email, auth_header). Cleans up afterwards."""
    created: list[uuid.UUID] = []
    emails: list[str] = []

    def _make(prefix="user", invited=True):
        uid = uuid.uuid4()
        email = f"{prefix}.{uid.hex[:8]}@test.local"
        with db.get_conn() as conn:
            conn.execute("insert into auth.users (id, email) values (%s, %s)", (uid, email))
            if invited:
                conn.execute("insert into owner_invites (email) values (%s)", (email,))
        created.append(uid)
        emails.append(email)
        return uid, email, {"Authorization": f"Bearer {make_token(uid, email)}"}

    yield _make

    with db.get_conn() as conn:
        # Orders point at tables and dishes without cascading, so remove them first.
        conn.execute(
            "delete from orders where restaurant_id in (select id from restaurants where owner_id = any(%s))",
            (created,),
        )
        conn.execute("delete from restaurants where owner_id = any(%s)", (created,))
        conn.execute("delete from owner_invites where email = any(%s)", (emails,))
        conn.execute("delete from auth.users where id = any(%s)", (created,))
