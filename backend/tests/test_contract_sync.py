import glob, json, pathlib
import pytest
from app.schemas.state import MicrogridState
MOCKS = sorted(glob.glob(str(pathlib.Path(__file__).resolve().parents[2] / "contract" / "mocks" / "*.json")))
@pytest.mark.parametrize("path", MOCKS)
def test_mock_round_trips_through_pydantic(path):
    raw = json.loads(open(path).read())
    assert MicrogridState.model_validate(raw).model_dump(mode="json") == raw
