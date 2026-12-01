"""Inventory, recipe matching, and confirmed kitchen transactions."""
from __future__ import annotations

import csv
import hashlib
import io
import json
import os
import re
import sqlite3
import unicodedata
from contextlib import contextmanager
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from pathlib import Path
from uuid import uuid4

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
RECIPES = json.loads((DATA / "recipes.json").read_text(encoding="utf-8"))
INGREDIENTS = json.loads((DATA / "ingredients.json").read_text(encoding="utf-8"))
LOCATIONS = ("冷藏", "冷凍", "常溫")
SCALE = 1000


class KitchenError(ValueError):
    """An action that the user can correct."""


def clean(value: object) -> str:
    return unicodedata.normalize("NFKC", str(value or "")).strip()


ALIASES = {
    clean(alias).casefold(): name
    for name, item in INGREDIENTS.items()
    for alias in [name, *item["aliases"]]
}
UNIT_MAP = {
    "g": ("g", 1), "公克": ("g", 1), "克": ("g", 1),
    "kg": ("g", 1000), "公斤": ("g", 1000),
    "ml": ("mL", 1), "毫升": ("mL", 1),
    "l": ("mL", 1000), "公升": ("mL", 1000),
    "顆": ("顆", 1), "個": ("顆", 1), "pieces": ("顆", 1),
}


def amount(value: object, multiple: int = 1) -> int:
    try:
        number = Decimal(str(value)) * multiple
        if number.is_finite() and 0.001 <= number <= 100_000:
            return int((number * SCALE).quantize(Decimal(1), rounding=ROUND_HALF_UP))
    except (InvalidOperation, ValueError, OverflowError):
        pass
    raise KitchenError("數量需要是大於零且可換算的數字。")


def public_amount(number: int) -> int | float:
    return number // SCALE if number % SCALE == 0 else number / SCALE


def display_amount(number: int, unit: str) -> str:
    return f"{public_amount(number):g} {unit}"


def ingredient(value: object) -> str:
    name = clean(value)
    if not name or len(name) > 35 or re.search(r"[\x00-\x1f\x7f<>]", name):
        raise KitchenError("請填寫 1–35 字的正常食材名稱。")
    return ALIASES.get(name.casefold(), name)


def normalize_row(raw: dict) -> dict:
    if not isinstance(raw, dict):
        raise KitchenError("每列需要提供食材、數量與單位。")
    name = ingredient(raw.get("name"))
    entry = UNIT_MAP.get(clean(raw.get("unit")).casefold())
    if not entry:
        raise KitchenError(f"{name}：請確認包裝數量，再填 g、kg、mL、L 或顆。")
    unit, multiplier = entry
    expected_unit = INGREDIENTS.get(name, {}).get("unit")
    if expected_unit and expected_unit != unit:
        raise KitchenError(f"{name}：請填寫可換算成 {expected_unit} 的數量。")
    expires = clean(raw.get("expiry"))
    if expires:
        try:
            expires = date.fromisoformat(expires).isoformat()
        except ValueError as error:
            raise KitchenError(f"{name}：日期格式為 YYYY-MM-DD。") from error
    location = clean(raw.get("location")) or "冷藏"
    if location not in LOCATIONS:
        raise KitchenError("存放位置請選擇冷藏、冷凍或常溫。")
    return {"name": name, "units": amount(raw.get("quantity"), multiplier),
            "unit": unit, "expiry": expires or None, "location": location}


CSV_NAMES = {
    "食材": "name", "數量": "quantity", "單位": "unit",
    "有效日期": "expiry", "位置": "location",
}


def rows_from_csv(data: bytes) -> list[dict]:
    if not data or len(data) > 262_144:
        raise KitchenError("請提供 256 KB 以內的食材 CSV。")
    try:
        reader = csv.DictReader(io.StringIO(data.decode("utf-8-sig")))
        raw_rows = [
            {CSV_NAMES.get(clean(k), clean(k).lower()): clean(v) for k, v in raw.items() if k}
            for raw in reader if any(raw.values())
        ]
    except (UnicodeError, csv.Error) as error:
        raise KitchenError("請使用 UTF-8 CSV，包含食材、數量、單位欄。") from error
    if not 1 <= len(raw_rows) <= 25:
        raise KitchenError("每次可匯入 1–25 筆食材。")
    for row in raw_rows:
        if not {"name", "quantity", "unit"} <= row.keys():
            raise KitchenError("CSV 欄位要包含食材、數量、單位。")
        normalize_row(row)
    return raw_rows


def receipt_hash(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def demo_receipt() -> dict:
    blob = (DATA / "demo_receipt.csv").read_bytes()
    return {"rows": rows_from_csv(blob), "fingerprint": receipt_hash(blob),
            "source": "示範收據", "preview_id": uuid4().hex}


def today_local() -> date:
    return date.today()


SCHEMA = """
CREATE TABLE IF NOT EXISTS lots(
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK(quantity >= 0),
    unit TEXT NOT NULL,
    expiry TEXT,
    location TEXT NOT NULL,
    source TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS journal(
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    detail TEXT NOT NULL,
    fingerprint TEXT UNIQUE,
    time TEXT NOT NULL,
    undone INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS used_lots(
    event TEXT NOT NULL REFERENCES journal(id),
    lot INTEGER NOT NULL REFERENCES lots(id),
    quantity INTEGER NOT NULL CHECK(quantity > 0),
    PRIMARY KEY(event, lot)
);
CREATE TABLE IF NOT EXISTS kitchen_meta(
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"""


def db_path() -> Path:
    return Path(os.environ.get("PANTRY_DB", ROOT / "instance" / "kitchen.sqlite3")).resolve()


def timestamp() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


class Kitchen:
    def __init__(self, database: Path | str | None = None):
        self.path = Path(database or db_path())
        self.path.parent.mkdir(parents=True, exist_ok=True)

    @contextmanager
    def connect(self, write: bool = False):
        connection = sqlite3.connect(self.path, timeout=7)
        connection.row_factory = sqlite3.Row
        try:
            connection.execute("PRAGMA foreign_keys=ON")
            connection.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            yield connection
            connection.commit()
        except BaseException:
            connection.rollback()
            raise
        finally:
            connection.close()

    def setup(self, *, seed: bool = False, today: date | None = None) -> None:
        connection = sqlite3.connect(self.path, timeout=7)
        try:
            connection.executescript(SCHEMA)
        finally:
            connection.close()
        if seed:
            today = today or today_local()
            with self.connect(write=True) as conn:
                if conn.execute("SELECT 1 FROM kitchen_meta WHERE key='seeded'").fetchone():
                    return
                initial = [
                    ("豆腐", 120, 1, "冷藏"), ("豆腐", 200, -1, "冷藏"),
                    ("雞蛋", 3, 6, "冷藏"), ("青蔥", 30, 2, "冷藏"),
                    ("紅蘿蔔", 150, 6, "冷藏"), ("白飯", 360, 1, "冷藏"),
                    ("雞胸肉", 180, 9, "冷凍"), ("醬油", 60, None, "常溫"),
                    ("食用油", 62, None, "常溫"),
                ]
                conn.executemany(
                    "INSERT INTO lots(name,quantity,unit,expiry,location,source) VALUES(?,?,?,?,?,?)",
                    [(name, qty * SCALE, INGREDIENTS[name]["unit"],
                      (today + timedelta(days=offset)).isoformat() if offset is not None else None,
                      location, "示範庫存") for name, qty, offset, location in initial],
                )
                conn.execute("INSERT INTO kitchen_meta VALUES('seeded','1')")

    @staticmethod
    def _lots(connection: sqlite3.Connection) -> list[dict]:
        return [dict(row) for row in connection.execute(
            "SELECT * FROM lots WHERE quantity > 0 ORDER BY expiry IS NULL, expiry, name, id"
        )]

    def state(self, today: date | None = None) -> dict:
        today = today or today_local()
        with self.connect() as conn:
            lots = self._lots(conn)
            history = [dict(row) for row in conn.execute(
                "SELECT id,kind,detail,time,undone FROM journal ORDER BY rowid DESC LIMIT 12"
            )]
            excludes = conn.execute("SELECT value FROM kitchen_meta WHERE key='excludes'").fetchone()
        return {
            "today": today.isoformat(),
            "lots": [{**lot, "quantity": public_amount(lot["quantity"]),
                      "days": (date.fromisoformat(lot["expiry"]) - today).days if lot["expiry"] else None}
                     for lot in lots],
            "history": [{**entry, "detail": json.loads(entry["detail"])} for entry in history],
            "excludes": json.loads(excludes["value"]) if excludes else [],
        }

    def snapshot(self) -> list[dict]:
        with self.connect() as conn:
            return self._lots(conn)

    @staticmethod
    def _save_event(connection, action_id: str, kind: str, detail: dict, fingerprint=None):
        connection.execute(
            "INSERT INTO journal(id,kind,detail,fingerprint,time) VALUES(?,?,?,?,?)",
            (action_id, kind, json.dumps(detail, ensure_ascii=False), fingerprint, timestamp()),
        )

    @staticmethod
    def _existing(connection, action_id: str, kind: str) -> dict | None:
        event = connection.execute("SELECT * FROM journal WHERE id=?", (action_id,)).fetchone()
        if not event:
            return None
        if event["kind"] != kind:
            raise KitchenError("此操作代碼已使用，請重新開啟操作。")
        return {"id": action_id, "replayed": True, **json.loads(event["detail"])}

    def add(self, rows: list[dict], *, action_id: str, fingerprint: str | None = None) -> dict:
        if not isinstance(rows, list) or not 1 <= len(rows) <= 25:
            raise KitchenError("請確認至少一筆、最多 25 筆食材。")
        parsed = [normalize_row(row) for row in rows]
        if fingerprint and not re.fullmatch(r"[0-9a-f]{64}", fingerprint):
            raise KitchenError("匯入檔案的識別碼無效，請重新匯入。")
        with self.connect(write=True) as conn:
            if existing := self._existing(conn, action_id, "add"):
                return existing
            if fingerprint and conn.execute("SELECT 1 FROM journal WHERE fingerprint=?",
                                            (fingerprint,)).fetchone():
                raise KitchenError("這張收據或清單已入庫。請檢查最近的庫存紀錄。")
            conn.executemany(
                "INSERT INTO lots(name,quantity,unit,expiry,location,source) VALUES(?,?,?,?,?,?)",
                [(row["name"], row["units"], row["unit"], row["expiry"], row["location"],
                  "收據匯入" if fingerprint else "手動登記") for row in parsed],
            )
            detail = {"title": "入庫 " + "、".join(row["name"] for row in parsed),
                      "items": [{"name": row["name"], "quantity": public_amount(row["units"]),
                                 "unit": row["unit"]} for row in parsed]}
            self._save_event(conn, action_id, "add", detail, fingerprint)
        return {"id": action_id, **detail}

    def save_excludes(self, values: list[str]) -> list[str]:
        exclusions = parse_excludes(values)
        with self.connect(write=True) as conn:
            conn.execute("INSERT INTO kitchen_meta VALUES ('excludes', ?) "
                         "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                         (json.dumps(exclusions, ensure_ascii=False),))
        return exclusions

    def plan(self, request: dict, today: date | None = None) -> dict:
        today = today or today_local()
        options = plan_options(request)
        return plan_menus(self.snapshot(), options, today, RECIPES)

    def cook(self, recipe_id: str, request: dict, *, action_id: str,
             today: date | None = None) -> dict:
        today = today or today_local()
        options = plan_options(request)
        recipe = next((item for item in RECIPES if item["id"] == recipe_id), None)
        if not recipe:
            raise KitchenError("請選擇專題食譜庫中的一道菜。")
        if set(recipe["ingredients"]).intersection(options["excludes"]):
            raise KitchenError("這道菜有你排除的食材，請重新找晚餐。")
        with self.connect(write=True) as conn:
            if existing := self._existing(conn, action_id, "cook"):
                return existing
            match = match_recipe(recipe, self._lots(conn), options["servings"], today)
            if match["missing"]:
                names = "、".join(item["name"] for item in match["missing"])
                raise KitchenError(f"目前庫存不足：{names}。補齊後再確認煮完。")
            detail = {"title": "煮完 " + recipe["name"], "recipe": recipe["name"],
                      "portions": options["servings"], "items": match["needed"],
                      "lots": match["allocated"]}
            self._save_event(conn, action_id, "cook", detail)
            for used in match["allocated"]:
                conn.execute("UPDATE lots SET quantity=quantity-? WHERE id=?",
                             (used["units"], used["lot_id"]))
                conn.execute("INSERT INTO used_lots VALUES (?,?,?)",
                             (action_id, used["lot_id"], used["units"]))
        return {"id": action_id, **detail}

    def undo_cook(self, event_id: str, *, action_id: str) -> dict:
        with self.connect(write=True) as conn:
            if existing := self._existing(conn, action_id, "undo"):
                return existing
            event = conn.execute("SELECT * FROM journal WHERE id=? AND kind='cook'",
                                 (event_id,)).fetchone()
            if not event or event["undone"]:
                raise KitchenError("這筆烹煮紀錄已撤銷或不存在。")
            restored = list(conn.execute("SELECT lot,quantity FROM used_lots WHERE event=?",
                                         (event_id,)))
            conn.executemany("UPDATE lots SET quantity=quantity+? WHERE id=?",
                             [(row["quantity"], row["lot"]) for row in restored])
            conn.execute("UPDATE journal SET undone=1 WHERE id=?", (event_id,))
            detail = {"title": "撤銷 " + json.loads(event["detail"])["title"], "target": event_id}
            self._save_event(conn, action_id, "undo", detail)
        return {"id": action_id, **detail}


def parse_excludes(values: list[str] | str) -> list[str]:
    if isinstance(values, str):
        values = re.split(r"[，、,；;]", values)
    if not isinstance(values, list) or len(values) > 12:
        raise KitchenError("最多可排除 12 種食材。")
    return list(dict.fromkeys(ingredient(value) for value in values if clean(value)))


def plan_options(request: dict) -> dict:
    try:
        servings = int(str(request.get("servings", 2)))
        max_buy = int(str(request.get("max_buy", 1)))
    except (TypeError, ValueError) as error:
        raise KitchenError("人數和補買種數請輸入整數。") from error
    if not 1 <= servings <= 8 or not 0 <= max_buy <= 5:
        raise KitchenError("人數請選 1–8 人，補買種數請選 0–5 種。")
    focus = clean(request.get("focus"))
    return {"servings": servings, "max_buy": max_buy,
            "excludes": parse_excludes(request.get("excludes", [])),
            "focus": ingredient(focus) if focus else ""}


def match_recipe(recipe: dict, lots: list[dict], servings: int, today: date) -> dict:
    needed, missing, allocated, urgent = [], [], [], set()
    deadline = (today + timedelta(days=3)).isoformat()
    active = [lot for lot in lots if not lot["expiry"] or lot["expiry"] >= today.isoformat()]
    active.sort(key=lambda lot: (lot["expiry"] is None, lot["expiry"] or "", lot["id"]))
    for name, quantity in recipe["ingredients"].items():
        unit = INGREDIENTS[name]["unit"]
        required = amount(Decimal(quantity) * servings / recipe["servings"])
        needed.append({"name": name, "quantity": public_amount(required), "unit": unit})
        lack = required
        for lot in active:
            if not lack:
                break
            if lot["name"] != name or lot["unit"] != unit:
                continue
            take = min(lack, lot["quantity"])
            lack -= take
            allocated.append({"name": name, "lot_id": lot["id"], "units": take,
                              "quantity": public_amount(take), "unit": unit, "expiry": lot["expiry"]})
            if lot["expiry"] and lot["expiry"] <= deadline:
                urgent.add(name)
        if lack:
            missing.append({"name": name, "quantity": public_amount(lack), "unit": unit})
    return {"id": recipe["id"], "name": recipe["name"], "minutes": recipe["minutes"],
            "servings": servings, "steps": recipe["steps"], "needed": needed,
            "missing": missing, "allocated": allocated, "urgent": sorted(urgent),
            "source": "專題食譜庫"}


def plan_menus(lots: list[dict], options: dict, today: date, recipes: list[dict]) -> dict:
    excluded = set(options["excludes"])
    ranked = [
        match_recipe(recipe, lots, options["servings"], today)
        for recipe in recipes
        if not excluded.intersection(recipe["ingredients"])
        and (not options["focus"] or options["focus"] in recipe["ingredients"])
    ]
    ranked.sort(key=lambda menu: (len(menu["missing"]), -len(menu["urgent"]),
                                  menu["minutes"], menu["id"]))
    return {"options": options, "matched": [menu for menu in ranked
                                             if len(menu["missing"]) <= options["max_buy"]][:5],
            "closest": ranked[0] if ranked else None, "today": today.isoformat()}


def shopping_csv(items: list[dict]) -> bytes:
    stream = io.StringIO(newline="")
    writer = csv.writer(stream)
    writer.writerow(["食材", "需補數量", "單位"])
    for item in items:
        name = item["name"]
        if name.startswith(("=", "+", "-", "@")):
            name = "'" + name
        writer.writerow([name, item["quantity"], item["unit"]])
    return stream.getvalue().encode("utf-8-sig")
