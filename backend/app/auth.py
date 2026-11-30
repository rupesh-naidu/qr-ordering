"""Login checks.

The browser logs in with Supabase and receives a signed token (a JWT). It sends
that token to this backend in the header  Authorization: Bearer <token>.
We verify the signature, expiry, issuer and audience here, then look up in OUR
database what the user is allowed to do (owner, waiter or kitchen).
"""

from dataclasses import dataclass
from functools import lru_cache
from typing import Annotated
from uuid import UUID

import jwt
from fastapi import Depends, HTTPException, Path
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jwt import PyJWKClient

from . import db
from .config import get_settings

bearer_scheme = HTTPBearer(auto_error=False)

# Only these signing algorithms are accepted. "none" is never allowed.
ASYMMETRIC_ALGS = {"ES256", "RS256", "EdDSA"}  # new Supabase projects (public keys)
SYMMETRIC_ALGS = {"HS256"}  # old Supabase projects (shared secret)


@dataclass(frozen=True)
class AuthUser:
    id: UUID
    email: str | None


@dataclass(frozen=True)
class Membership:
    restaurant_id: UUID
    slug: str
    name: str
    role: str  # 'owner' | 'waiter' | 'kitchen'


def _unauthorized(detail: str = "Not logged in") -> HTTPException:
    return HTTPException(
        status_code=401, detail=detail, headers={"WWW-Authenticate": "Bearer"}
    )


@lru_cache
def _jwks_client(url: str) -> PyJWKClient:
    # Keeps Supabase's public keys in memory so we do not download them every time.
    return PyJWKClient(url, cache_keys=True, lifespan=600)


def _signing_key(token: str, jwks_url: str):
    """Public key that matches the token. Separate function so tests can replace it."""
    return _jwks_client(jwks_url).get_signing_key_from_jwt(token).key


def decode_token(token: str) -> dict:
    settings = get_settings()
    if not settings.supabase_base:
        raise HTTPException(status_code=503, detail="Login is not configured on the server")

    try:
        alg = jwt.get_unverified_header(token).get("alg", "")
        if alg in ASYMMETRIC_ALGS:
            key = _signing_key(token, settings.jwks_url)
        elif alg in SYMMETRIC_ALGS and settings.supabase_jwt_secret:
            key = settings.supabase_jwt_secret
        else:
            raise _unauthorized("Unsupported token")

        return jwt.decode(
            token,
            key,
            algorithms=[alg],
            audience="authenticated",
            issuer=settings.jwt_issuer,
            options={"require": ["exp", "sub", "aud", "iss"]},
        )
    except HTTPException:
        raise
    except jwt.ExpiredSignatureError:
        raise _unauthorized("Session expired, please log in again")
    except jwt.PyJWTError:
        raise _unauthorized("Invalid token")
    except Exception:
        # e.g. Supabase's key list could not be downloaded
        raise HTTPException(status_code=503, detail="Could not verify login right now")


def current_user(
    creds: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer_scheme)],
) -> AuthUser:
    if creds is None or creds.scheme.lower() != "bearer":
        raise _unauthorized()
    claims = decode_token(creds.credentials)
    try:
        return AuthUser(id=UUID(claims["sub"]), email=claims.get("email"))
    except ValueError:
        raise _unauthorized("Invalid token")


CurrentUser = Annotated[AuthUser, Depends(current_user)]


def get_memberships(user_id: UUID) -> list[Membership]:
    """Every restaurant this user owns or works at, with their role there."""
    with db.get_conn() as conn:
        rows = conn.execute(
            """
            select r.id, r.slug, r.name, 'owner' as role
              from restaurants r where r.owner_id = %(u)s
            union all
            select r.id, r.slug, r.name, s.role::text
              from restaurant_staff s join restaurants r on r.id = s.restaurant_id
             where s.user_id = %(u)s
            order by name
            """,
            {"u": user_id},
        ).fetchall()
    return [Membership(r["id"], r["slug"], r["name"], r["role"]) for r in rows]


def require_role(*allowed: str):
    """Dependency: the caller must hold one of these roles at {restaurant_id}.

    Example:  Depends(require_role("owner"))
              Depends(require_role("waiter", "owner"))
    The restaurant comes from the URL, never from the request body, so a user
    cannot act on a restaurant by claiming to belong to it.
    """

    def check(
        restaurant_id: Annotated[UUID, Path()],
        user: CurrentUser,
    ) -> Membership:
        for m in get_memberships(user.id):
            if m.restaurant_id == restaurant_id and m.role in allowed:
                return m
        raise HTTPException(status_code=403, detail="You do not have access to this restaurant")

    return check
