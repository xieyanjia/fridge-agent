"""Inspect the actual dinner workflow in Agent Framework DevUI."""
import argparse

from agent_framework_devui import serve
from dotenv import load_dotenv

from kitchen import ROOT, Kitchen
from maf_app import build_plan_workflow, dinner_agent, provider, receipt_agent

if __name__ == "__main__":
    load_dotenv(ROOT / ".env")
    parser = argparse.ArgumentParser(description="啟動冰箱開飯 DevUI")
    parser.add_argument("--port", type=int, default=8080)
    args = parser.parse_args()
    kitchen = Kitchen()
    kitchen.setup(seed=True)
    entities = [build_plan_workflow(kitchen)]
    if provider() is not None:
        entities += [dinner_agent(kitchen), receipt_agent()]
    serve(entities=entities, host="127.0.0.1", port=args.port,
          auto_open=False, instrumentation_enabled=True, auth_enabled=False)
