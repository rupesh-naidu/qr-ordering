"""The menu as a guest is allowed to see it. One place, so the menu page and the AI
assistant can never disagree about what is on sale."""


def load_categories(conn, restaurant_id) -> list[dict]:
    """Dishes on sale right now, grouped by category in the owner's sheet order.

    Hidden dishes, hidden sizes and dishes with no visible size are left out.
    """
    dishes = conn.execute(
        "select id, name, category, description, tags, allergens, is_bestseller "
        "from dishes where restaurant_id=%s and is_available order by sort_order, name",
        (restaurant_id,),
    ).fetchall()
    variants = conn.execute(
        "select v.id, v.dish_id, v.label, v.price from dish_variants v "
        "join dishes d on d.id = v.dish_id "
        "where d.restaurant_id=%s and d.is_available and v.is_available order by v.price, v.label",
        (restaurant_id,),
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
    return [{"name": n, "dishes": ds} for n, ds in categories.items()]
