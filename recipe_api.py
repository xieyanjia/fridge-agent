"""TheMealDB public recipe lookup. Only the selected ingredient leaves the app."""
from __future__ import annotations

import json
import os
import re
from datetime import datetime
from urllib.error import URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from kitchen import INGREDIENTS, RECIPES, KitchenError, ingredient

API = "https://www.themealdb.com/api/json/v1"
NAME = "TheMealDB"


def fetch(path: str, **params: str) -> dict:
    key = os.getenv("THEMEALDB_KEY", "1")
    if not re.fullmatch(r"[0-9A-Za-z_-]{1,80}", key):
        raise KitchenError("TheMealDB 金鑰格式有誤。")
    request = Request(f"{API}/{key}/{path}.php?{urlencode(params)}",
                      headers={"Accept": "application/json", "User-Agent": "FridgeAgent-ClassDemo/1.0"})
    with urlopen(request, timeout=3.5) as response:
        data = json.loads(response.read(600_000))
    if not isinstance(data, dict):
        raise ValueError("Unexpected recipe API result")
    return data


def search(selected: str) -> dict:
    selected = ingredient(selected)
    search_term = INGREDIENTS.get(selected, {}).get("api")
    if not search_term:
        raise KitchenError("請選擇豆腐、雞胸肉、番茄等食材庫中的品項。")
    try:
        raw = fetch("filter", i=search_term).get("meals") or []
        summaries = []
        for row in raw[:8]:
            meal_id = str(row.get("idMeal", ""))
            if not meal_id.isdigit():
                continue
            summaries.append({"id": meal_id, "name": str(row.get("strMeal", ""))[:120],
                              "url": f"https://www.themealdb.com/meal/{meal_id}",
                              "source": NAME})
        return {"query": selected, "source": NAME, "live": True, "results": summaries,
                "retrieved": datetime.now().astimezone().isoformat(timespec="minutes")}
    except (URLError, TimeoutError, ValueError, AttributeError, TypeError):
        alternatives = [{"id": row["id"], "name": row["name"], "source": "專題食譜庫"}
                        for row in RECIPES if selected in row["ingredients"]]
        return {"query": selected, "source": "專題食譜庫", "live": False, "results": alternatives,
                "message": "這次未能取得 TheMealDB 的回應，已列出內建食譜。"}


def lookup(meal_id: str) -> dict:
    if not re.fullmatch(r"\d{1,10}", str(meal_id)):
        raise KitchenError("請選擇外部食譜清單中的一道菜。")
    try:
        rows = fetch("lookup", i=meal_id).get("meals") or []
    except (URLError, TimeoutError, ValueError, AttributeError, TypeError) as error:
        raise KitchenError("暫時無法取得外部食譜詳細資料。") from error
    if not rows or not isinstance(rows[0], dict):
        raise KitchenError("這道外部食譜目前沒有資料。")
    meal = rows[0]
    items = [{"name": str(meal.get(f"strIngredient{i}") or "").strip()[:90],
              "measure": str(meal.get(f"strMeasure{i}") or "").strip()[:75]} for i in range(1, 21)]
    return {"name": str(meal.get("strMeal", ""))[:120], "source": NAME,
            "url": f"https://www.themealdb.com/meal/{meal_id}",
            "ingredients": [item for item in items if item["name"]]}
