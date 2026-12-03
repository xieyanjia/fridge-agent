"""Chainlit conversation UI for the fridge Agent."""
from __future__ import annotations

import asyncio
import os
from pathlib import Path
from uuid import uuid4

import chainlit as cl
from dotenv import load_dotenv

from kitchen import DATA, ROOT, Kitchen, KitchenError, demo_receipt, normalize_row
from shopping_card import shopping_png
from maf_app import dinner_agent, remote_search, run_plan, web_recipe_search
from talk import kitchen_summary, menu_by_id, plan_summary, recognize_options
from web_demo import preview_bytes

load_dotenv(ROOT / ".env")
kitchen = Kitchen()
kitchen.setup(seed=os.getenv("PANTRY_DEMO", "0") == "1")


@cl.set_starters
async def starters():
    return [
        cl.Starter(label="今晚兩人吃飯", message="兩人份，最多補買一種食材"),
        cl.Starter(label="查看冰箱庫存", message="/庫存"),
        cl.Starter(label="匯入示範收據", message="/示範收據"),
        cl.Starter(label="找豆腐食譜", message="/食譜 豆腐"),
    ]


@cl.on_chat_start
async def start():
    cl.user_session.set("options", {"excludes": kitchen.state()["excludes"]})


async def show_preview(preview: dict):
    cl.user_session.set("receipt", preview)
    lines = [f"**{preview['source']}｜請確認食材明細**"]
    for index, row in enumerate(preview["rows"], 1):
        quantity = row.get("quantity") or "待填"
        lines.append(f"{index}. {row.get('name') or '待填'} · {quantity} {row.get('unit') or '待填'}"
                     f" · {row.get('expiry') or '日期未填'}")
    lines.append("需要修正時可輸入 `/修正 1 嫩豆腐 300 g`。末尾可加包裝上的 YYYY-MM-DD。")
    actions = [cl.Action(name="add_stock", label="確認入庫", payload={"id": preview["preview_id"]})]
    elements = [cl.Image(path=str(DATA / "demo_receipt.png"), name="示範收據", display="inline")] \
        if preview["source"] == "示範收據" else []
    await cl.Message(content="\n\n".join(lines), actions=actions, elements=elements).send()


@cl.action_callback("add_stock")
async def add_stock(action: cl.Action):
    preview = cl.user_session.get("receipt")
    if not preview or action.payload.get("id") != preview["preview_id"]:
        await cl.Message(content="請使用最新一筆收據預覽確認入庫。").send()
        return
    try:
        entry = kitchen.add(preview["rows"], action_id=preview["preview_id"],
                            fingerprint=preview.get("fingerprint"))
        cl.user_session.set("receipt", None)
        await action.remove()
        await cl.Message(content=entry["title"] + "。用更新後的庫存重新規劃晚餐。").send()
        await send_plan(cl.user_session.get("options") or {})
    except KitchenError as error:
        await cl.Message(content=str(error)).send()


async def send_plan(options: dict):
    async with cl.Step(name="MAF 晚餐規劃", type="tool") as step:
        step.input = options
        plan = await run_plan(kitchen, options)
        step.output = "\n".join(plan["trace"])
    token = uuid4().hex
    cl.user_session.set("plan", plan)
    cl.user_session.set("plan_key", token)
    cl.user_session.set("options", plan["options"])
    kitchen.save_excludes(plan["options"]["excludes"])
    actions = [cl.Action(name="open_dish", label=f"查看 {dish['name']}",
                         payload={"plan": token, "recipe_id": dish["id"]}) for dish in plan["matched"][:3]]
    reply = cl.Message(content="", actions=actions)
    for line in plan_summary(plan).splitlines(keepends=True):
        await reply.stream_token(line)
    await reply.send()


def selected_dish(action: cl.Action) -> tuple[dict, dict]:
    if action.payload.get("plan") != cl.user_session.get("plan_key"):
        raise KitchenError("請從最新的規劃挑選菜色。")
    plan = cl.user_session.get("plan")
    return plan, menu_by_id(plan, action.payload["recipe_id"])


@cl.action_callback("open_dish")
async def open_dish(action: cl.Action):
    try:
        plan, menu = selected_dish(action)
        lines = [f"**{menu['name']}｜{menu['servings']} 人份**", "食材"]
        lines += [f"- {row['name']} {row['quantity']:g} {row['unit']}" for row in menu["needed"]]
        lines += ["", "做法", *[f"{i}. {line}" for i, line in enumerate(menu["steps"], 1)]]
        actions, files = [], []
        if menu["missing"]:
            card = shopping_png(menu)
            files.append(cl.Image(name="採買清單", content=card, display="inline"))
            files.append(cl.File(name="shopping-list.png", content=card, display="inline"))
        else:
            actions.append(cl.Action(name="finish_cooking", label="確認煮完，扣庫存",
                                     payload={**action.payload, "operation": uuid4().hex}))
        await cl.Message(content="\n".join(lines), actions=actions, elements=files).send()
    except KitchenError as error:
        await cl.Message(content=str(error)).send()


@cl.action_callback("finish_cooking")
async def finish_cooking(action: cl.Action):
    try:
        plan, menu = selected_dish(action)
        entry = kitchen.cook(menu["id"], plan["options"], action_id=action.payload["operation"])
        await action.remove()
        await cl.Message(content=entry["title"] + "。已按批次扣除食材。",
                         actions=[cl.Action(name="undo_cooking", label="撤銷扣庫存",
                                            payload={"event_id": entry["id"], "operation": uuid4().hex})]).send()
        await send_plan(plan["options"])
    except KitchenError as error:
        await cl.Message(content=str(error)).send()


@cl.action_callback("undo_cooking")
async def undo_cooking(action: cl.Action):
    try:
        entry = kitchen.undo_cook(action.payload["event_id"], action_id=action.payload["operation"])
        await action.remove()
        await cl.Message(content=entry["title"] + "。已恢復各批次用量。").send()
        await send_plan(cl.user_session.get("options") or {})
    except KitchenError as error:
        await cl.Message(content=str(error)).send()


async def stream_advisor(text: str):
    agent = cl.user_session.get("advisor")
    if agent is None:
        agent = dinner_agent(kitchen)
        cl.user_session.set("advisor", agent)
        cl.user_session.set("agent_session", agent.create_session())
    message = cl.Message(content="")
    async for update in agent.run(text, stream=True, session=cl.user_session.get("agent_session")):
        if update.text:
            await message.stream_token(update.text)
    await message.send()


@cl.on_message
async def handle_message(message: cl.Message):
    text = (message.content or "").strip()
    try:
        files = [item for item in message.elements if getattr(item, "path", None)]
        if files:
            selected = files[0]
            path = Path(selected.path)
            if path.stat().st_size > 4 * 1024 * 1024:
                raise KitchenError("請上傳 4 MB 以內的 PNG、JPG 或 CSV。")
            await show_preview(await asyncio.to_thread(preview_bytes, selected.name, path.read_bytes()))
        elif text == "/示範收據":
            await show_preview(demo_receipt())
        elif text in {"/庫存", "查看冰箱庫存", "冰箱有什麼"}:
            await cl.Message(content=kitchen_summary(kitchen)).send()
        elif text.startswith("/修正 "):
            preview = cl.user_session.get("receipt")
            fields = text.split()
            if not preview or len(fields) not in (5, 6) or not fields[1].isdigit():
                raise KitchenError("請先匯入收據，再輸入 /修正 1 嫩豆腐 300 g。")
            index = int(fields[1]) - 1
            if not 0 <= index < len(preview["rows"]):
                raise KitchenError("請輸入預覽清單中的序號。")
            row = {**preview["rows"][index], "name": fields[2], "quantity": fields[3], "unit": fields[4]}
            if len(fields) == 6:
                row["expiry"] = fields[5]
            normalize_row(row)
            preview["rows"][index] = row
            preview["preview_id"] = uuid4().hex
            await show_preview(preview)
        elif text.startswith("/食譜 "):
            result = await remote_search(text[4:].strip())
            lines = [f"**來源 {result['source']} · {result['transport']}**"]
            if result.get("message"):
                lines.append(result["message"])
            for item in result["results"]:
                lines.append(f"- [{item['name']}]({item['url']})" if item.get("url") else f"- {item['name']}")
            await cl.Message(content="\n".join(lines)).send()
        elif text.startswith("/網搜 "):
            await cl.Message(content=await web_recipe_search(text[4:].strip())).send()
        elif text.startswith("/聊 "):
            if os.getenv("PANTRY_LLM", "demo").lower() == "demo":
                raise KitchenError("請切換到 Azure 或 Ollama 後使用 /聊。晚餐規劃和庫存查詢可直接操作。")
            await stream_advisor(text[3:])
        else:
            await send_plan(recognize_options(text, cl.user_session.get("options")))
    except KitchenError as error:
        await cl.Message(content=str(error)).send()
    except Exception:
        await cl.Message(content="這次無法完成操作。可以重試，或使用本機介面和示範資料。").send()
