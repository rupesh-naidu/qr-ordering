"""The order queue for staff, and the buttons that move an order forward.

Who may do what (the database also refuses any other jump):

  waiter   placed   -> accepted | declined        ready     -> served
  kitchen  accepted -> preparing                  preparing -> ready
  owner    everything above (so a one-person restaurant can run on one account)

Every change is a conditional update ("... where status = <expected>"), so two
staff pressing different buttons at the same moment cannot both win.
"""

from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict

from .. import db
from ..auth import CurrentUser, Membership, require_role
from .guest_orders import order_view

router = APIRouter()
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
        "items": [
            {"name": i["dish_name"], "label": i["variant_label"], "quantity": i["quantity"],
             "price": i["price_at_order"], "note": i["item_note"]}
            for i in items
        ],
        "total": sum(i["quantity"] * i["price_at_order"] for i in items),
    }


@router.get("/restaurants/{restaurant_id}/orders")
def list_orders(restaurant_id: UUID, _staff: AnyStaff):
    with db.get_conn() as conn:
        orders = conn.execute(
            "select o.id, o.order_number, o.status, o.customer_note, o.edited_by_waiter, o.created_at, "
            "tb.table_number from orders o join tables tb on tb.id = o.table_id "
            "where o.restaurant_id = %s and (o.status = any(%s) or o.created_at > now() - %s::interval) "
            "order by o.created_at, o.order_number limit 300",
            (restaurant_id, list(ACTIVE), FINISHED_WINDOW),
        ).fetchall()
        items = conn.execute(
            "select order_id, dish_name, variant_label, quantity, price_at_order, item_note "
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
