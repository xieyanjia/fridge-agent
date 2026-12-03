"""Persistent public recipe cache checks using only temporary databases."""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from contextlib import ExitStack
from copy import deepcopy
from pathlib import Path
from unittest.mock import patch
from urllib.error import URLError

import recipe_api
import recipe_cache
from kitchen import KitchenError


SEARCH = {
    "query": "牛肉", "provider": "themealdb", "source": "TheMealDB", "live": True,
    "matches_query": True, "retrieved": "2026-12-02T12:00:00+08:00",
    "results": [{"id": "52912", "name": "Public beef stew", "source": "TheMealDB",
                 "url": "https://www.themealdb.com/meal/52912"}],
}
FAILURE = {"query": "牛肉", "provider": "themealdb", "source": "TheMealDB", "live": False,
           "matches_query": False, "results": [], "error_code": "network", "message": "fixture offline"}
MEAL = {"meals": [{"idMeal": "52912", "strMeal": "Public beef stew", "strIngredient1": "Beef",
                    "strMeasure1": "300g", "strInstructions": "Prepare ingredients.\nCook fully.",
                    "strSource": "https://example.org/public-beef-stew"}]}


class RecipeCacheTests(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        directory = self.stack.enter_context(tempfile.TemporaryDirectory())
        self.path = Path(directory) / "public-recipes.sqlite3"
        self.stack.enter_context(patch.dict(os.environ, {
            "PANTRY_RECIPE_PROVIDER": "themealdb", "PANTRY_RECIPE_CACHE": str(self.path),
            "THEMEALDB_KEY": "first-test-key",
        }))
        self.stack.enter_context(patch("recipe_api.urlopen", side_effect=AssertionError("real network forbidden")))
        self.epoch = 1_800_000_000.0
        self.clock = self.stack.enter_context(patch("recipe_cache.now", return_value=self.epoch))
        self.clear_memory()
        self.addCleanup(self.clear_memory)

    @staticmethod
    def clear_memory():
        with recipe_api._CACHE_LOCK:
            recipe_api._CACHE.clear()

    def seed_search(self):
        with patch("recipe_api._search_themealdb", return_value=deepcopy(SEARCH)) as online:
            result = recipe_api.cached_search("牛肉")
        self.assertTrue(result["live"])
        online.assert_called_once()
        return result

    def test_fresh_search_survives_memory_clear_and_python_restart(self):
        self.seed_search()
        self.clear_memory()
        self.clock.return_value = self.epoch + 5 * 3600
        with patch("recipe_api._search_themealdb", side_effect=AssertionError("fresh cache must avoid network")):
            cached = recipe_api.cached_search("牛肉")
        self.assertFalse(cached["live"])
        self.assertTrue(cached["cached"])
        self.assertEqual(cached["cache_status"], "fresh")
        self.assertEqual(cached["retrieved"], SEARCH["retrieved"])
        self.assertEqual(cached["results"], SEARCH["results"])

        script = """import json
from unittest.mock import patch
import recipe_api
with patch('recipe_cache.now', return_value=1800018000.0), patch('recipe_api._search_themealdb', side_effect=AssertionError('restart must reuse cache')):
    print(json.dumps(recipe_api.cached_search('牛肉'), ensure_ascii=False))
"""
        environment = {**os.environ, "PYTHONIOENCODING": "utf-8"}
        child = subprocess.run([sys.executable, "-c", script], cwd=Path(recipe_api.__file__).parent,
                               env=environment, capture_output=True, text=True, encoding="utf-8",
                               timeout=15, check=True)
        restarted = json.loads(child.stdout)
        self.assertTrue(restarted["cached"])
        self.assertFalse(restarted["live"])
        self.assertEqual(restarted["cache_status"], "fresh")
        self.assertEqual(restarted["results"], SEARCH["results"])
        self.assertEqual(restarted["retrieved"], SEARCH["retrieved"])

    def test_expired_search_keeps_known_results_if_refresh_fails(self):
        self.seed_search()
        self.clear_memory()
        self.clock.return_value = self.epoch + 7 * 3600
        with patch("recipe_api._search_themealdb", return_value=deepcopy(FAILURE)) as refresh:
            cached = recipe_api.cached_search("牛肉")
        refresh.assert_called_once()
        self.assertFalse(cached["live"])
        self.assertTrue(cached["cached"])
        self.assertEqual(cached["cache_status"], "stale")
        self.assertEqual(cached["results"], SEARCH["results"])
        self.assertEqual(cached["retrieved"], SEARCH["retrieved"])

    def test_search_older_than_30_days_is_not_presented_as_current_food(self):
        self.seed_search()
        self.clear_memory()
        self.clock.return_value = self.epoch + 31 * 86400
        with patch("recipe_api._search_themealdb", return_value=deepcopy(FAILURE)) as refresh:
            result = recipe_api.cached_search("牛肉")
        refresh.assert_called_once()
        self.assertFalse(result["live"])
        self.assertFalse(result.get("cached", False))
        self.assertEqual(result["results"], [])

    def test_cold_failure_does_not_create_recipes_or_prevent_retry(self):
        with patch("recipe_api._search_themealdb", side_effect=[deepcopy(FAILURE), deepcopy(SEARCH)]) as online:
            failed = recipe_api.cached_search("牛肉")
            self.assertEqual(failed["results"], [])
            self.assertFalse(failed.get("cached", False))
            self.clear_memory()
            recovered = recipe_api.cached_search("牛肉")
        self.assertTrue(recovered["live"])
        self.assertEqual(online.call_count, 2)

    def test_saved_details_open_offline_fresh_then_stale_but_expire_after_30_days(self):
        with patch("recipe_api.fetch", return_value=deepcopy(MEAL)) as online:
            original = recipe_api.lookup("52912")
        online.assert_called_once_with("lookup", i="52912")
        self.assertEqual(original["steps"], ["Prepare ingredients.", "Cook fully."])
        self.clear_memory()

        self.clock.return_value = self.epoch + 23 * 3600
        with patch("recipe_api.fetch", side_effect=URLError("offline fixture")) as online:
            fresh = recipe_api.lookup("52912")
        online.assert_not_called()
        self.assertTrue(fresh["cached"])
        self.assertFalse(fresh["live"])
        self.assertEqual(fresh["cache_status"], "fresh")
        self.assertEqual(fresh["steps"], original["steps"])

        self.clock.return_value = self.epoch + 25 * 3600
        with patch("recipe_api.fetch", side_effect=URLError("offline fixture")) as online:
            stale = recipe_api.lookup("52912")
        online.assert_called_once()
        self.assertTrue(stale["cached"])
        self.assertEqual(stale["cache_status"], "stale")
        self.assertEqual(stale["ingredients"], original["ingredients"])

        self.clock.return_value = self.epoch + 31 * 86400
        with patch("recipe_api.fetch", side_effect=URLError("offline fixture")):
            with self.assertRaises(KitchenError):
                recipe_api.lookup("52912")

    def test_api_keys_have_isolated_cache_entries_and_are_not_stored_verbatim(self):
        self.seed_search()
        first_key = recipe_cache.cache_key("search", {"ingredient": "beef"})
        self.clear_memory()
        os.environ["THEMEALDB_KEY"] = "second-test-key"
        self.assertNotEqual(first_key, recipe_cache.cache_key("search", {"ingredient": "beef"}))
        with patch("recipe_api._search_themealdb", return_value=deepcopy(FAILURE)) as online:
            result = recipe_api.cached_search("牛肉")
        online.assert_called_once()
        self.assertEqual(result["results"], [])
        self.assertFalse(result.get("cached", False))

        os.environ["THEMEALDB_KEY"] = "first-test-key"
        with patch("recipe_api._search_themealdb", side_effect=AssertionError("original key must retain cache")):
            self.assertEqual(recipe_api.cached_search("牛肉")["results"], SEARCH["results"])
        database = self.path.read_bytes()
        self.assertNotIn(b"first-test-key", database)
        self.assertNotIn(b"second-test-key", database)

    def test_returned_search_and_detail_objects_do_not_mutate_saved_cache(self):
        self.seed_search()
        with patch("recipe_api._search_themealdb", side_effect=AssertionError("fresh cache should be used")):
            first = recipe_api.cached_search("牛肉")
            first["results"][0]["name"] = "caller changed name"
            self.clear_memory()
            self.assertEqual(recipe_api.cached_search("牛肉")["results"], SEARCH["results"])
        with patch("recipe_api.fetch", return_value=deepcopy(MEAL)):
            recipe_api.lookup("52912")
        with patch("recipe_api.fetch", side_effect=AssertionError("fresh detail should be used")):
            first = recipe_api.lookup("52912")
            first["steps"].append("caller changed steps")
            self.clear_memory()
            self.assertEqual(recipe_api.lookup("52912")["steps"], ["Prepare ingredients.", "Cook fully."])

    def test_corrupt_or_unwritable_cache_never_hides_successful_online_results(self):
        for broken in ("corrupt", "directory"):
            with self.subTest(broken=broken):
                path = self.path.with_name(broken + ".sqlite3")
                if broken == "corrupt":
                    path.write_bytes(b"not a sqlite database")
                else:
                    path.mkdir()
                os.environ["PANTRY_RECIPE_CACHE"] = str(path)
                self.clear_memory()
                with patch("recipe_api._search_themealdb", return_value=deepcopy(SEARCH)):
                    result = recipe_api.cached_search("牛肉")
                self.assertTrue(result["live"])
                self.assertEqual(result["results"], SEARCH["results"])
                with patch("recipe_api.fetch", return_value=deepcopy(MEAL)):
                    detail = recipe_api.lookup("52912")
                self.assertEqual(detail["name"], "Public beef stew")
                self.assertEqual(detail["source"], "TheMealDB")


if __name__ == "__main__":
    unittest.main()
