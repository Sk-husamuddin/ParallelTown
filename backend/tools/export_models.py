"""Regenerate app/schemas/state.py from contract/api_contract.json.
Run from backend/:  python tools/export_models.py"""
import json, subprocess, sys, pathlib
ROOT = pathlib.Path(__file__).resolve().parents[2]
contract = json.loads((ROOT / "contract" / "api_contract.json").read_text())
schema = contract["schemas"]["MicrogridState"]
tmp = ROOT / "backend" / "tools" / "_microgrid_state.schema.json"
tmp.write_text(json.dumps(schema, indent=2))
out = ROOT / "backend" / "app" / "schemas" / "state.py"
subprocess.run([sys.executable, "-m", "datamodel_code_generator", "--input", str(tmp), "--input-file-type", "jsonschema",
                "--output", str(out), "--output-model-type", "pydantic_v2.BaseModel", "--class-name", "MicrogridState",
                "--disable-timestamp"], check=True)
tmp.unlink()
print("wrote", out)
