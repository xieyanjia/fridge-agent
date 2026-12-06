"""Local browser demo. Run with --maf to use the Agent Framework workflow."""
from __future__ import annotations

import argparse
import asyncio
import base64
import binascii
import json
import os
import re
import tempfile
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Timer
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

import recipe_api
from kitchen import DATA, INGREDIENTS, RECIPES, ROOT, Kitchen, KitchenError, demo_receipt, receipt_hash, rows_from_csv
from talk import menu_by_id, recognize_options

PUBLIC = ROOT / "web"
FILES = {
    "/": (PUBLIC / "index.html", "text/html; charset=utf-8"),
    "/style.css": (PUBLIC / "style.css", "text/css; charset=utf-8"),
    "/app.js": (PUBLIC / "app.js", "text/javascript; charset=utf-8"),
    "/recipe_browser.js": (PUBLIC / "recipe_browser.js", "text/javascript; charset=utf-8"),
    "/recipe_locale.js": (PUBLIC / "recipe_locale.js", "text/javascript; charset=utf-8"),
    "/recipe-zh.json": (DATA / "recipe_zh.json", "application/json; charset=utf-8"),
    "/demo-receipt.png": (DATA / "demo_receipt.png", "image/png"),
    "/demo-receipt.csv": (DATA / "demo_receipt.csv", "text/csv; charset=utf-8"),
}


class DemoServer(ThreadingHTTPServer):
    def __init__(self, port: int, kitchen: Kitchen, use_maf: bool, demo: bool = False):
        self.kitchen = kitchen
        self.use_maf = use_maf
        self.demo = demo
        super().__init__(("127.0.0.1", port), Handler)

    def plan(self, options: dict) -> dict:
        if self.use_maf:
            from maf_app import run_plan
            return asyncio.run(run_plan(self.kitchen, options))
        plan = self.kitchen.plan(options)
        plan["trace"] = ["讀取冰箱庫存", "依份數與忌口比對家傳私房菜與家庭隨手菜", "計算採買缺口"]
        if plan["needs_discovery"]:
            plan["discovery"] = recipe_api.cached_search(plan["options"]["focus"])
            plan["trace"].append("自動搜尋指定食材的公開食譜，供額外參考；份量仍以已核對做法計算")
        return plan


class Handler(BaseHTTPRequestHandler):
    server: DemoServer

    def response(self, data: bytes, mime: str, status: int = 200, filename: str = "") -> None:
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy",
                         "default-src 'self'; script-src 'self'; style-src 'self'; "
                         "connect-src 'self' https://www.themealdb.com https://api.mymemory.translated.net; "
                         "img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'; "
                         "form-action 'self'; object-src 'none'")
        if filename:
            self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
        self.end_headers()
        self.wfile.write(data)

    def json_response(self, payload: dict, status: int = 200) -> None:
        self.response(json.dumps(payload, ensure_ascii=False).encode(),
                      "application/json; charset=utf-8", status)

    def allowed_origin(self) -> bool:
        port = self.server.server_port
        hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
        origin = self.headers.get("Origin")
        return self.headers.get("Host") in hosts and (not origin or origin in {"http://" + h for h in hosts})

    def do_GET(self) -> None:
        if not self.allowed_origin():
            self.json_response({"error": "請從本機 Demo 網址開啟。"}, HTTPStatus.FORBIDDEN)
            return
        path = urlsplit(self.path).path
        if path in FILES:
            location, mime = FILES[path]
            self.response(location.read_bytes(), mime)
        elif path == "/api/state":
            self.json_response({**self.server.kitchen.state(), "mode": "MAF Workflow" if self.server.use_maf
                                else "本機試用", "demo": self.server.demo,
                                "ingredients": list(INGREDIENTS)})
        elif path == "/api/calendar":
            query = parse_qs(urlsplit(self.path).query)
            try:
                self.json_response(self.server.kitchen.calendar(
                    month=query.get("month", [None])[0], day=query.get("day", [None])[0]))
            except KitchenError as error:
                self.json_response({"error": str(error)}, HTTPStatus.BAD_REQUEST)
        elif path == "/api/family-recipes":
            self.json_response({"recipes": [
                {**recipe, "units": {name: INGREDIENTS[name]["unit"] for name in recipe["ingredients"]}}
                for recipe in RECIPES]})
        elif path == "/api/recipe-status":
            self.json_response(recipe_api.provider_status())
        else:
            self.json_response({"error": "找不到這個頁面。"}, HTTPStatus.NOT_FOUND)

    def do_POST(self) -> None:
        if not self.allowed_origin():
            self.json_response({"error": "請從本機 Demo 網址操作。"}, HTTPStatus.FORBIDDEN)
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if self.headers.get_content_type() != "application/json" or not 1 <= size <= 6_000_000:
                raise KitchenError("請提供 4 MB 以內的 JPG、PNG 或食材 CSV。")
            request = json.loads(self.rfile.read(size))
            if not isinstance(request, dict):
                raise KitchenError("請重新填寫資料後送出。")
            self.handle_action(urlsplit(self.path).path, request)
        except (KitchenError, ValueError, TypeError, AttributeError) as error:
            message = str(error) if isinstance(error, KitchenError) else "資料格式有誤，請重新確認。"
            self.json_response({"error": message}, HTTPStatus.BAD_REQUEST)
        except (OSError, RuntimeError) as error:
            self.log_error("%s: %s", type(error).__name__, error)
            self.json_response({"error": "這次操作暫時無法完成，請重試。"}, HTTPStatus.SERVICE_UNAVAILABLE)

    def handle_action(self, path: str, request: dict) -> None:
        kitchen = self.server.kitchen
        action_id = str(request.get("action_id") or uuid4().hex)
        if not re.fullmatch(r"[a-zA-Z0-9-]{12,64}", action_id):
            raise KitchenError("請重新開啟操作後確認。")
        if path == "/api/demo-receipt":
            result = demo_receipt()
        elif path == "/api/receipt":
            result = preview_receipt(request)
        elif path == "/api/add":
            result = kitchen.add(request.get("rows", []), action_id=action_id,
                                 fingerprint=request.get("fingerprint"))
        elif path == "/api/stock/edit":
            result = kitchen.update_lot(request.get("lot_id"), request.get("row", {}),
                                        action_id=action_id, expected_revision=request.get("expected_revision"))
        elif path == "/api/stock/delete":
            result = kitchen.delete_lot(request.get("lot_id"), action_id=action_id,
                                        expected_revision=request.get("expected_revision"))
        elif path == "/api/stock/restore":
            result = kitchen.undo_inventory(request.get("event_id", ""), action_id=action_id)
        elif path == "/api/preferences":
            result = {"excludes": kitchen.save_excludes(request.get("excludes", []))}
        elif path in ("/api/plan", "/api/ask"):
            options = request
            if path == "/api/ask":
                message = str(request.get("message", "")).strip()[:400]
                if not message:
                    raise KitchenError("輸入人數、要用的食材或補買上限。")
                #options = recognize_options(message, request.get("previous"))

                if os.getenv("PANTRY_LLM") == "azure":
                    from azure_ai import understand_request

                    try:
                        options = understand_request(
                            message,
                            request.get("previous")
                        )
                        print("[Azure AI]", options)

                    except Exception as error:
                        import traceback
                        traceback.print_exc()
                        raise KitchenError(
                            "Azure AI 暫時無法完成料理需求解析。"
                        )
                else:
                    options = recognize_options(
                        message,
                        request.get("previous")
                    )

            result = self.server.plan(options)
        elif path == "/api/cook":
            result = kitchen.cook(request.get("recipe_id"), request.get("options", {}), action_id=action_id)
        elif path == "/api/undo":
            result = kitchen.undo_cook(request.get("event_id", ""), action_id=action_id)
        elif path == "/api/discover":
            selected = request.get("ingredient", "豆腐")
            provider = request.get("provider")
            recipe_api.active_provider(provider)
            if self.server.use_maf:
                from maf_app import remote_search
                result = asyncio.run(remote_search(selected, provider))
            else:
                result = recipe_api.cached_search(selected, provider)
        elif path == "/api/details":
            try:
                if self.server.use_maf:
                    from maf_app import remote_details
                    result = asyncio.run(remote_details(request.get("meal_id", "")))
                else:
                    result = recipe_api.lookup(request.get("meal_id", ""))
            except recipe_api.PublicRecipeConnectionError as error:
                result = {"live": False, "source": "TheMealDB", "message": str(error),
                          "browser_fallback": error.browser_fallback}
        elif path == "/api/shopping":
            menu = menu_by_id(self.server.plan(request.get("options", {})), request.get("recipe_id", ""))
            from shopping_card import shopping_png
            self.response(shopping_png(menu), "image/png", filename="shopping-list.png")
            return
        else:
            self.json_response({"error": "找不到這個操作。"}, HTTPStatus.NOT_FOUND)
            return
        self.json_response(result)


def preview_receipt(request: dict) -> dict:
    name = str(request.get("name", ""))
    try:
        data = base64.b64decode(request.get("base64", ""), validate=True)
    except (ValueError, binascii.Error) as error:
        raise KitchenError("檔案讀取失敗，請重新選擇。") from error
    return preview_bytes(name, data)


def preview_bytes(name: str, data: bytes) -> dict:
    fingerprint = receipt_hash(data)
    if name.lower().endswith(".csv"):
        return {"rows": rows_from_csv(data), "fingerprint": fingerprint,
                "source": "CSV 食材清單", "preview_id": uuid4().hex}
    if not 1 <= len(data) <= 4 * 1024 * 1024:
        raise KitchenError("圖片需要小於或等於 4 MB。")
    is_png = data.startswith(b"\x89PNG\r\n\x1a\n")
    is_jpeg = data.startswith(b"\xff\xd8\xff")
    if not (is_png or is_jpeg):
        raise KitchenError("請選擇 PNG、JPG 或食材 CSV。")
    if data == (DATA / "demo_receipt.png").read_bytes():
        return demo_receipt()
    if os.getenv("PANTRY_LLM", "demo").lower() == "demo":
        raise KitchenError("本機試用可辨識內附的示範收據。可改用食材 CSV、手動登記，或啟用影像模型。")
    try:
        from maf_app import read_receipt
        rows = asyncio.run(read_receipt(data, "image/png" if is_png else "image/jpeg"))
    except (ImportError, OSError, RuntimeError) as error:
        raise KitchenError("收據辨識暫時無法使用。可改用 CSV 或手動登記。") from error
    return {"rows": rows, "fingerprint": fingerprint, "source": "影像模型", "preview_id": uuid4().hex}


def main() -> None:
    try:
        from dotenv import load_dotenv
        load_dotenv(ROOT / ".env")
    except ImportError:
        pass
    parser = argparse.ArgumentParser(description="冰箱開飯本機展示")
    parser.add_argument("--demo", action="store_true", help="使用隔離的示範庫存")
    parser.add_argument("--maf", action="store_true", help="晚餐規劃走 MAF Workflow")
    parser.add_argument("--browser", action="store_true", help="啟動後開啟瀏覽器")
    parser.add_argument("--port", type=int, default=8760)
    args = parser.parse_args()
    if args.maf:
        try:
            import maf_app
        except ImportError as error:
            parser.error(f"請先安裝 MAF 套件（{error}）")
    if args.demo:
        temporary = tempfile.TemporaryDirectory(prefix="fridge-demo-")
        kitchen = Kitchen(Path(temporary.name) / "demo.sqlite3")
    else:
        temporary = None
        kitchen = Kitchen()
    kitchen.setup(seed=args.demo)
    url = f"http://127.0.0.1:{args.port}"
    try:
        with DemoServer(args.port, kitchen, args.maf, args.demo) as server:
            print(f"冰箱開飯 {url}", flush=True)
            if args.browser:
                Timer(0.4, webbrowser.open, args=(url,)).start()
            server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        if temporary:
            temporary.cleanup()


if __name__ == "__main__":
    main()
