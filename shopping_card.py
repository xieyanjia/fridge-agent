"""Render an exact, shareable shopping note without a remote image service."""
from __future__ import annotations

import io
import os
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from functools import lru_cache
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


WIDTH = 1080
TAIPEI = timezone(timedelta(hours=8))
INK = "#173F32"
MUTED = "#64786A"
LINE = "#DCE4D6"
PAPER = "#FFFEF8"
SAGE = "#ECF2E5"


@lru_cache(maxsize=20)
def _font(size: int, bold: bool = False):
    configured = os.getenv("PANTRY_CARD_FONT_BOLD" if bold else "PANTRY_CARD_FONT")
    windows = Path(os.getenv("WINDIR", "C:/Windows")) / "Fonts"
    candidates = [configured] if configured else []
    candidates += [
        windows / ("msjhbd.ttc" if bold else "msjh.ttc"),
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc" if bold else
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/truetype/noto/NotoSansTC-Bold.ttf" if bold else
        "/usr/share/fonts/truetype/noto/NotoSansTC-Regular.ttf",
        "/System/Library/Fonts/PingFang.ttc",
        "/Library/Fonts/Arial Unicode.ttf",
    ]
    for candidate in candidates:
        if candidate and Path(candidate).is_file():
            return ImageFont.truetype(str(candidate), size=size)
    raise RuntimeError("採買圖片需要中文字型。請安裝 Noto Sans CJK，或設定 PANTRY_CARD_FONT。")


def _wrap(draw: ImageDraw.ImageDraw, value: object, font, width: int) -> list[str]:
    """Character wrapping also handles CJK text without spaces."""
    lines = []
    for paragraph in str(value or "").splitlines() or [""]:
        current = ""
        for character in paragraph:
            if current and draw.textlength(current + character, font=font) > width:
                lines.append(current)
                current = character
            else:
                current += character
        lines.append(current)
    return lines or [""]


def _amount(quantity: object) -> str:
    try:
        number = Decimal(str(quantity))
    except InvalidOperation as error:
        raise ValueError("採買數量需要是正數。") from error
    if not number.is_finite() or number <= 0:
        raise ValueError("採買數量需要是正數。")
    return format(number, "f").rstrip("0").rstrip(".") if "." in format(number, "f") else format(number, "f")


def shopping_png(menu: dict, created_on: date | str | None = None) -> bytes:
    """Create a PNG of the *missing* quantities for the selected recipe.

    Rendering is local and does not record an actual purchase. The caller can
    send these bytes directly as image/png or attach them to a chat message.
    """
    missing = menu.get("missing", [])
    if not isinstance(missing, list) or len(missing) > 25:
        raise ValueError("採買圖片每次最多列出 25 項食材。")
    name = str(menu.get("name") or "今晚的料理")
    if len(name) > 240:
        raise ValueError("菜名過長，請縮短後再產生採買圖片。")
    if created_on is None:
        day = datetime.now(TAIPEI).date()
    elif isinstance(created_on, datetime):
        day = created_on.astimezone(TAIPEI).date() if created_on.tzinfo else created_on.date()
    elif isinstance(created_on, date):
        day = created_on
    else:
        day = date.fromisoformat(str(created_on))

    fonts = {"brand": _font(30, True), "title": _font(66, True),
             "recipe": _font(43, True), "body": _font(35), "amount": _font(35, True),
             "small": _font(25), "tiny": _font(23)}
    measure = ImageDraw.Draw(Image.new("RGB", (WIDTH, 16)))
    recipe_lines = _wrap(measure, name, fonts["recipe"], 856)
    recipe_height = 110 + len(recipe_lines) * 58
    rows = []
    for item in missing:
        if not isinstance(item, dict) or not item.get("name") or not item.get("unit"):
            raise ValueError("採買明細需要食材、數量及單位。")
        ingredient_name = str(item["name"])
        unit = str(item["unit"])
        if len(ingredient_name) > 240 or len(unit) > 35:
            raise ValueError("採買明細文字過長。")
        quantity = _amount(item.get("quantity")) + " " + unit
        amount_lines = _wrap(measure, quantity, fonts["amount"], 260)
        ingredient_lines = _wrap(measure, ingredient_name, fonts["body"], 520)
        height = max(112, 48 * max(len(ingredient_lines), len(amount_lines)) + 46)
        rows.append((ingredient_lines, amount_lines, height))

    list_top = 325 + recipe_height + 78
    list_height = sum(row[2] for row in rows) if rows else 176
    footer_top = list_top + list_height + 34
    height = max(1040, footer_top + 220)
    image = Image.new("RGB", (WIDTH, height), "#EEF0E6")
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle((34, 38, WIDTH - 26, height - 23), radius=38, fill="#DDE4D5")
    draw.rounded_rectangle((26, 24, WIDTH - 34, height - 33), radius=38, fill=PAPER)

    # A small leaf mark keeps the note recognisable without external artwork.
    draw.ellipse((84, 83, 112, 113), fill="#71926A")
    draw.ellipse((111, 70, 139, 105), fill="#A7BB92")
    draw.line((102, 121, 123, 91), fill=INK, width=3)
    draw.text((154, 80), "冰箱開飯", font=fonts["brand"], fill=INK)
    draw.text((984, 88), day.isoformat(), font=fonts["tiny"], fill=MUTED, anchor="rt")
    draw.text((82, 155), "今晚採買單", font=fonts["title"], fill=INK)
    draw.text((86, 249), "少買一點，剛好煮一餐。", font=fonts["small"], fill=MUTED)

    # Receipt perforation and a soft recipe panel.
    for x in range(82, 992, 19):
        draw.line((x, 301, min(x + 8, 992), 301), fill=LINE, width=2)
    draw.rounded_rectangle((76, 325, 996, 325 + recipe_height), radius=23, fill=SAGE)
    draw.text((106, 348), "準備料理", font=fonts["tiny"], fill=MUTED)
    y = 387
    for line in recipe_lines:
        draw.text((106, y), line, font=fonts["recipe"], fill=INK)
        y += 58
    servings = menu.get("servings", 2)
    draw.text((108, 325 + recipe_height - 42), f"{servings} 人份  ·  需要補買 {len(rows)} 項", font=fonts["small"], fill=MUTED)

    draw.text((85, list_top - 47), "買齊就能開飯", font=fonts["small"], fill=INK)
    draw.text((985, list_top - 47), "需補數量", font=fonts["tiny"], fill=MUTED, anchor="rt")
    y = list_top
    if not rows:
        draw.rounded_rectangle((82, y + 20, 990, y + 144), radius=19, fill=SAGE)
        draw.text((114, y + 45), "庫存已足夠，這次不用補買。", font=fonts["body"], fill=INK)
    for ingredient_lines, amount_lines, row_height in rows:
        draw.line((82, y, 990, y), fill=LINE, width=2)
        draw.rounded_rectangle((90, y + 31, 120, y + 61), radius=6, outline="#8DA386", width=2)
        for index, line in enumerate(ingredient_lines):
            draw.text((152, y + 24 + index * 48), line, font=fonts["body"], fill=INK)
        for index, line in enumerate(amount_lines):
            draw.text((983, y + 24 + index * 48), line, font=fonts["amount"], fill=INK, anchor="rt")
        y += row_height
    draw.line((82, y, 990, y), fill=LINE, width=2)

    draw.text((85, footer_top + 20), "已扣除家中可用庫存，只列還缺的份量。", font=fonts["small"], fill=MUTED)
    draw.text((85, footer_top + 66), "購買後記得登記入庫，晚餐建議就會更新。", font=fonts["tiny"], fill=MUTED)
    draw.text((85, height - 105), "我家的餐桌筆記", font=fonts["tiny"], fill=INK)
    draw.text((983, height - 105), "冰箱開飯", font=fonts["tiny"], fill=MUTED, anchor="rt")
    buffer = io.BytesIO()
    image.save(buffer, format="PNG", optimize=True, dpi=(144, 144))
    return buffer.getvalue()
