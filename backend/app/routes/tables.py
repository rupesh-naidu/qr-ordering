"""Owner tools for table QR codes.

Each table has a secret token. The QR code opens /r/<slug>?table=N&t=<token>.
The token stops someone from ordering for a table they are not sitting at.
If a token leaks (a photo of the QR posted online), regenerate it.
"""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from .. import db
from ..auth import Membership, require_role

router = APIRouter()
OwnerOnly = Annotated[Membership, Depends(require_role("owner"))]
MAX_TABLES = 100


class TablesIn(BaseModel):
    count: int = Field(ge=1, le=MAX_TABLES)


def _list(conn, restaurant_id: UUID, slug: str) -> list[dict]:
    rows = conn.execute(
        "select table_number, qr_secret from tables where restaurant_id=%s order by table_number",
        (restaurant_id,),
    ).fetchall()
    return [
        {
            "table_number": r["table_number"],
            "token": r["qr_secret"],
            "path": f"/r/{slug}?table={r['table_number']}&t={r['qr_secret']}",
        }
        for r in rows
    ]


@router.get("/restaurants/{restaurant_id}/tables")
def list_tables(restaurant_id: UUID, owner: OwnerOnly):
    with db.get_conn() as conn:
        return _list(conn, restaurant_id, owner.slug)


@router.put("/restaurants/{restaurant_id}/tables")
def set_table_count(restaurant_id: UUID, body: TablesIn, owner: OwnerOnly):
    """Make sure tables 1..count exist. Never deletes a table, never changes an existing token."""
    with db.get_conn() as conn:
        conn.execute(
            "insert into tables (restaurant_id, table_number) "
            "select %s, n from generate_series(1, %s) n on conflict (restaurant_id, table_number) do nothing",
            (restaurant_id, body.count),
        )
        return _list(conn, restaurant_id, owner.slug)


@router.post("/restaurants/{restaurant_id}/tables/{table_number}/regenerate")
def regenerate_token(restaurant_id: UUID, table_number: int, owner: OwnerOnly):
    with db.get_conn() as conn:
        row = conn.execute(
            "update tables set qr_secret = replace(gen_random_uuid()::text, '-', '') "
            "where restaurant_id=%s and table_number=%s returning table_number",
            (restaurant_id, table_number),
        ).fetchone()
        if row is None:
            raise HTTPException(404, "That table does not exist.")
        return _list(conn, restaurant_id, owner.slug)
