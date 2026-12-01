"""Streamable HTTP MCP for public recipe queries."""
from __future__ import annotations

import json
import os

from dotenv import load_dotenv
from mcp.server.fastmcp import FastMCP

import recipe_api
from kitchen import ROOT

load_dotenv(ROOT / ".env")
server = FastMCP("Public Recipe Search", host="127.0.0.1",
                 port=int(os.getenv("PANTRY_MCP_PORT", "8765")), json_response=True)


@server.tool()
def find_public_recipes(ingredient_name: str) -> str:
    """Search TheMealDB using one public ingredient name, such as 豆腐 or 雞胸肉."""
    return json.dumps(recipe_api.search(ingredient_name), ensure_ascii=False)


@server.tool()
def public_recipe_details(meal_id: str) -> str:
    """Look up the public ingredients and measurements for a TheMealDB recipe."""
    return json.dumps(recipe_api.lookup(meal_id), ensure_ascii=False)


if __name__ == "__main__":
    server.run(transport="streamable-http")
