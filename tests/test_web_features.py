"""HTTP checks for the new stock, calendar and PNG download flows."""
import io
import json
import tempfile
import threading
import unittest
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from uuid import uuid4
from unittest.mock import patch

from PIL import Image

from kitchen import Kitchen, today_local
from web_demo import DemoServer
from recipe_api import PublicRecipeConnectionError


class WebFeatureTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.fridge = Kitchen(Path(self.tmp.name) / "web.sqlite3")
        self.fridge.setup()
        self.fridge.add([{"name": "豆腐", "quantity": 100, "unit": "g"}], action_id=uuid4().hex)
        self.server = DemoServer(0, self.fridge, False)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.server.server_port}"

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)
        self.tmp.cleanup()

    def request(self, path, body=None):
        encoded = json.dumps(body).encode() if body is not None else None
        return urlopen(Request(self.base + path, encoded,
                              headers={"Content-Type": "application/json"}), timeout=10)

    def payload(self, path, body=None):
        with self.request(path, body) as response:
            return json.loads(response.read())

    def test_public_recipe_browser_recovery_contract_and_assets(self):
        with patch('recipe_api.lookup', side_effect=PublicRecipeConnectionError('temporary fixture', '53329')):
            result = self.payload('/api/details', {'meal_id': '53329'})
        self.assertFalse(result['live'])
        self.assertEqual(result['source'], 'TheMealDB')
        self.assertEqual(result['browser_fallback'], {'meal_id': '53329', 'key': '1'})
        with self.request('/recipe_browser.js') as response:
            policy = response.headers['Content-Security-Policy']
            self.assertIn("connect-src 'self' https://www.themealdb.com https://api.mymemory.translated.net;", policy)
            self.assertNotIn('connect-src *', policy)
            self.assertIn('javascript', response.headers['Content-Type'])

    def test_stock_edit_remove_restore_and_calendar_end_to_end(self):
        lot = self.payload("/api/state")["lots"][0]
        edited = self.payload("/api/stock/edit", {
            "lot_id": lot["id"], "expected_revision": lot["revision"],
            "row": {"name": "豆腐", "quantity": 250, "unit": "g", "location": "冷凍"}})
        self.assertEqual(edited["lot"]["quantity"], 250)
        removed = self.payload("/api/stock/delete", {
            "lot_id": lot["id"], "expected_revision": edited["lot"]["revision"]})
        self.assertEqual(self.payload("/api/state")["lots"], [])
        self.payload("/api/stock/restore", {"event_id": removed["id"]})
        restored = self.payload("/api/state")["lots"][0]
        self.assertEqual((restored["quantity"], restored["location"]), (250, "冷凍"))
        day = today_local().isoformat()
        calendar = self.payload(f"/api/calendar?month={day[:7]}&day={day}")
        self.assertEqual(calendar["timezone"], "Asia/Taipei")
        self.assertEqual({event["kind"] for event in calendar["events"]},
                         {"add", "edit", "delete", "restore"})

    def test_shortage_download_is_png_even_for_closest_dish(self):
        options = {"focus": "豆腐", "servings": 2, "max_buy": 0, "excludes": []}
        plan = self.payload("/api/plan", options)
        self.assertFalse(plan["matched"])
        self.assertTrue(plan["closest"]["missing"])
        with self.request("/api/shopping", {"options": options,
                                             "recipe_id": plan["closest"]["id"]}) as response:
            self.assertEqual(response.headers.get_content_type(), "image/png")
            self.assertIn("shopping-list.png", response.headers["Content-Disposition"])
            content = response.read()
        image = Image.open(io.BytesIO(content))
        self.assertEqual(image.format, "PNG")
        self.assertEqual(image.width, 1080)

    def test_family_book_and_invalid_calendar(self):
        recipes = self.payload("/api/family-recipes")["recipes"]
        special = next(recipe for recipe in recipes if recipe["name"] == "海陸空全餐")
        self.assertEqual(special["source"], "我家的私房菜")
        self.assertTrue(special["family_note"])
        self.assertTrue(special["units"])
        with self.assertRaises(HTTPError) as caught:
            self.payload("/api/calendar?month=2026-99")
        self.assertEqual(caught.exception.code, 400)


if __name__ == "__main__":
    unittest.main()
