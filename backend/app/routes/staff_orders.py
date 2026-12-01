"""The order queue for staff, and the buttons that move an order forward.

Who may do what (the database also refuses any other jump):

  waiter   placed   -> accepted | declined        ready     -> served
  kitchen  accepted -> preparing                  preparing -> ready
  owner    everything above (so a one-person restaurant can run on one account)

Every change is a conditional update ("... where status = <expected>"), so two
staff pressing different buttons at the same moment cannot both win.
"""

from collections import defaultdict
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict, Field, field_validator

from .. import db
from ..auth import CurrentUser, Membership, require_role
from .guest_orders import order_view

router = APIRouter()
FrontDesk = Annotated[Membership, Depends(require_role("waiter", "owner"))]
AnyStaff = Annotated[Membership, Depends(require_role("waiter", "kitchen", "owner"))]

# target status -> (status it must be in now, roles allowed to do it)
MOVES: dict[str, tuple[str, set[str]]] = {
    "accepted": ("placed", {"waiter", "owner"}),
    "declined": ("placed", {"waiter", "owner"}),
    "preparing": ("accepted", {"kitchen", "owner"}),
    "ready": ("preparing", {"kitchen", "owner"}),
    "served": ("ready", {"waiter", "owner"}),
}
ACTIVE = ("placed", "accepted", "preparing", "ready")
FINISHED_WINDOW = "12 hours"  # finished orders stay visible for the rest of a service


class MoveIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Literal["accepted", "declined", "preparing", "ready", "served"]


def _staff_view(order: dict, items: list[dict]) -> dict:
    return {
        "id": str(order["id"]),
        "order_number": order["order_number"],
        "status": order["status"],
        "table": order["table_number"],
        "note": order["customer_note"],
        "edited_by_waiter": order["edited_by_waiter"],
        "created_at": order["created_at"].isoformat(),
        "accepted_at": order["accepted_at"].isoformat() if order["accepted_at"] else None,
        "items": [
            {"variant_id": str(i["variant_id"]), "name": i["dish_name"], "label": i["variant_label"],
             "quantity": i["quantity"], "price": i["price_at_order"], "note": i["item_note"]}
            for i in items
        ],
        "total": sum(i["quantity"] * i["price_at_order"] for i in items),
    }


@router.get("/restaurants/{restaurant_id}/orders")
def list_orders(restaurant_id: UUID, _staff: AnyStaff):
    with db.get_conn() as conn:
        orders = conn.execute(
            "select o.id, o.order_number, o.status, o.customer_note, o.edited_by_waiter, o.created_at, "
            "tb.table_number, "
            "(select min(e.changed_at) from order_events e where e.order_id = o.id and e.to_status = 'accepted') as accepted_at "
            "from orders o join tables tb on tb.id = o.table_id "
            "where o.restaurant_id = %s and (o.status = any(%s) or o.created_at > now() - %s::interval) "
            "order by o.created_at, o.order_number limit 300",
            (restaurant_id, list(ACTIVE), FINISHED_WINDOW),
        ).fetchall()
        items = conn.execute(
            "select order_id, variant_id, dish_name, variant_label, quantity, price_at_order, item_note "
            "from order_items where order_id = any(%s) order by dish_name, variant_label nulls first",
            ([o["id"] for o in orders],),
        ).fetchall()
        currency = conn.execute("select currency from restaurants where id=%s", (restaurant_id,)).fetchone()["currency"]
    by_order: dict = {}
    for i in items:
        by_order.setdefault(i["order_id"], []).append(i)
    return {"currency": currency, "orders": [_staff_view(o, by_order.get(o["id"], [])) for o in orders]}


@router.post("/restaurants/{restaurant_id}/orders/{order_id}/status")
def move_order(restaurant_id: UUID, order_id: UUID, body: MoveIn, staff: AnyStaff, user: CurrentUser):
    needs, roles = MOVES[body.status]
    if staff.role not in roles:
        raise HTTPException(403, "Your role cannot do that.")

    with db.get_conn() as conn:
        # Recorded in the order history by the database trigger.
        conn.execute("select set_config('app.user_id', %s, true), set_config('app.role', %s, true)",
                     (str(user.id), staff.role))
        hit = conn.execute(
            "update orders set status = %s, updated_at = now() "
            "where id = %s and restaurant_id = %s and status = %s returning id",
            (body.status, order_id, restaurant_id, needs),
        ).fetchone()
        if hit is None:
            current = conn.execute(
                "select status from orders where id=%s and restaurant_id=%s", (order_id, restaurant_id)
            ).fetchone()
            if current is None:
                raise HTTPException(404, "Order not found.")
            if current["status"] == body.status:
                pass  # someone already did exactly this: treat as success
            else:
                raise HTTPException(
                    409, f"This order is now '{current['status']}', so it cannot be marked '{body.status}'. The list has been refreshed."
                )
        view = order_view(conn, order_id)
    return view


# ---------- editing a pending order --------------------------------------
MAX_LINES = 30


class EditLine(BaseModel):
    model_config = ConfigDict(extra="forbid")
    variant_id: UUID
    quantity: int = Field(ge=1, le=50)
    note: str | None = Field(default=None, max_length=100)

    @field_validator("note")
    @classmethod
    def _tidy(cls, v: str | None) -> str | None:
        return " ".join((v or "").split()) or None


class EditIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    items: list[EditLine] = Field(max_length=MAX_LINES)


@router.get("/restaurants/{restaurant_id}/orderable")
def orderable(restaurant_id: UUID, _staff: AnyStaff):
    """Everything that can be added to an order right now (for the waiter's editor)."""
    with db.get_conn() as conn:
        rows = conn.execute(
            "select v.id as variant_id, d.name as dish, d.category, v.label, v.price "
            "from dish_variants v join dishes d on d.id = v.dish_id "
            "where d.restaurant_id=%s and d.is_available and v.is_available "
            "order by d.sort_order, d.name, v.price",
            (restaurant_id,),
        ).fetchall()
    return {"items": [{**r, "variant_id": str(r["variant_id"])} for r in rows]}


@router.put("/restaurants/{restaurant_id}/orders/{order_id}/items")
def edit_items(restaurant_id: UUID, order_id: UUID, body: EditIn, staff: FrontDesk, user: CurrentUser):
    """Replace the item list of an order that staff have not accepted yet.

    The browser sends the list it wants; we work out what was added, removed or changed,
    keep a record of each change, and mark the order as edited so the guest can see it.
    """
    wanted: dict[tuple[UUID, str | None], int] = defaultdict(int)
    for line in body.items:
        wanted[(line.variant_id, line.note)] += line.quantity
    if not wanted:
        raise HTTPException(400, "An order needs at least one item. To remove everything, decline the order instead.")
    if any(q > 50 for q in wanted.values()):
        raise HTTPException(400, "At most 50 of one item.")

    with db.get_conn() as conn:  # everything below is saved together, or not at all
        # Lock the order: an Accept or a guest's Cancel at the same moment waits for us, then sees the result.
        order = conn.execute(
            "select status from orders where id=%s and restaurant_id=%s for update", (order_id, restaurant_id)
        ).fetchone()
        if order is None:
            raise HTTPException(404, "Order not found.")
        if order["status"] != "placed":
            raise HTTPException(409, f"This order is now '{order['status']}', so its items can no longer be changed.")

        current = {
            (r["variant_id"], r["item_note"]): r
            for r in conn.execute(
                "select id, variant_id, dish_name, variant_label, quantity, item_note, price_at_order "
                "from order_items where order_id=%s",
                (order_id,),
            ).fetchall()
        }
        added = [k for k in wanted if k not in current]
        found = {
            r["id"]: r
            for r in conn.execute(
                "select v.id, v.label, v.price, v.is_available as v_ok, d.id as dish_id, d.name, "
                "d.is_available as d_ok, d.restaurant_id from dish_variants v "
                "join dishes d on d.id = v.dish_id where v.id = any(%s)",
                ([k[0] for k in added],),
            ).fetchall()
        }
        for vid, _ in added:
            v = found.get(vid)
            if v is None or v["restaurant_id"] != restaurant_id:
                raise HTTPException(400, "That item is not on this restaurant's menu.")
            if not (v["v_ok"] and v["d_ok"]):
                raise HTTPException(409, f"{v['name']} is not available right now.")

        def snap(name, label, qty, price):
            return Jsonb({"name": name, "label": label, "quantity": qty, "price": price})

        def log(action, before, after):
            conn.execute(
                "insert into order_item_edits (order_id, edited_by, action, before, after) values (%s,%s,%s,%s,%s)",
                (order_id, user.id, action, before, after),
            )

        changes = 0
        for key, row in current.items():
            if key not in wanted:
                conn.execute("delete from order_items where id=%s", (row["id"],))
                log("removed", snap(row["dish_name"], row["variant_label"], row["quantity"], row["price_at_order"]), None)
                changes += 1
            elif wanted[key] != row["quantity"]:
                conn.execute("update order_items set quantity=%s where id=%s", (wanted[key], row["id"]))
                log("changed",
                    snap(row["dish_name"], row["variant_label"], row["quantity"], row["price_at_order"]),
                    snap(row["dish_name"], row["variant_label"], wanted[key], row["price_at_order"]))
                changes += 1
        for vid, note in added:
            v = found[vid]
            conn.execute(
                "insert into order_items (order_id, dish_id, variant_id, dish_name, variant_label, quantity, "
                "item_note, price_at_order) values (%s,%s,%s,%s,%s,%s,%s,%s)",
                (order_id, v["dish_id"], vid, v["name"], v["label"], wanted[(vid, note)], note, v["price"]),
            )
            log("added", None, snap(v["name"], v["label"], wanted[(vid, note)], v["price"]))
            changes += 1

        if changes:
            # updated_at changes too, so the other staff screens refresh straight away
            conn.execute("update orders set edited_by_waiter = true, updated_at = now() where id=%s", (order_id,))
        return order_view(conn, order_id)
