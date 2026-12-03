"""Local stdio MCP for the two project-owned data files."""
from __future__ import annotations

import json

from mcp.server.fastmcp import FastMCP

from kitchen import DATA

server = FastMCP("Fridge Data")


@server.tool()
def read_recipe_catalog() -> str:
    """Read this family's private recipes, with distinctive names and measured ingredients."""
    return (DATA / "recipes.json").read_text(encoding="utf-8")


@server.tool()
def read_ingredient_dictionary() -> str:
    """Read the list of canonical ingredient names and supported units."""
    original = json.loads((DATA / "ingredients.json").read_text(encoding="utf-8"))
    return json.dumps(original, ensure_ascii=False)


if __name__ == "__main__":
    server.run(transport="stdio")
