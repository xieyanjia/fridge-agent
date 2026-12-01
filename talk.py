"""Shared conversation rules for the local and Chainlit demonstrations."""
from __future__ import annotations

import re

from kitchen import ALIASES, Kitchen, KitchenError, clean, parse_excludes

NUMBERS = {**{str(n): n for n in range(10)}, **dict(zip("零一二三四五六七八九", range(10))), "兩": 2}
NUMBER = r"[0-9零一二三四五六七八九兩]"


def recognize_options(message: str, previous: dict | None = None) -> dict:
    options = {"servings": 2, "max_buy": 1, "excludes": [], "focus": "", **(previous or {})}
    message = clean(message)
    count = re.search(rf"({NUMBER})\s*(?:個?人|份)(?:份)?", message)
    shopping = re.search(rf"(?:最多(?:再)?買|最多補(?:買)?|只(?:想|能)?買|補買|補)\s*({NUMBER})\s*(?:樣|種|項)", message)
    if count:
        options["servings"] = NUMBERS[count[1]]
    if shopping:
        options["max_buy"] = NUMBERS[shopping[1]]
    if re.search(r"(?:不想買|不用買|不買|零採買|不補買|不想出門買)", message):
        options["max_buy"] = 0
    if re.search(r"(?:清除排除|取消忌口|都可以吃|沒有忌口)", message):
        options["excludes"] = []
    choices = re.findall(r"(?:不吃|排除|不要放|不要加)\s*([^，,。；;？?\n]+)", message)
    for choice in choices:
        known = sorted(
            {name for alias, name in ALIASES.items() if alias in choice.casefold()},
            key=lambda name: choice.find(name) if name in choice else len(choice),
        )
        if known:
            options["excludes"] = parse_excludes([*options["excludes"], *known])
        else:
            name = re.split(r"(?:可以|有什麼|能煮|還能|想|幫我)", choice, maxsplit=1)[0].strip()
            if name:
                options["excludes"] = parse_excludes([*options["excludes"], name])
    use = re.search(r"(?:想用|用掉|指定|用我家(?:的)?)\s*([\w\u4e00-\u9fff]{1,14})", message)
    if use:
        choices = [(alias, name) for alias, name in ALIASES.items() if use[1].casefold().startswith(alias)]
        if choices:
            options["focus"] = max(choices, key=lambda choice: len(choice[0]))[1]
    if "不限食材" in message:
        options["focus"] = ""
    return options


def kitchen_summary(kitchen: Kitchen) -> str:
    state = kitchen.state()
    if not state["lots"]:
        return "冰箱庫存目前是空的。可以先匯入收據或登記食材。"
    rows = ["| 食材 | 剩餘 | 位置 | 日期 |", "|---|---:|---|---|"]
    for lot in state["lots"]:
        name = lot["name"].replace("|", "｜")
        status = " · 已過標示日期" if lot["days"] is not None and lot["days"] < 0 else ""
        rows.append(f"| {name} | {lot['quantity']:g} {lot['unit']} | {lot['location']} | "
                    f"{lot['expiry'] or '未填'}{status} |")
    return "\n".join(rows)


def plan_summary(plan: dict) -> str:
    opts = plan["options"]
    lines = [f"**{opts['servings']} 人份 · 最多補買 {opts['max_buy']} 種**"]
    if opts["excludes"]:
        lines.append("排除食材 " + "、".join(opts["excludes"]))
    if opts["focus"]:
        lines.append("指定使用 " + opts["focus"])
    for index, menu in enumerate(plan["matched"][:3], 1):
        missing = "、".join(f"{row['name']} {row['quantity']:g} {row['unit']}" for row in menu["missing"])
        urgent = "、".join(menu["urgent"])
        lines.append(f"**{index}. {menu['name']}** · 約 {menu['minutes']} 分鐘\n"
                     + (f"需補買 {missing}。" if missing else "目前庫存足夠。")
                     + (f"優先用掉 {urgent}。" if urgent else ""))
    if not plan["matched"]:
        closest = plan["closest"]
        lines.append("目前沒有符合這些條件的食譜。")
        if closest:
            lacks = "、".join(f"{x['name']} {x['quantity']:g} {x['unit']}" for x in closest["missing"])
            lines.append(f"最接近的是 **{closest['name']}**，需要補買 {lacks}。")
    return "\n\n".join(lines)


def menu_by_id(plan: dict | None, menu_id: str) -> dict:
    menus = (plan or {}).get("matched", [])
    for menu in menus:
        if menu["id"] == menu_id:
            return menu
    raise KitchenError("請先取得晚餐建議並重新選擇。")
