"""Menu: download the Excel template, preview an upload, apply it, read the saved menu.

Only the restaurant's owner can use these. The restaurant always comes from the
web address (/restaurants/{restaurant_id}/...), never from the uploaded file.
"""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, File, HTTPException, Response, UploadFile
from psycopg.types.json import Jsonb

from .. import db, menu_import
from ..auth import Membership, require_role

router = APIRouter()
OwnerOnly = Annotated[Membership, Depends(require_role("owner"))]

XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _read_upload(file: UploadFile) -> bytes:
    data = file.file.read(menu_import.MAX_FILE_BYTES + 1)
    if not data:
        raise HTTPException(400, "The file is empty.")
    return data


def _load_existing(conn, restaurant_id: UUID) -> dict[str, dict]:
    """The saved menu, keyed by lower-case dish name."""
    dishes = conn.execute(
        "select id, name, category, description, tags, allergens, is_bestseller, is_available, sort_order "
        "from dishes where restaurant_id = %s order by sort_order, name",
        (restaurant_id,),
    ).fetchall()
    variants = conn.execute(
        "select v.id, v.dish_id, v.label, v.price, v.is_available "
        "from dish_variants v join dishes d on d.id = v.dish_id where d.restaurant_id = %s",
        (restaurant_id,),
    ).fetchall()
    by_dish: dict = {}
    for v in variants:
        by_dish.setdefault(v["dish_id"], {})[(v["label"] or "").lower()] = v
    existing: dict[str, dict] = {}
    for d in dishes:
        existing.setdefault(d["name"].lower(), {**d, "variants": by_dish.get(d["id"], {})})
    return existing


def _report(parsed: menu_import.ParseResult, plan: dict | None) -> dict:
    return {
        "ok": not parsed.errors,
        "errors": [i.as_dict() for i in parsed.errors],
        "warnings": [i.as_dict() for i in parsed.warnings],
        "plan": plan,
    }


# ---------- template (no login needed; it is just a blank sheet) -------
@router.get("/menu-template.xlsx")
def download_template():
    return Response(
        menu_import.build_template(),
        media_type=XLSX,
        headers={"Content-Disposition": 'attachment; filename="menu-template.xlsx"'},
    )


# ---------- preview: check the file, change nothing ---------------------
@router.post("/restaurants/{restaurant_id}/menu/preview")
def preview_menu(restaurant_id: UUID, owner: OwnerOnly, file: Annotated[UploadFile, File()]):
    parsed = menu_import.parse_menu(_read_upload(file))
    if parsed.errors:
        return _report(parsed, None)
    with db.get_conn() as conn:
        plan = menu_import.plan_changes(parsed.dishes, _load_existing(conn, restaurant_id))
    return _report(parsed, plan)


# ---------- apply: check again, then save everything or nothing --------
@router.post("/restaurants/{restaurant_id}/menu/import")
def import_menu(restaurant_id: UUID, owner: OwnerOnly, file: Annotated[UploadFile, File()]):
    parsed = menu_import.parse_menu(_read_upload(file))  # never trust an earlier preview
    if parsed.errors:
        raise HTTPException(400, "The file has problems. Check it again and fix them first.")

    with db.get_conn() as conn:  # one transaction: any failure rolls everything back
        # Two uploads at the same moment would otherwise race each other.
        conn.execute("select pg_advisory_xact_lock(hashtext(%s))", (f"menu:{restaurant_id}",))
        existing = _load_existing(conn, restaurant_id)
        plan = menu_import.plan_changes(parsed.dishes, existing)
        status = {item["name"]: item["status"] for item in plan["dishes"]}

        for position, dish in enumerate(parsed.dishes, start=1):
            state = status[dish.name]
            old = existing.get(dish.name.lower())
            if state == "same":
                if old["sort_order"] != position:  # only the sheet order moved
                    conn.execute("update dishes set sort_order=%s where id=%s", (position, old["id"]))
                continue
            if old is None:
                dish_id = conn.execute(
                    "insert into dishes (restaurant_id, name, category, description, tags, allergens, "
                    "is_bestseller, is_available, sort_order) values (%s,%s,%s,%s,%s,%s,%s,%s,%s) returning id",
                    (restaurant_id, dish.name, dish.category, dish.description, dish.tags,
                     dish.allergens, dish.is_bestseller, dish.is_available, position),
                ).fetchone()["id"]
                old_variants: dict = {}
            else:
                dish_id = old["id"]
                old_variants = old["variants"]
                conn.execute(
                    "update dishes set name=%s, category=%s, description=%s, tags=%s, allergens=%s, "
                    "is_bestseller=%s, is_available=%s, sort_order=%s where id=%s and restaurant_id=%s",
                    (dish.name, dish.category, dish.description, dish.tags, dish.allergens,
                     dish.is_bestseller, dish.is_available, position, dish_id, restaurant_id),
                )

            wanted = set()
            for v in dish.variants:
                marker = (v.label or "").lower()
                wanted.add(marker)
                prev = old_variants.get(marker)
                if prev is None:
                    conn.execute(
                        "insert into dish_variants (dish_id, label, price, is_available) values (%s,%s,%s,true)",
                        (dish_id, v.label, v.price),
                    )
                else:
                    conn.execute(
                        "update dish_variants set label=%s, price=%s, is_available=true where id=%s",
                        (v.label, v.price, prev["id"]),
                    )
            for marker, prev in old_variants.items():
                if marker not in wanted and prev["is_available"]:
                    conn.execute("update dish_variants set is_available=false where id=%s", (prev["id"],))

        for name in plan["hidden"]:
            conn.execute(
                "update dishes set is_available=false where restaurant_id=%s and lower(name)=lower(%s)",
                (restaurant_id, name),
            )

        conn.execute(
            "insert into menu_uploads (restaurant_id, file_path, status, error_report) values (%s,%s,'applied',%s)",
            (restaurant_id, (file.filename or "menu.xlsx")[:200], Jsonb(plan["summary"])),
        )
    return {"applied": True, "summary": plan["summary"]}


# ---------- the saved menu ----------------------------------------------
@router.get("/restaurants/{restaurant_id}/menu")
def get_menu(restaurant_id: UUID, owner: OwnerOnly):
    with db.get_conn() as conn:
        currency = conn.execute(
            "select currency from restaurants where id=%s", (restaurant_id,)
        ).fetchone()["currency"]
        dishes = conn.execute(
            "select id, name, category, description, tags, allergens, is_bestseller, is_available "
            "from dishes where restaurant_id=%s order by sort_order, name",
            (restaurant_id,),
        ).fetchall()
        variants = conn.execute(
            "select v.dish_id, v.label, v.price, v.is_available from dish_variants v "
            "join dishes d on d.id = v.dish_id where d.restaurant_id=%s order by v.price, v.label",
            (restaurant_id,),
        ).fetchall()
    by_dish: dict = {}
    for v in variants:
        by_dish.setdefault(v["dish_id"], []).append(
            {"label": v["label"], "price": v["price"], "is_available": v["is_available"]}
        )
    return {
        "currency": currency,
        "dishes": [
            {**{k: d[k] for k in ("name", "category", "description", "tags", "allergens", "is_bestseller", "is_available")},
             "id": str(d["id"]),
             "variants": by_dish.get(d["id"], [])}
            for d in dishes
        ],
    }
