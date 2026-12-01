"""The guest's menu assistant. No login: the table's QR token is the key, like ordering.

Day 9 is read-only: the assistant answers questions about the menu and nothing else.
It has no tools, so the worst a confused or manipulated model can do is say something
wrong. That is why allergen answers are pinned to the menu text in bot.py.
"""

import logging
import secrets
import time
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Path
from pydantic import BaseModel, ConfigDict, Field, field_validator

from .. import bot, db
from ..guest_menu import load_categories
from ..llm import LLMError, get_adapter
from .public import NOT_VALID

router = APIRouter()
log = logging.getLogger("menu-bot")

PER_SESSION = (15, 10)       # at most 15 questions per 10 minutes from one browser tab
PER_RESTAURANT = (300, 60)   # and 300 per hour for the whole restaurant (protects the free AI quota)
MAX_REPLY_CHARS = 1500

OFF = "The menu assistant is not switched on yet. Please browse the menu or ask a member of staff."
TOO_FAST = "You're asking quite quickly. Please wait a few minutes, or ask a member of staff."
BUSY = "The assistant is very busy right now. Please browse the menu or ask a member of staff."
TROUBLE = "The assistant is having trouble right now. You can still browse the menu or ask a member of staff."
EMPTY = "Sorry, I couldn't come up with an answer. Please ask a member of staff."


class Turn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: Literal["user", "assistant"]  # "system" is not accepted, so the guest cannot add rules
    content: str = Field(min_length=1, max_length=1000)


class ChatIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    table: int = Field(ge=1, le=1000)
    token: str = Field(min_length=8, max_length=64)
    session_id: str = Field(pattern=r"^[A-Za-z0-9_-]{8,64}$")
    message: str = Field(min_length=1, max_length=500)
    history: list[Turn] = Field(default_factory=list, max_length=20)

    @field_validator("message")
    @classmethod
    def _tidy(cls, v: str) -> str:
        v = " ".join(v.split())
        if not v:
            raise ValueError("empty message")
        return v


@router.post("/public/restaurants/{slug}/chat")
def chat(
    slug: Annotated[str, Path(min_length=3, max_length=40, pattern=r"^[a-z0-9]+(-[a-z0-9]+)*$")],
    body: ChatIn,
):
    with db.get_conn() as conn:
        row = conn.execute(
            "select r.id, r.name, tb.qr_secret from restaurants r "
            "join tables tb on tb.restaurant_id = r.id where r.slug=%s and tb.table_number=%s",
            (slug, body.table),
        ).fetchone()
        if row is None or not secrets.compare_digest(row["qr_secret"].encode(), body.token.encode()):
            raise HTTPException(404, NOT_VALID)

        adapter = get_adapter()
        if adapter is None:
            raise HTTPException(503, OFF)

        recent = conn.execute(
            "select count(*) filter (where session_id = %s and created_at > now() - make_interval(mins => %s)) as mine, "
            "count(*) filter (where created_at > now() - make_interval(mins => %s)) as everyone "
            "from chat_logs where restaurant_id = %s and created_at > now() - interval '1 hour'",
            (body.session_id, PER_SESSION[1], PER_RESTAURANT[1], row["id"]),
        ).fetchone()
        if recent["mine"] >= PER_SESSION[0]:
            raise HTTPException(429, TOO_FAST)
        if recent["everyone"] >= PER_RESTAURANT[0]:
            raise HTTPException(429, BUSY)

        system = bot.build_system_prompt(row["name"], load_categories(conn, row["id"]))
    # The database connection is back in the pool before we wait for the AI.

    messages = bot.build_messages([t.model_dump() for t in body.history], body.message)
    started = time.monotonic()
    reply, failed = None, False
    try:
        reply = adapter.complete(system, messages)
        text = reply.text[:MAX_REPLY_CHARS] or EMPTY
    except LLMError as exc:
        failed, text = True, TROUBLE
        log.warning("menu bot: %s %s failed: %s", adapter.provider, adapter.model, exc)

    # Failed attempts are logged too, so they also count toward the limits above.
    with db.get_conn() as conn:
        conn.execute(
            "insert into chat_logs (restaurant_id, session_id, provider, model, message, response, "
            "latency_ms, tokens_in, tokens_out) values (%s,%s,%s,%s,%s,%s,%s,%s,%s)",
            (
                row["id"], body.session_id, adapter.provider, adapter.model, body.message,
                None if failed else text, int((time.monotonic() - started) * 1000),
                reply.tokens_in if reply else None, reply.tokens_out if reply else None,
            ),
        )
    if failed:
        raise HTTPException(502, TROUBLE)
    return {"reply": text}
