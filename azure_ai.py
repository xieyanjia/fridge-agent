
import os
import json
from openai import OpenAI


def ask_ai(prompt, data):
    client = OpenAI(
        base_url=os.environ["AZURE_OPENAI_ENDPOINT"],
        api_key=os.environ["AZURE_OPENAI_API_KEY"],
        timeout=90
    )

    response = client.responses.create(
        model=os.environ["AZURE_OPENAI_DEPLOYMENT"],
        instructions=prompt,
        input=json.dumps(data, ensure_ascii=False),
        
    )

    return json.loads(response.output_text)


def understand_request(message, previous=None):
    prompt = """
    You are an intelligent cooking assistant.

    Rules:
    1. Understand natural language and correct typos.
    2. Identify ALL required ingredients.
    3. Identify the number of servings.
    4. Identify the maximum number of ingredients to buy.
    5. Identify excluded ingredients.
    6. Use Traditional Chinese (Taiwan).
    7. Separate required ingredients using the Chinese
       enumeration comma.
    8. Preserve previous preferences unless changed.
    9. Default to 2 servings and max_buy 1.

    Return a JSON object with:
    servings: integer
    focus: string containing all required ingredients
    max_buy: integer
    excludes: array of strings
    """

    return ask_ai(prompt, {
        "message": message,
        "previous": previous or {}
    })


def generate_recipes(options, inventory, allowed_units):
    prompt = """
    You are a professional cooking assistant.

    Generate up to three practical recipes based on
    the user's requirements and available inventory.

    Rules:
    1. Every recipe MUST contain ALL required ingredients.
    2. Never use excluded ingredients.
    3. Prioritize available inventory.
    4. Respect the maximum number of missing ingredients.
    5. Use exact ingredient names and units from allowed_units.
    6. All ingredient quantities must be positive numbers.
    7. Make quantities appropriate for the requested servings.
    8. Provide clear and safe cooking instructions.
    9. Use Traditional Chinese (Taiwan).
    10. Do not invent unreasonable ingredient combinations.
    11. If no suitable recipe exists, return an empty list.

    Return a JSON object with a recipes array.

    Each recipe must have:
    name: string
    minutes: integer
    servings: integer
    ingredients: object mapping ingredient names to quantities
    steps: array of strings

    Return JSON only.
    """

    return ask_ai(prompt, {
        "options": options,
        "inventory": inventory,
        "allowed_units": allowed_units
    }).get("recipes", [])
