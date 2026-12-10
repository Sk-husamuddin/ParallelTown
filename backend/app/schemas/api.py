from app.schemas.state import MicrogridState


class StateResponse(MicrogridState):
    active_replay_id: str | None = None
    sim_clock_speed: float = 1.0
