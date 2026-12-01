from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from psycopg import errors as pg_errors
from pydantic import BaseModel, Field

from .. import db
from ..auth import CurrentUser, Membership, get_memberships, require_role

router = APIRouter()

SLUG_PATTERN = r"^[a-z0-9]+(-[a-z0-9]+)*$"
EMAIL_PATTERN = r"^[^@\s]+@[^@\s]+\.[^@\s]+$"


def is_invited(email: str | None) -> bool:
    """True if this email is on the approved-owners list (case-insensitive)."""
    if not email:
        return False
    with db.get_conn() as conn:
        row = conn.execute(
            "select 1 from owner_invites where email = lower(btrim(%s))", (email,)
        ).fetchone()
    return row is not None


# ---------- Who am I? -------------------------------------------------
@router.get("/me")
def me(user: CurrentUser):
    """The logged-in user and every restaurant they belong to."""
    return {
        "id": str(user.id),
        "email": user.email,
        "can_create_restaurant": is_invited(user.email),
        "memberships": [
            {
                "restaurant_id": str(m.restaurant_id),
                "slug": m.slug,
                "name": m.name,
                "role": m.role,
            }
            for m in get_memberships(user.id)
        ],
    }


# ---------- Create a restaurant (the caller becomes its owner) ---------
class RestaurantIn(BaseModel):
    name: str = Field(min_length=2, max_length=80)
    slug: str = Field(min_length=3, max_length=40, pattern=SLUG_PATTERN)


@router.post("/restaurants", status_code=201)
def create_restaurant(body: RestaurantIn, user: CurrentUser):
    if not is_invited(user.email):
        raise HTTPException(
            403,
            "Creating a restaurant needs an invite. Ask the platform owner to approve your email.",
        )
    try:
        with db.get_conn() as conn:
            row = conn.execute(
                "insert into restaurants (name, slug, owner_id) "
                "values (%s, %s, %s) returning id, slug, name",
                (body.name.strip(), body.slug, user.id),
            ).fetchone()
    except pg_errors.UniqueViolation as exc:
        if exc.diag.constraint_name == "restaurants_slug_key":
            raise HTTPException(409, "That web address is already taken. Try another.")
        raise HTTPException(409, "You already own a restaurant.")
    except pg_errors.ForeignKeyViolation:
        raise HTTPException(401, "Account not found. Please log in again.")
    return {
        "restaurant_id": str(row["id"]),
        "slug": row["slug"],
        "name": row["name"],
        "role": "owner",
    }


# ---------- Staff management (owner only) ------------------------------
OwnerOnly = Annotated[Membership, Depends(require_role("owner"))]


class StaffIn(BaseModel):
    email: str = Field(max_length=200, pattern=EMAIL_PATTERN)
    role: Literal["waiter", "kitchen"]


@router.get("/restaurants/{restaurant_id}/staff")
def list_staff(restaurant_id: UUID, _owner: OwnerOnly):
    with db.get_conn() as conn:
        rows = conn.execute(
            """
            select s.user_id, u.email, s.role::text as role
              from restaurant_staff s
              join auth.users u on u.id = s.user_id
             where s.restaurant_id = %s
             order by s.created_at
            """,
            (restaurant_id,),
        ).fetchall()
    return [{"user_id": str(r["user_id"]), "email": r["email"], "role": r["role"]} for r in rows]


@router.post("/restaurants/{restaurant_id}/staff", status_code=201)
def add_staff(restaurant_id: UUID, body: StaffIn, owner: OwnerOnly):
    """Give an existing account a role. The person signs up first, then the owner adds them."""
    email = body.email.strip().lower()
    with db.get_conn() as conn:
        user = conn.execute(
            "select id from auth.users where lower(email) = %s", (email,)
        ).fetchone()
        if user is None:
            raise HTTPException(
                404, "No account with that email. Ask them to sign up first, then add them."
            )
        is_owner = conn.execute(
            "select 1 from restaurants where id = %s and owner_id = %s",
            (restaurant_id, user["id"]),
        ).fetchone()
        if is_owner:
            raise HTTPException(400, "That account is the owner already.")
        conn.execute(
            """
            insert into restaurant_staff (restaurant_id, user_id, role)
            values (%s, %s, %s)
            on conflict (restaurant_id, user_id) do update set role = excluded.role
            """,
            (restaurant_id, user["id"], body.role),
        )
    return {"user_id": str(user["id"]), "email": email, "role": body.role}


@router.delete("/restaurants/{restaurant_id}/staff/{user_id}", status_code=204)
def remove_staff(restaurant_id: UUID, user_id: UUID, _owner: OwnerOnly):
    with db.get_conn() as conn:
        deleted = conn.execute(
            "delete from restaurant_staff where restaurant_id = %s and user_id = %s "
            "returning user_id",
            (restaurant_id, user_id),
        ).fetchone()
    if deleted is None:
        raise HTTPException(404, "That person is not on your team.")
    return Response(status_code=204)
