import json, os, pathlib
MOCK_DIR = pathlib.Path(os.environ.get("AEGIS_MOCK_DIR", pathlib.Path(__file__).resolve().parents[2] / "contract" / "mocks"))
ORDER = ["baseline", "heatwave_plan_E", "vetoed_plan_B", "storm", "night", "blackout", "line_b_fault"]
def load_all() -> list[dict]:
    return [json.loads((MOCK_DIR / f"mock_state_{n}.json").read_text()) for n in ORDER]
