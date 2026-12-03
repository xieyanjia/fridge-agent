"""The download must be an image of the exact shopping shortage."""
import io
import unittest
from datetime import date

from PIL import Image

from shopping_card import shopping_png


class ShoppingCardTests(unittest.TestCase):
    def menu(self, missing=None):
        return {"name": "媽媽的夕陽豆腐鍋", "servings": 2,
                "missing": missing if missing is not None else [
                    {"name": "豆腐", "quantity": 180, "unit": "g"},
                    {"name": "番茄", "quantity": 200, "unit": "g"}],
                "source": "我家的私房菜"}

    def test_download_is_full_size_png(self):
        result = shopping_png(self.menu(), date(2026, 12, 2))
        self.assertTrue(result.startswith(b"\x89PNG\r\n\x1a\n"))
        image = Image.open(io.BytesIO(result))
        self.assertEqual(image.format, "PNG")
        self.assertEqual(image.width, 1080)
        self.assertGreaterEqual(image.height, 1040)
        self.assertGreater(len(result), 10_000)

    def test_long_names_and_many_items_expand_the_card(self):
        short = Image.open(io.BytesIO(shopping_png(self.menu(), "2026-12-02")))
        menu = self.menu([{"name": "需要另外購買的有機在地小農新鮮綜合蔬菜" * 2,
                           "quantity": index + 0.5, "unit": "g"} for index in range(25)])
        menu["name"] = "海陸空全家圍爐特製清甜暖心私房鍋" * 3
        expanded = Image.open(io.BytesIO(shopping_png(menu, "2026-12-02")))
        self.assertEqual(expanded.width, 1080)
        self.assertGreater(expanded.height, short.height + 2500)
        expanded.verify()

    def test_empty_shortage_is_still_a_valid_note(self):
        result = shopping_png(self.menu([]), date(2026, 12, 2))
        image = Image.open(io.BytesIO(result))
        self.assertEqual(image.width, 1080)
        image.verify()

    def test_invalid_or_unbounded_rows_are_not_silently_changed(self):
        with self.assertRaises(ValueError):
            shopping_png(self.menu([{"name": "豆腐", "quantity": -1, "unit": "g"}]))
        with self.assertRaises(ValueError):
            shopping_png(self.menu([{"name": "豆腐", "quantity": 1, "unit": "g"}] * 26))


if __name__ == "__main__":
    unittest.main()
