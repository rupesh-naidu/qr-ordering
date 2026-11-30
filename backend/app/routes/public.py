"""What a guest can see after scanning a table QR code. No login.

Guests only ever get: the restaurant name, whether it is open, and the dishes that
are on sale right now. Wrong slug, wrong table and wrong token all give the SAME
answer, so nobody can use this to find out which restaurants or tables exist.
"""

import secrets
from typing import Annotated

from fastapi import APIRouter, HTTPException, Path, Query

from .. import db

router = APIRouter()

NOT_VALID = "This QR code is not valid. Please ask a member of staff."


@router.get("/public/restaurants/{slug}/menu")
def guest_menu(
    slug: Annotated[str, Path(min_length=3, max_length=40, pattern=r"^[a-z0-9]+(-[a-z0-9]+)*$")],
    table: Annotated[int, Query(ge=1, le=1000)],
    t: Annotated[str, Query(min_length=8, max_length=64)],
):
    with db.get_conn() as conn:
        row = conn.execute(
            "select r.id, r.name, r.currency, r.is_open, tb.qr_secret "
            "from restaurants r join tables tb on tb.restaurant_id = r.id "
            "where r.slug = %s and tb.table_number = %s",
            (slug, table),
        ).fetchone()
        # Constant-time comparison, and the same error whatever was wrong.
        if row is None or not secrets.compare_digest(row["qr_secret"].encode(), t.encode()):
            raise HTTPException(404, NOT_VALID)

        dishes = conn.execute(
            "select id, name, category, description, tags, allergens, is_bestseller "
            "from dishes where restaurant_id=%s and is_available order by sort_order, name",
            (row["id"],),
        ).fetchall()
        variants = conn.execute(
            "select v.id, v.dish_id, v.label, v.price from dish_variants v "
            "join dishes d on d.id = v.dish_id "
            "where d.restaurant_id=%s and d.is_available and v.is_available order by v.price, v.label",
            (row["id"],),
        ).fetchall()

    by_dish: dict = {}
    for v in variants:
        by_dish.setdefault(v["dish_id"], []).append(
            {"id": str(v["id"]), "label": v["label"], "price": v["price"]}
        )

    categories: dict[str, list] = {}  # dict keeps first-seen order = sheet order
    for d in dishes:
        if d["id"] not in by_dish:  # every size hidden: nothing to order
            continue
        categories.setdefault(d["category"], []).append(
            {
                "id": str(d["id"]),
                "name": d["name"],
                "description": d["description"],
                "tags": d["tags"],
                "allergens": d["allergens"],  # None = unknown, [] = none declared
                "is_bestseller": d["is_bestseller"],
                "variants": by_dish[d["id"]],
            }
        )

    return {
        "restaurant": {"name": row["name"], "currency": row["currency"], "is_open": row["is_open"]},
        "table": table,
        "categories": [{"name": n, "dishes": ds} for n, ds in categories.items()],
    }
