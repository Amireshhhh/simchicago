"""HTTP API: runs, agents, positions, scenarios and experiments; serves the viewer at /."""

from __future__ import annotations

import hmac
import json
import os
import re
import threading
import time
from collections import deque
from functools import lru_cache
from pathlib import Path

import numpy as np
from fastapi import BackgroundTasks, Depends, FastAPI, HTTPException, Request
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from simchi import __version__
from simchi.behavior.schedule import KINDS
from simchi.paths import REPORTS, RUNS, VIEWER
from simchi.sim.engine import INCIDENT_MODES, MODE_NAMES

RUN_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
app = FastAPI(title="SimChicago", version=__version__,
              description="Individual-level simulation of daily life in Chicago. All agents are synthetic.")
_lock = threading.Lock()
_jobs: dict = {}

# ---------------------------------------------------------------- write guard (POST /scenarios, /experiments)
# With SIMCHI_API_TOKEN set, a write needs "Authorization: Bearer <token>". Without it, writes are accepted only
# from the loopback interface (the default `serve --host 127.0.0.1`). Each client may make at most
# SIMCHI_API_WRITE_LIMIT writes per SIMCHI_API_WRITE_WINDOW_S seconds (default 10 per 60 s), and at most
# SIMCHI_API_MAX_JOBS experiments may be queued or running at once (default 2).
LOOPBACK = {"127.0.0.1", "::1", "localhost", "testclient"}
_hits: dict[str, deque] = {}


def _env_int(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, default))
    except ValueError:
        return default


def write_guard(request: Request) -> str:
    host = request.client.host if request.client else ""
    token = os.environ.get("SIMCHI_API_TOKEN", "")
    if token:
        got = request.headers.get("authorization", "")
        if not hmac.compare_digest(got.encode(), f"Bearer {token}".encode()):
            raise HTTPException(401, "a valid 'Authorization: Bearer <SIMCHI_API_TOKEN>' header is required", headers={"WWW-Authenticate": "Bearer"})
    elif host not in LOOPBACK:
        raise HTTPException(403, "writes are accepted only from this machine unless SIMCHI_API_TOKEN is set")
    limit, window = _env_int("SIMCHI_API_WRITE_LIMIT", 10), _env_int("SIMCHI_API_WRITE_WINDOW_S", 60)
    now = time.monotonic()
    with _lock:
        q = _hits.setdefault(host, deque())
        while q and now - q[0] >= window:
            q.popleft()
        if len(q) >= limit:
            raise HTTPException(429, f"at most {limit} writes per {window} s", headers={"Retry-After": str(int(window - (now - q[0])) + 1)})
        q.append(now)
    return host


def _built():
    from simchi.pipeline import build
    with _lock:
        if not hasattr(_built, "value"):
            _built.value = build(2000, 1)
        return _built.value


def _run_dir(run_id: str) -> Path:
    if not RUN_ID.match(run_id):
        raise HTTPException(400, "run ids may only contain letters, digits, '_' and '-'")
    d = RUNS / run_id
    if not (d / "run.json").exists():
        raise HTTPException(404, f"no run {run_id!r}")
    return d


@lru_cache(maxsize=16)
def _segments(run_dir: str, mtime: float):
    z = np.load(Path(run_dir) / "segments.npz")
    s = {k: z[k] for k in z.files}
    order = np.lexsort((s["day"] * 1440 + s["t0"], s["pid"]))
    return {k: v[order] for k, v in s.items()}


def _load_segments(d: Path):
    return _segments(str(d), (d / "segments.npz").stat().st_mtime)


@app.get("/health")
def health():
    return {"ok": True}


@app.get("/runs")
def runs():
    if not RUNS.exists():
        return []
    return sorted(p.name for p in RUNS.iterdir() if (p / "run.json").exists() and not p.name.startswith("."))


@app.get("/runs/{run_id}")
def run_info(run_id: str):
    with open(_run_dir(run_id) / "run.json") as f:
        return json.load(f)


@app.get("/runs/{run_id}/daily")
def run_daily(run_id: str):
    return run_info(run_id)["daily"]


@app.get("/runs/{run_id}/agents/{pid}")
def agent(run_id: str, pid: int):
    d = _run_dir(run_id)
    s = _load_segments(d)
    P = _built().persons
    if not 0 <= pid < len(P):
        raise HTTPException(404, f"no agent {pid}")
    r = P.iloc[pid]
    idx = np.flatnonzero(s["pid"] == pid)
    segs = [{"day": int(s["day"][k]), "t0": float(s["day"][k] * 1440 + s["t0"][k]), "t1": float(s["day"][k] * 1440 + s["t1"][k]),
             "kind": KINDS[int(s["kind"][k])], "mode": MODE_NAMES[int(s["mode"][k])] or None,
             "x0": float(s["x0"][k]), "y0": float(s["z0"][k]), "x1": float(s["x1"][k]), "y1": float(s["z1"][k])} for k in idx]
    return {"pid": pid, "label": "simulated", "area": int(r["area"]), "age": int(r["age"]), "role": r["role"],
            "labor": int(r["labor"]), "hh_id": r["hh_id"], "weight": float(r["weight"]), "segments": segs}


@app.get("/runs/{run_id}/positions")
def positions(run_id: str, t: float):
    """Position of every agent at t minutes after the start of the run."""
    s = _load_segments(_run_dir(run_id))
    day, tt = int(t // 1440), t % 1440
    m = s["day"] == day
    t0, t1 = s["t0"][m], s["t1"][m]
    live = (t0 <= tt) & (tt < t1)
    n = int(s["pid"].max()) + 1
    xy = np.full((n, 2), np.nan)
    k = np.flatnonzero(m)[live]
    f = np.clip((tt - s["t0"][k]) / np.maximum(s["t1"][k] - s["t0"][k], 1e-9), 0, 1)
    xy[s["pid"][k], 0] = s["x0"][k] + f * (s["x1"][k] - s["x0"][k])
    xy[s["pid"][k], 1] = s["z0"][k] + f * (s["z1"][k] - s["z0"][k])
    kind = np.full(n, -1)
    kind[s["pid"][k]] = s["kind"][k]
    return {"t": t, "xy": np.round(xy, 1).tolist(), "kind": [KINDS[i] if i >= 0 else None for i in kind]}


class ScenarioRequest(BaseModel):
    name: str = Field(..., pattern=r"^[A-Za-z0-9_-]{1,64}$")
    incident_mode: str = "both"
    n_days: int = Field(7, ge=1, le=28)
    seed: int = 1
    start_date: str = "2020-10-05"
    safety_overrides: dict = {}
    set: dict = Field({}, description="dotted SimConfig settings, e.g. {'wfh_multiplier': 2}")


@app.post("/scenarios", dependencies=[Depends(write_guard)])
def scenario(req: ScenarioRequest):
    from simchi.experiments import make_config
    from simchi.pipeline import run
    if req.incident_mode not in INCIDENT_MODES:
        raise HTTPException(400, f"incident_mode must be one of {INCIDENT_MODES}")
    base = {"incident_mode": req.incident_mode, "n_days": req.n_days, "start_date": req.start_date}
    overrides = {**{f"safety.{k}": v for k, v in req.safety_overrides.items()}, **req.set}
    try:
        cfg = make_config(base, overrides, req.seed)
    except (KeyError, ValueError, TypeError) as e:
        raise HTTPException(400, str(e)) from None
    sim = run(_built(), cfg, RUNS / req.name)
    return {"run": req.name, "daily": sim.daily}


class ExperimentRequest(BaseModel):
    spec: dict = Field(..., description="an experiment in the same shape as configs/experiments/*.toml")
    workers: int | None = None


def _run_job(name, spec, workers):
    from simchi.experiments import Experiment, run_experiment
    try:
        _jobs[name] = {"status": "running"}
        res = run_experiment(Experiment.from_dict(spec), workers=workers, built=_built(), progress=lambda m: None)
        _jobs[name] = {"status": "done", "outdir": res["outdir"]}
    except Exception as e:  # reported through GET /experiments/{name}
        _jobs[name] = {"status": "failed", "error": f"{type(e).__name__}: {e}"}


@app.post("/experiments", status_code=202, dependencies=[Depends(write_guard)])
def experiment(req: ExperimentRequest, tasks: BackgroundTasks):
    from simchi.experiments import Experiment
    try:
        exp = Experiment.from_dict(req.spec)
    except (KeyError, ValueError, TypeError) as e:
        raise HTTPException(400, str(e)) from None
    if not RUN_ID.match(exp.name):
        raise HTTPException(400, "experiment names may only contain letters, digits, '_' and '-'")
    with _lock:
        active = sum(j.get("status") in ("queued", "running") for j in _jobs.values())
        if active >= _env_int("SIMCHI_API_MAX_JOBS", 2):
            raise HTTPException(429, "too many experiments queued or running; retry when one finishes")
        if _jobs.get(exp.name, {}).get("status") in ("queued", "running"):
            raise HTTPException(409, f"experiment {exp.name} is already queued or running")
        _jobs[exp.name] = {"status": "queued"}
    tasks.add_task(_run_job, exp.name, req.spec, req.workers)
    return {"experiment": exp.name, "status": "queued"}


@app.get("/experiments")
def experiments():
    root = REPORTS / "experiments"
    done = sorted(p.name for p in root.iterdir() if (p / "experiment.json").exists()) if root.exists() else []
    return {"finished": done, "jobs": _jobs}


@app.get("/experiments/{name}")
def experiment_result(name: str):
    if not RUN_ID.match(name):
        raise HTTPException(400, "bad experiment name")
    path = REPORTS / "experiments" / name / "experiment.json"
    if path.exists():
        with open(path) as f:
            return json.load(f)
    if name in _jobs:
        return _jobs[name]
    raise HTTPException(404, f"no experiment {name!r}")


_dist = VIEWER / "dist"
if (_dist / "index.html").exists():
    app.mount("/assets", StaticFiles(directory=_dist), name="viewer")

    @app.get("/", include_in_schema=False)
    def index():
        return FileResponse(_dist / "index.html")

    @app.get("/{path:path}", include_in_schema=False)
    def viewer_file(path: str):
        f = (_dist / path).resolve()
        if not str(f).startswith(str(_dist.resolve())) or not f.is_file():
            raise HTTPException(404)
        return FileResponse(f)
