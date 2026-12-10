from fastapi.testclient import TestClient
from app.main import app
client = TestClient(app)
def test_health(): assert client.get("/health").json()["ok"] is True
def test_state_matches_contract_shape():
    body = client.get("/state").json()
    assert body["sim_hour"] == 14.85 and "active_replay_id" in body
def test_ws_tick_and_speed_change():
    with client.websocket_connect("/ws") as ws:
        first = ws.receive_json()
        assert first["type"] == "state_tick" and first["sim_speed"] == 1.0
        ws.send_json({"type": "clock_control", "action": "set_speed", "sim_speed": 5.0})
        assert any(ws.receive_json()["sim_speed"] == 5.0 for _ in range(3))
