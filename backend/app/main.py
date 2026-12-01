from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware

from . import db
from .config import get_settings
from .routes import chat, guest_orders, menu, public, restaurants, staff_orders, tables

# Tables that must exist after running db/schema.sql. /health/db checks them
# so a wrong or half-applied schema is caught on day one.
EXPECTED_TABLES = {
    "restaurants",
    "restaurant_staff",
    "tables",
    "dishes",
    "dish_variants",
    "orders",
    "order_items",
    "order_item_edits",
    "order_events",
    "order_counters",
    "menu_uploads",
    "chat_logs",
}


@asynccontextmanager
async def lifespan(app: FastAPI):
    db.open_pool()
    yield
    db.close_pool()


app = FastAPI(title="QR Ordering API", version="0.1.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=get_settings().cors_origin_list,
    allow_methods=["*"],
    allow_headers=["*"],
)


app.include_router(restaurants.router)
app.include_router(menu.router)
app.include_router(tables.router)
app.include_router(public.router)
app.include_router(chat.router)
app.include_router(guest_orders.router)
app.include_router(staff_orders.router)


@app.get("/health")
def health():
    """Is the server up? Does not touch the database."""
    return {"status": "ok"}


@app.get("/health/db")
def health_db():
    """Can the server reach the database, and is the schema in place?"""
    try:
        with db.get_conn() as conn:
            version = conn.execute("select version() as v").fetchone()["v"]
            rows = conn.execute(
                "select table_name from information_schema.tables "
                "where table_schema = 'public'"
            ).fetchall()
            present = {r["table_name"] for r in rows}
            restaurants = (
                conn.execute("select count(*) as n from restaurants").fetchone()["n"]
                if "restaurants" in present
                else 0
            )
    except Exception as exc:  # connection refused, bad password, etc.
        raise HTTPException(
            status_code=503, detail=f"database not reachable: {type(exc).__name__}"
        )

    missing = sorted(EXPECTED_TABLES - present)
    return {
        "status": "ok" if not missing else "schema_incomplete",
        "database": version.split(",")[0],
        "restaurants": restaurants,
        "missing_tables": missing,
    }
