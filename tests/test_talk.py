import unittest

from talk import recognize_options


class DinnerConversationTests(unittest.TestCase):
    def test_colloquial_exclusions_use_canonical_ingredients(self):
        for cue in ("不要", "不加", "不放", "不要加", "不要放", "不吃", "排除"):
            with self.subTest(cue=cue):
                options = recognize_options(cue + "雞蛋和花生")
                self.assertEqual(options["excludes"], ["雞蛋", "花生"])
                self.assertEqual(options["focus"], "")

    def test_explicit_dinner_phrases_choose_beef(self):
        for message in ("今晚兩人吃，想用牛肉", "想吃牛肉", "用牛肉做晚餐",
                        "我有牛肉", "牛肉可以做什麼？", "牛肉能煮什麼", "指定牛肉片"):
            with self.subTest(message=message):
                options = recognize_options(message)
                self.assertEqual(options["focus"], "牛肉")
                self.assertEqual(options["servings"], 2)

    def test_positive_request_is_not_accidentally_excluded(self):
        for message in ("不要雞蛋，想吃牛肉", "不要雞蛋想吃牛肉", "想吃牛肉，不放雞蛋",
                        "不吃雞蛋但用牛肉做晚餐", "不要雞蛋用牛肉做晚餐"):
            with self.subTest(message=message):
                options = recognize_options(message)
                self.assertEqual(options["excludes"], ["雞蛋"])
                self.assertEqual(options["focus"], "牛肉")

    def test_explicit_preference_takes_priority_over_inventory_mention(self):
        options = recognize_options("我有牛肉和豆腐，但想吃豆腐")
        self.assertEqual(options["focus"], "豆腐")
        self.assertEqual(options["excludes"], [])

    def test_negated_or_excluded_ingredient_is_not_new_focus(self):
        for message in ("不吃牛肉", "不要用牛肉", "不想吃牛肉", "沒有牛肉",
                        "想吃牛肉，不要牛肉"):
            with self.subTest(message=message):
                self.assertEqual(recognize_options(message)["focus"], "")

    def test_unknown_ingredients_are_not_guessed_as_known_focus(self):
        previous = {"servings": 2, "max_buy": 1, "excludes": [], "focus": "豆腐"}
        for message in ("想吃火星草", "火星草可以做什麼", "想吃牛肉香精", "想吃eggplant"):
            with self.subTest(message=message):
                self.assertEqual(recognize_options(message, previous)["focus"], "豆腐")

    def test_follow_up_preserves_other_conditions_without_mutating_previous(self):
        initial = recognize_options("三位，不加雞蛋，想吃牛肉，最多補買兩種")
        self.assertEqual(initial, {"servings": 3, "max_buy": 2, "excludes": ["雞蛋"], "focus": "牛肉"})
        follow_up = recognize_options("改成四人份", initial)
        self.assertEqual(follow_up, {**initial, "servings": 4})
        self.assertEqual(initial["servings"], 3)
        no_shopping = recognize_options("不要買東西", follow_up)
        self.assertEqual(no_shopping, {**follow_up, "max_buy": 0})

    def test_conditions_can_be_explicitly_cleared(self):
        previous = {"servings": 3, "max_buy": 0, "excludes": ["雞蛋"], "focus": "牛肉"}
        for clear_focus in ("不限食材", "取消指定", "清除指定"):
            with self.subTest(clear_focus=clear_focus):
                cleared = recognize_options(clear_focus + "，取消忌口", previous)
                self.assertEqual(cleared, {**previous, "focus": "", "excludes": []})
        self.assertEqual(previous["excludes"], ["雞蛋"])


if __name__ == "__main__":
    unittest.main()
