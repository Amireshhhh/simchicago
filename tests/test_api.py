import numpy as np
import pytest
from fastapi.testclient import TestClient

from simchi.api.app import RUNS, app
from simchi.pipeline import run
from simchi.sim.engine import SimConfig


@pytest.fixture(scope="module")
def client(built):
    run(built, SimConfig(n_days=1, seed=9, incident_mode="replay"), RUNS / "pytest_api")
    return TestClient(app)


def test_health_and_runs(client):
    assert client.get("/health").json() == {"ok": True}
    assert "pytest_api" in client.get("/runs").json()


def test_agent_and_positions(client):
    a = client.get("/runs/pytest_api/agents/0").json()
    assert a["label"] == "simulated" and a["segments"]
    seg = [s for s in a["segments"] if s["kind"] == "home"][0]
    p = client.get("/runs/pytest_api/positions", params={"t": seg["t0"] + 1e-3}).json()
    assert np.allclose(p["xy"][0], [seg["x0"], seg["y0"]], atol=0.1)


def test_rejects_bad_run_id(client):
    assert client.get("/runs/..%2Fetc/daily").status_code in (400, 404)


def test_write_guard_token_loopback_and_rate_limit(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient as TC

    from simchi.api import app as A

    probe = FastAPI()

    @probe.post("/w", dependencies=[A.Depends(A.write_guard)])
    def w():
        return {"ok": True}

    A._hits.clear()
    monkeypatch.delenv("SIMCHI_API_TOKEN", raising=False)
    assert TC(probe).post("/w").status_code == 200                                  # loopback, no token configured
    assert TC(probe, client=("203.0.113.5", 5000)).post("/w").status_code == 403     # remote, no token configured
    monkeypatch.setenv("SIMCHI_API_TOKEN", "s3cret")
    remote = TC(probe, client=("203.0.113.5", 5000))
    assert remote.post("/w").status_code == 401
    assert remote.post("/w", headers={"Authorization": "Bearer wrong"}).status_code == 401
    assert remote.post("/w", headers={"Authorization": "Bearer s3cret"}).status_code == 200
    monkeypatch.setenv("SIMCHI_API_WRITE_LIMIT", "3")
    A._hits.clear()
    codes = [remote.post("/w", headers={"Authorization": "Bearer s3cret"}).status_code for _ in range(4)]
    assert codes == [200, 200, 200, 429]
    r = remote.post("/w", headers={"Authorization": "Bearer s3cret"})
    assert r.status_code == 429 and int(r.headers["Retry-After"]) >= 1
    A._hits.clear()


def test_scenarios_and_experiments_routes_are_guarded(monkeypatch):
    from fastapi.testclient import TestClient as TC

    from simchi.api import app as A
    monkeypatch.delenv("SIMCHI_API_TOKEN", raising=False)
    A._hits.clear()
    remote = TC(A.app, client=("203.0.113.9", 5000))
    assert remote.post("/scenarios", json={"name": "x"}).status_code == 403
    assert remote.post("/experiments", json={"spec": {}}).status_code == 403
    monkeypatch.setenv("SIMCHI_API_MAX_JOBS", "0")
    import tomllib
    spec = tomllib.loads((A.REPORTS.parent / "configs/experiments/remote_work.toml").read_text()) | {"name": "guard_probe"}
    r = TC(A.app).post("/experiments", json={"spec": spec})
    assert r.status_code == 429 and "guard_probe" not in A._jobs              # job cap reached: never queued
    A._hits.clear()
