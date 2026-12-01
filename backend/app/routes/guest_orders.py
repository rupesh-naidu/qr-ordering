"""Placing, viewing and cancelling an order as a guest (no login).

How a guest is trusted:
  * to PLACE an order they must hold the table's secret token (the QR code);
  * afterwards the order's own random id (128 bits, in the page address) is the key
    to view or cancel it. Nobody can guess another guest's order id.

Prices are never taken from the browser: we read them from the database, and copy
them onto the order (price_at_order) so later menu changes cannot alter past orders.
"""

import secrets
from collections import defaultdict
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, HTTPException, Path
from pydantic import BaseModel, ConfigDict, Field, field_validator

from .. import db
from .public import NOT_VALID

router = APIRouter()

MAX_LINES = 30
MAX_WAITING_PER_TABLE = 3  # orders still waiting for staff, per table


class ItemIn(BaseModel):
    model_config = ConfigDict(extra="forbid")  # a sneaky "price" field is rejected, not ignored
    variant_id: UUID
    quantity: int = Field(ge=1, le=50)
    note: str | None = Field(default=None, max_length=100)

    @field_validator("note")
    @classmethod
    def _tidy(cls, v: str | None) -> str | None:
        v = " ".join((v or "").split())
        return v or None


class OrderIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    table: int = Field(ge=1, le=1000)
    token: str = Field(min_length=8, max_length=64)
    items: list[ItemIn] = Field(min_length=1, max_length=MAX_LINES)
    note: str | None = Field(default=None, max_length=200)

    @field_validator("note")
    @classmethod
    def _tidy(cls, v: str | None) -> str | None:
        v = " ".join((v or "").split())
        return v or None


def _name(d: dict) -> str:
    return f"{d['name']} ({d['label']})" if d.get("label") else d["name"]


def _describe_edit(e: dict) -> str:
    """One line a guest can read: what staff changed on their order."""
    if e["action"] == "added":
        return f"Added {e['after']['quantity']} × {_name(e['after'])}"
    if e["action"] == "removed":
        return f"Removed {e['before']['quantity']} × {_name(e['before'])}"
    return f"{_name(e['after'])}: {e['before']['quantity']} → {e['after']['quantity']}"


def order_view(conn, order_id: UUID) -> dict | None:
    o = conn.execute(
        "select o.id, o.order_number, o.status, o.customer_note, o.edited_by_waiter, o.created_at, "
        "tb.table_number, r.name, r.slug, r.currency "
        "from orders o join tables tb on tb.id = o.table_id join restaurants r on r.id = o.restaurant_id "
        "where o.id = %s",
        (order_id,),
    ).fetchone()
    if o is None:
        return None
    items = conn.execute(
        "select dish_name, variant_label, quantity, price_at_order, item_note "
        "from order_items where order_id=%s order by dish_name, variant_label nulls first",
        (order_id,),
    ).fetchall()
    events = conn.execute(
        "select to_status, changed_at from order_events where order_id=%s order by changed_at, id",
        (order_id,),
    ).fetchall()
    edits = conn.execute(
        "select action, before, after, edited_at from order_item_edits where order_id=%s order by edited_at, id",
        (order_id,),
    ).fetchall() if o["edited_by_waiter"] else []
    return {
        "id": str(o["id"]),
        "order_number": o["order_number"],
        "status": o["status"],
        "table": o["table_number"],
        "restaurant": {"name": o["name"], "slug": o["slug"], "currency": o["currency"]},
        "note": o["customer_note"],
        "edited_by_waiter": o["edited_by_waiter"],
        "created_at": o["created_at"].isoformat(),
        "items": [
            {"name": i["dish_name"], "label": i["variant_label"], "quantity": i["quantity"],
             "price": i["price_at_order"], "note": i["item_note"]}
            for i in items
        ],
        "total": sum(i["quantity"] * i["price_at_order"] for i in items),
        "timeline": [{"status": e["to_status"], "at": e["changed_at"].isoformat()} for e in events],
        "can_cancel": o["status"] == "placed",
        "edits": [{"text": _describe_edit(e), "at": e["edited_at"].isoformat()} for e in edits],
    }


@router.post("/public/restaurants/{slug}/orders", status_code=201)
def place_order(
    slug: Annotated[str, Path(min_length=3, max_length=40, pattern=r"^[a-z0-9]+(-[a-z0-9]+)*$")],
    body: OrderIn,
):
    # Same line twice with the same note = one line with the quantities added up.
    wanted: dict[tuple[UUID, str | None], int] = defaultdict(int)
    for it in body.items:
        wanted[(it.variant_id, it.note)] += it.quantity
    if any(q > 50 for q in wanted.values()):
        raise HTTPException(400, "You can order at most 50 of one item.")

    with db.get_conn() as conn:  # one transaction: the whole order or nothing
        row = conn.execute(
            "select r.id as restaurant_id, r.is_open, tb.id as table_id, tb.qr_secret "
            "from restaurants r join tables tb on tb.restaurant_id = r.id "
            "where r.slug=%s and tb.table_number=%s",
            (slug, body.table),
        ).fetchone()
        if row is None or not secrets.compare_digest(row["qr_secret"].encode(), body.token.encode()):
            raise HTTPException(404, NOT_VALID)
        if not row["is_open"]:
            raise HTTPException(409, "This restaurant is not taking orders right now.")

        # One order at a time per table through this point, so the limit below cannot be raced.
        conn.execute("select pg_advisory_xact_lock(hashtext(%s))", (f"table:{row['table_id']}",))
        waiting = conn.execute(
            "select count(*) n from orders where table_id=%s and status='placed'", (row["table_id"],)
        ).fetchone()["n"]
        if waiting >= MAX_WAITING_PER_TABLE:
            raise HTTPException(
                429, "You already have several orders waiting for staff. Please wait for them to be accepted."
            )

        ids = list({v for v, _ in wanted})
        found = {
            r["id"]: r
            for r in conn.execute(
                "select v.id, v.label, v.price, v.is_available as v_ok, d.name, d.is_available as d_ok, "
                "d.restaurant_id from dish_variants v join dishes d on d.id = v.dish_id where v.id = any(%s)",
                (ids,),
            ).fetchall()
        }
        for vid in ids:
            v = found.get(vid)
            if v is None or v["restaurant_id"] != row["restaurant_id"]:  # unknown, or another restaurant's
                raise HTTPException(400, "Something on your order is not on this menu. Please refresh the menu.")
            if not (v["v_ok"] and v["d_ok"]):
                what = f"{v['name']} ({v['label']})" if v["label"] else v["name"]
                raise HTTPException(409, f"Sorry, {what} is no longer available. Please remove it and try again.")

        number = conn.execute(
            "select out_order_date, out_order_number from next_order_number(%s)", (row["restaurant_id"],)
        ).fetchone()
        order_id = conn.execute(
            "insert into orders (restaurant_id, table_id, order_date, order_number, customer_note) "
            "values (%s,%s,%s,%s,%s) returning id",
            (row["restaurant_id"], row["table_id"], number["out_order_date"],
             number["out_order_number"], body.note),
        ).fetchone()["id"]
        for (vid, note), qty in wanted.items():
            v = found[vid]
            conn.execute(
                "insert into order_items (order_id, dish_id, variant_id, dish_name, variant_label, "
                "quantity, item_note, price_at_order) "
                "select %s, d.id, v.id, d.name, v.label, %s, %s, v.price "
                "from dish_variants v join dishes d on d.id = v.dish_id where v.id = %s",
                (order_id, qty, note, vid),
            )
        return order_view(conn, order_id)


@router.get("/public/orders/{order_id}")
def get_order(order_id: UUID):
    with db.get_conn() as conn:
        view = order_view(conn, order_id)
    if view is None:
        raise HTTPException(404, "We could not find that order.")
    return view


@router.post("/public/orders/{order_id}/cancel")
def cancel_order(order_id: UUID):
    with db.get_conn() as conn:
        conn.execute("select set_config('app.role', 'customer', true)")  # recorded in the order history
        # Conditional update: if staff accepted a moment ago, this changes nothing instead of overriding them.
        hit = conn.execute(
            "update orders set status='cancelled', updated_at=now() where id=%s and status='placed' returning id",
            (order_id,),
        ).fetchone()
        if hit is None:
            current = conn.execute("select status from orders where id=%s", (order_id,)).fetchone()
            if current is None:
                raise HTTPException(404, "We could not find that order.")
            if current["status"] != "cancelled":  # already cancelled counts as success
                raise HTTPException(
                    409, "Staff have already accepted this order, so it can no longer be cancelled here. Please ask your waiter."
                )
        return order_view(conn, order_id)
