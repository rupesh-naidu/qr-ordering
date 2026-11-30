"""Reads the owner's Excel menu and checks it, with no database involved.

Everything here is plain Python so it can be tested on its own:

    parse_menu(file_bytes)      -> ParseResult  (dishes + friendly errors/warnings)
    plan_changes(dishes, rows)  -> what would change compared with the saved menu

One row in the sheet = one dish in one size. A dish with three sizes has three rows.
Prices are typed in rupees (249 or 249.50) and stored as whole paise (24900).
"""

from __future__ import annotations

import io
import re
from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation
from typing import Any

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

MAX_FILE_BYTES = 2 * 1024 * 1024
MAX_DATA_ROWS = 500
MAX_COLUMNS = 20
MAX_ERRORS = 40
MAX_PRICE_RUPEES = Decimal("100000")

# Column name (lower case, brackets removed) -> our field. Several spellings are accepted.
COLUMN_ALIASES: dict[str, list[str]] = {
    "category": ["category", "section", "course"],
    "dish": ["dish", "dish name", "item", "item name", "name"],
    "size": ["size", "variant", "portion"],
    "price": ["price", "rate", "cost", "amount"],
    "description": ["description", "details", "about"],
    "tags": ["tags", "tag", "diet"],
    "allergens": ["allergens", "allergen"],
    "bestseller": ["bestseller", "best seller", "popular"],
    "available": ["available", "availability", "in stock"],
}
TEMPLATE_HEADERS = [
    "Category", "Dish", "Size", "Price", "Description",
    "Tags", "Allergens", "Bestseller", "Available",
]
LABELS = {
    "category": "Category", "dish": "Dish", "size": "Size", "price": "Price",
    "description": "Description", "tags": "Tags", "allergens": "Allergens",
    "bestseller": "Bestseller", "available": "Available",
}
YES = {"yes", "y", "true", "1"}
NO = {"no", "n", "false", "0"}
NONE_WORDS = {"none", "nil", "no allergens", "no"}
UNKNOWN_WORDS = {"unknown", "?", "not sure", "n/a", "na"}


# ---------- result types ------------------------------------------------
@dataclass
class Issue:
    row: int | None  # spreadsheet row number, None for whole-file problems
    column: str | None
    message: str

    def as_dict(self) -> dict:
        return {"row": self.row, "column": self.column, "message": self.message}


@dataclass
class Variant:
    label: str | None
    price: int  # paise
    row: int


@dataclass
class Dish:
    name: str
    category: str
    description: str | None
    tags: list[str]
    allergens: list[str] | None  # None = unknown, [] = known to contain none
    is_bestseller: bool
    is_available: bool
    variants: list[Variant] = field(default_factory=list)


@dataclass
class ParseResult:
    dishes: list[Dish] = field(default_factory=list)
    errors: list[Issue] = field(default_factory=list)
    warnings: list[Issue] = field(default_factory=list)


class _TooManyErrors(Exception):
    pass


# ---------- small helpers -----------------------------------------------
def _clean_header(value: Any) -> str:
    text = re.sub(r"\(.*?\)", "", _text(value)).lower()
    return re.sub(r"\s+", " ", text).strip()


def _text(value: Any) -> str:
    """Cell value -> trimmed text. 12.0 becomes '12'."""
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    return re.sub(r"\s+", " ", str(value)).strip()


def _split_list(text: str) -> list[str]:
    seen: list[str] = []
    for part in re.split(r"[,;]", text):
        item = part.strip().lower()
        if item and item not in seen:
            seen.append(item)
    return seen


def _parse_price(value: Any) -> int:
    """Rupees (number or text like '₹1,299.50') -> paise. Raises ValueError with a friendly message."""
    if isinstance(value, bool):
        raise ValueError("Price must be a number like 249 or 249.50.")
    if value is None or _text(value) == "":
        raise ValueError("Price is missing.")
    raw = _text(value)
    cleaned = re.sub(r"(?i)(rs\.?|inr|₹)", "", raw).replace(",", "").strip()
    try:
        amount = Decimal(cleaned)
    except InvalidOperation:
        raise ValueError(f"'{raw}' is not a number. Use digits like 249 or 249.50.") from None
    if not amount.is_finite():
        raise ValueError(f"'{raw}' is not a valid price.")
    if amount < 0:
        raise ValueError("Price cannot be negative.")
    if amount > MAX_PRICE_RUPEES:
        raise ValueError(f"Price {raw} looks too high (the limit is {MAX_PRICE_RUPEES}).")
    paise = amount * 100
    if paise != paise.to_integral_value():
        raise ValueError(f"Price {raw} has more than two decimal places.")
    return int(paise)


def _parse_yes_no(text: str) -> bool | None:
    low = text.lower()
    if low == "":
        return None
    if low in YES:
        return True
    if low in NO:
        return False
    raise ValueError(f"'{text}' should be yes or no.")


def _parse_allergens(text: str) -> tuple[bool, list[str] | None]:
    """Returns (given, value). Blank = not given (unknown). 'none' = known to have none."""
    low = text.lower()
    if low == "":
        return False, None
    if low in UNKNOWN_WORDS:
        return True, None
    if low in NONE_WORDS:
        return True, []
    items = _split_list(text)
    if any(i in NONE_WORDS for i in items):
        raise ValueError("Allergens mixes 'none' with real allergens. Use one or the other.")
    return True, items


def _comparable(fld: str, value: Any) -> Any:
    """Make two cell values comparable (order of tags/allergens does not matter)."""
    if fld == "tags":
        return set(value)
    if fld == "allergens":
        return None if value[0] is None else set(value[0])
    return value


# ---------- the parser --------------------------------------------------
def parse_menu(data: bytes) -> ParseResult:
    result = ParseResult()

    def err(row: int | None, column: str | None, message: str) -> None:
        if len(result.errors) >= MAX_ERRORS:
            raise _TooManyErrors
        result.errors.append(Issue(row, column, message))

    try:
        _parse_into(data, result, err)
        result.errors.sort(key=lambda i: i.row or 0)  # top of the sheet first
    except _TooManyErrors:
        result.errors.append(
            Issue(None, None, f"Showing the first {MAX_ERRORS} problems only. Fix these and check again.")
        )
    return result


def _parse_into(data: bytes, result: ParseResult, err) -> None:
    if len(data) > MAX_FILE_BYTES:
        err(None, None, "That file is too large (the limit is 2 MB). Remove pictures and extra sheets.")
        return
    if not data[:2] == b"PK":
        err(None, None, "That does not look like an Excel .xlsx file. Open it in Excel and use Save As > .xlsx.")
        return

    try:
        wb = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
        ws = wb["Menu"] if "Menu" in wb.sheetnames else wb.worksheets[0]
        grid = list(
            ws.iter_rows(min_row=1, max_row=MAX_DATA_ROWS + 15, max_col=MAX_COLUMNS, values_only=True)
        )
        wb.close()
    except Exception:  # damaged, password protected, wrong type: all end up here
        err(None, None, "Could not open that file. Is it a damaged or password-protected workbook?")
        return

    # Find the header row (normally row 1) and the column of each field.
    columns: dict[str, int] = {}
    header_row = 0
    for idx, row in enumerate(grid[:10], start=1):
        found: dict[str, int] = {}
        for col, cell in enumerate(row):
            name = _clean_header(cell)
            for fld, aliases in COLUMN_ALIASES.items():
                if name in aliases and fld not in found:
                    found[fld] = col
        if "dish" in found and "price" in found:
            columns, header_row = found, idx
            break
    if not columns:
        err(None, None, "Could not find the 'Dish' and 'Price' columns in the first rows. "
                        "Start from the template so the column names match.")
        return

    data_rows = [(n, r) for n, r in enumerate(grid[header_row:], start=header_row + 1)]
    non_blank = [(n, r) for n, r in data_rows if any(_text(c) for c in r)]
    if len(non_blank) > MAX_DATA_ROWS:
        err(None, None, f"Too many rows ({len(non_blank)}). The limit is {MAX_DATA_ROWS} rows per upload.")
        return
    if not non_blank:
        err(None, None, "The menu sheet has no dishes in it.")
        return

    def cell(row: tuple, fld: str) -> Any:
        i = columns.get(fld)
        return row[i] if i is not None and i < len(row) else None

    # dish key (lower name) -> accumulated state
    dishes: dict[str, dict] = {}
    for rown, row in non_blank:
        name = _text(cell(row, "dish"))
        if not name:
            err(rown, "Dish", "Dish name is missing.")
            continue
        if len(name) > 80:
            err(rown, "Dish", "Dish name is longer than 80 characters.")
            continue

        label = _text(cell(row, "size")) or None
        if label and len(label) > 30:
            err(rown, "Size", "Size is longer than 30 characters.")
            continue

        try:
            price = _parse_price(cell(row, "price"))
        except ValueError as exc:
            err(rown, "Price", str(exc))
            continue
        if price == 0:
            result.warnings.append(Issue(rown, "Price", f"'{name}' has a price of 0. Is that intended?"))

        # dish-level values from this row (None means "left blank")
        fields: dict[str, Any] = {}
        bad = False

        category = _text(cell(row, "category"))
        if len(category) > 40:
            err(rown, "Category", "Category is longer than 40 characters.")
            bad = True
        fields["category"] = category or None

        description = _text(cell(row, "description"))
        if len(description) > 300:
            err(rown, "Description", "Description is longer than 300 characters.")
            bad = True
        fields["description"] = description or None

        tags = _split_list(_text(cell(row, "tags")))
        if len(tags) > 10 or any(len(t) > 20 for t in tags):
            err(rown, "Tags", "Use at most 10 tags, each under 20 characters (for example: vegetarian, spicy).")
            bad = True
        fields["tags"] = tags or None

        try:
            given, allergens = _parse_allergens(_text(cell(row, "allergens")))
            if allergens is not None and (len(allergens) > 15 or any(len(a) > 30 for a in allergens)):
                raise ValueError("Allergens list is too long.")
        except ValueError as exc:
            err(rown, "Allergens", str(exc))
            bad = True
            given, allergens = False, None
        fields["allergens"] = (allergens,) if given else None  # wrapped so [] and None differ from "blank"

        for fld in ("bestseller", "available"):
            try:
                fields[fld] = _parse_yes_no(_text(cell(row, fld)))
            except ValueError as exc:
                err(rown, LABELS[fld], str(exc))
                bad = True
        if bad:
            continue

        key = name.lower()
        state = dishes.get(key)
        if state is None:
            dishes[key] = {"name": name, "first_row": rown, "values": fields, "variants": [(label, price, rown)]}
            continue

        # A later row of the same dish: blank cells are fine, different values are not.
        for fld, value in fields.items():
            if value is None:
                continue
            current = state["values"].get(fld)
            if current is None:
                state["values"][fld] = value
            elif _comparable(fld, current) != _comparable(fld, value):
                shown = "allergens" if fld == "allergens" else LABELS[fld].lower()
                err(rown, LABELS[fld],
                    f"'{name}' has a different {shown} here than on row {state['first_row']}. "
                    "Use the same value on every row of a dish, or leave it blank.")
        state["variants"].append((label, price, rown))

    # Sizes: every (dish, size) once; several rows need names for every size.
    for state in dishes.values():
        seen: dict[str, int] = {}
        labels = [v[0] for v in state["variants"]]
        for label, _price, rown in state["variants"]:
            marker = (label or "").lower()
            if marker in seen:
                what = f"size '{label}'" if label else "no size"
                err(rown, "Size", f"'{state['name']}' appears twice with {what} (also row {seen[marker]}).")
            else:
                seen[marker] = rown
        if len(labels) > 1 and any(lbl is None for lbl in labels):
            blank_row = next(r for lbl, _p, r in state["variants"] if lbl is None)
            err(blank_row, "Size", f"'{state['name']}' has several rows, so every row needs a size (for example Small, Large).")

    if result.errors:
        return

    for state in dishes.values():
        vals = state["values"]
        allergens = vals["allergens"][0] if vals.get("allergens") is not None else None
        result.dishes.append(
            Dish(
                name=state["name"],
                category=vals.get("category") or "Other",
                description=vals.get("description"),
                tags=vals.get("tags") or [],
                allergens=allergens,
                is_bestseller=bool(vals.get("bestseller")),
                is_available=True if vals.get("available") is None else vals["available"],
                variants=[Variant(lbl, price, rown) for lbl, price, rown in state["variants"]],
            )
        )


# ---------- compare with the saved menu ---------------------------------
def _same_text_list(a: list[str] | None, b: list[str] | None) -> bool:
    if a is None or b is None:
        return a is b
    return sorted(a) == sorted(b)


def plan_changes(dishes: list[Dish], existing: dict[str, dict]) -> dict:
    """Compare the parsed file with what is saved.

    existing: lower-case dish name -> {id, name, category, description, tags, allergens,
              is_bestseller, is_available, variants: {lower label or '': {id, label, price, is_available}}}
    """
    items: list[dict] = []
    in_file: set[str] = set()

    for dish in dishes:
        key = dish.name.lower()
        in_file.add(key)
        old = existing.get(key)
        if old is None:
            items.append({"name": dish.name, "status": "new", "changes": [], "sizes": len(dish.variants)})
            continue

        changes: list[str] = []
        if old["name"] != dish.name:
            changes.append(f"name now written '{dish.name}'")
        if old["category"] != dish.category:
            changes.append(f"category {old['category']} → {dish.category}")
        if (old["description"] or None) != dish.description:
            changes.append("description changed")
        if not _same_text_list(old["tags"], dish.tags):
            changes.append("tags changed")
        if not _same_text_list(old["allergens"], dish.allergens):
            changes.append("allergens changed")
        if old["is_bestseller"] != dish.is_bestseller:
            changes.append("bestseller flag changed")
        if old["is_available"] != dish.is_available:
            changes.append("now available" if dish.is_available else "now hidden")

        new_labels = set()
        for v in dish.variants:
            marker = (v.label or "").lower()
            new_labels.add(marker)
            size = v.label or "price"
            prev = old["variants"].get(marker)
            if prev is None:
                changes.append(f"new size {v.label}" if v.label else "new price")
            elif prev["price"] != v.price or not prev["is_available"]:
                if prev["price"] != v.price:
                    changes.append(f"{size}: {prev['price'] / 100:g} → {v.price / 100:g}")
                else:
                    changes.append(f"{size}: available again")
        for marker, prev in old["variants"].items():
            if marker not in new_labels and prev["is_available"]:
                changes.append(f"size {prev['label'] or 'default'} removed (hidden)")

        items.append({"name": dish.name, "status": "changed" if changes else "same", "changes": changes, "sizes": len(dish.variants)})

    hidden = sorted(o["name"] for k, o in existing.items() if k not in in_file and o["is_available"])
    counts = {s: sum(1 for i in items if i["status"] == s) for s in ("new", "changed", "same")}
    return {"dishes": items, "hidden": hidden, "summary": {**counts, "hidden": len(hidden), "total": len(items)}}


# ---------- the blank template -----------------------------------------
def build_template() -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "Menu"
    ws.append(TEMPLATE_HEADERS)
    for i, width in enumerate([16, 26, 12, 10, 40, 22, 22, 12, 11], start=1):
        ws.column_dimensions[get_column_letter(i)].width = width
    for c in ws[1]:
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = PatternFill("solid", fgColor="1F2937")
        c.alignment = Alignment(vertical="center")
    ws.freeze_panes = "A2"

    guide = wb.create_sheet("How to fill")
    lines = [
        ["How to fill the Menu sheet"],
        [""],
        ["One row per dish AND size. A dish with 3 sizes takes 3 rows."],
        ["Dish and Price are required. Everything else is optional."],
        ["Price is in rupees, for example 249 or 249.50. No symbols needed."],
        ["Size: leave blank if the dish has just one price. Otherwise name every size (Half, Full)."],
        ["Tags: separate with commas, for example vegetarian, spicy."],
        ["Allergens: leave BLANK if you are not sure (the bot will tell guests to ask staff)."],
        ["            write none if the dish truly has no common allergens."],
        ["            otherwise list them, for example nuts, dairy, gluten."],
        ["Bestseller and Available: yes or no. Blank means no / yes."],
        ["Upload again any time. Dishes missing from the sheet are hidden, not deleted."],
        [""],
        ["Example rows"],
    ]
    for line in lines:
        guide.append(line)
    guide.append(TEMPLATE_HEADERS)
    for row in [
        ["Biryani", "Chicken Biryani", "Half", 180, "Dum-cooked basmati rice", "spicy", "dairy", "yes", "yes"],
        ["Biryani", "Chicken Biryani", "Full", 320, "", "", "", "", ""],
        ["Starters", "Paneer Tikka", "", 240, "Char-grilled cottage cheese", "vegetarian", "none", "no", "yes"],
    ]:
        guide.append(row)
    guide["A1"].font = Font(bold=True, size=14)
    guide["A14"].font = Font(bold=True)
    guide.column_dimensions["A"].width = 16
    for c in guide[15]:
        c.font = Font(bold=True)

    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()
