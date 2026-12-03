"""Offline regression checks for the TheMealDB-only public recipe service."""
import os
import tempfile
import unittest
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import patch
from urllib.error import URLError

import recipe_api
from kitchen import KitchenError


SUCCESS = {"query": "牛肉", "provider": "themealdb", "source": "TheMealDB", "live": True,
           "retrieved": "2026-12-02T12:00:00+08:00",
           "results": [{"id": "52912", "name": "Public beef stew", "source": "TheMealDB"}]}


class RecipeDispatchTests(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        cache_directory = self.stack.enter_context(tempfile.TemporaryDirectory())
        self.stack.enter_context(patch.dict(os.environ, {
            "PANTRY_RECIPE_PROVIDER": "themealdb",
            "PANTRY_RECIPE_CACHE": str(Path(cache_directory) / "recipes.sqlite3"),
            "THEMEALDB_KEY": "cache-dispatch-fixture",
        }))
        self.stack.enter_context(patch("recipe_api.urlopen", side_effect=AssertionError("real network forbidden")))
        self.foreign_imports = []
        original_import = __import__

        def only_allowed_imports(name, globals=None, locals=None, fromlist=(), level=0):
            if name == "recipe_providers" or name.startswith("recipe_providers."):
                self.foreign_imports.append(name)
                raise AssertionError("other public recipe providers must not be imported")
            return original_import(name, globals, locals, fromlist, level)

        self.stack.enter_context(patch("builtins.__import__", side_effect=only_allowed_imports))
        self.clear_cache()
        self.addCleanup(self.clear_cache)

    @staticmethod
    def clear_cache():
        with recipe_api._CACHE_LOCK:
            recipe_api._CACHE.clear()

    def test_default_and_legacy_auto_requests_use_only_themealdb(self):
        os.environ.pop("PANTRY_RECIPE_PROVIDER", None)
        with patch("recipe_api._search_themealdb", return_value=SUCCESS) as lookup:
            for provider in (None, "auto", "themealdb"):
                with self.subTest(provider=provider):
                    self.assertEqual(recipe_api.active_provider(provider), "themealdb")
                    result = recipe_api.search("牛肉", provider)
                    self.assertEqual(result["provider"], "themealdb")
                    self.assertEqual(result["source"], "TheMealDB")
            self.assertEqual(lookup.call_count, 3)
            lookup.assert_called_with("牛肉")
        self.assertEqual(self.foreign_imports, [])

    def test_removed_provider_parameters_are_explicitly_rejected(self):
        with patch("recipe_api._search_themealdb") as lookup:
            for provider in ("cooklang", "recipy"):
                for method in (recipe_api.search, recipe_api.cached_search):
                    with self.subTest(provider=provider, method=method.__name__):
                        with self.assertRaises(KitchenError):
                            method("牛肉", provider)
            lookup.assert_not_called()
        self.assertEqual(self.foreign_imports, [])

    def test_failed_requests_are_retried_and_only_success_is_cached(self):
        failed = {"query": "牛肉", "provider": "themealdb", "source": "TheMealDB",
                  "live": False, "results": [], "error_code": "network"}
        success = {**SUCCESS, "results": [dict(row) for row in SUCCESS["results"]]}
        with patch("recipe_api._search_themealdb", side_effect=[failed, success]) as lookup:
            self.assertFalse(recipe_api.cached_search("牛肉")["live"])
            recovered = recipe_api.cached_search("牛肉")
            self.assertTrue(recovered["live"])
            recovered["results"][0]["name"] = "Changed by caller"
            cached = recipe_api.cached_search("牛肉")
            self.assertEqual(cached["results"][0]["name"], "Public beef stew")
            self.assertEqual(lookup.call_count, 2)

    def test_network_failure_is_not_reported_as_no_recipes(self):
        failures = (URLError("offline fixture"), URLError(TimeoutError("timeout fixture")),
                    URLError(PermissionError("blocked fixture")))
        for error in failures:
            with self.subTest(error=type(error.reason).__name__):
                with patch("recipe_api.fetch", side_effect=error):
                    result = recipe_api.search("牛肉")
                self.assertFalse(result["live"])
                self.assertEqual(result["results"], [])
                self.assertEqual(result["source"], "TheMealDB")
                self.assertIn(result["error_code"], {"network", "timeout", "network_blocked"})
                self.assertRegex(result["message"], "連線|逾時|阻擋")

    def test_removed_prefixed_recipe_ids_are_rejected_without_importing_providers(self):
        with patch("recipe_api.fetch") as fetch:
            for recipe_id in ("cooklang:101", "recipy:202"):
                with self.subTest(recipe_id=recipe_id):
                    with self.assertRaises(KitchenError):
                        recipe_api.lookup(recipe_id)
            fetch.assert_not_called()
        self.assertEqual(self.foreign_imports, [])

    def test_status_exposes_only_themealdb_including_legacy_auto_configuration(self):
        os.environ["PANTRY_RECIPE_PROVIDER"] = "auto"
        status = recipe_api.provider_status()
        self.assertEqual(status["active_provider"], "themealdb")
        self.assertEqual([row["id"] for row in status["providers"]], ["themealdb"])
        self.assertEqual([row["name"] for row in status["providers"]], ["TheMealDB"])
        self.assertTrue(status["providers"][0]["configured"])
        self.assertTrue(recipe_api.provider_configured("themealdb"))
        self.assertFalse(recipe_api.provider_configured("cooklang"))
        self.assertFalse(recipe_api.provider_configured("recipy"))

    def test_legacy_auto_and_default_share_the_same_success_cache(self):
        with patch("recipe_api._search_themealdb", return_value=SUCCESS) as lookup:
            self.assertTrue(recipe_api.cached_search("牛肉", "auto")["live"])
            self.assertEqual(recipe_api.cached_search("牛肉")["source"], "TheMealDB")
            lookup.assert_called_once_with("牛肉")
        self.assertEqual(self.foreign_imports, [])


if __name__ == "__main__":
    unittest.main()
