"""simchi.findings.cta on constructed data: every formula checked against hand-computed values."""
import ast
import gzip
import io
import json
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from simchi.findings.cta import archive as A
from simchi.findings.cta import build, congestion, crashes, ridership, trains, wait

PKG = Path(A.__file__).parent


def _gz(path: Path, df: pd.DataFrame):
    with gzip.open(path, "wt") as fh:
        df.to_csv(fh, index=False)


def test_files_match_only_their_prefix(tmp_path):
    for n in ["stats-2026-11-01.csv.gz", "stats2-2026-11-02.csv.gz", "stats2-2026-11-01.csv.gz", "train_station_headways-2026-11-01.csv.gz",
              "train_station_headways2-2026-11-01.csv.gz", "cong_hour.csv.gz"]:
        (tmp_path / n).write_bytes(b"")
    assert [p.name for p in A.files(tmp_path, "stats2")] == ["stats2-2026-11-01.csv.gz", "stats2-2026-11-02.csv.gz"]
    assert [p.name for p in A.files(tmp_path, "stats")] == ["stats-2026-11-01.csv.gz"]
    assert [p.name for p in A.files(tmp_path, "train_station_headways2")] == ["train_station_headways2-2026-11-01.csv.gz"]


def test_archive_dir_order(monkeypatch, tmp_path):
    monkeypatch.setenv("SIMCHI_ARCHIVE", str(tmp_path / "env"))
    assert A.archive_dir("x") == Path("x")
    assert A.archive_dir() == tmp_path / "env"
    monkeypatch.delenv("SIMCHI_ARCHIVE")
    assert A.archive_dir().name == ".archive"


def test_traversals_service_date_shift(tmp_path):
    _gz(tmp_path / "traversals-2026-11-17.csv.gz", pd.DataFrame(
        {"route": ["1", "1"], "direction": [0, 0], "seg": [1, 1], "hour": [17, 18], "run_time_s": [60, 70], "date": ["2026-11-17"] * 2}))
    T = A.traversals(tmp_path, {"2026-11-17": "weekday", "2026-11-16": "weekday"})
    assert T.cdate.tolist() == ["2026-11-17", "2026-11-16"]


def test_manifest_sha256(tmp_path):
    p = tmp_path / "a.csv.gz"
    p.write_bytes(b"abc")
    assert A.manifest([p]) == [{"name": "a.csv.gz", "bytes": 3, "sha256": "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"}]


def test_download_never_replaces(tmp_path, monkeypatch):
    (tmp_path / "stats2-2026-11-01.csv.gz").write_bytes(b"old")
    calls = []

    class R(io.BytesIO):
        def __enter__(self): return self
        def __exit__(self, *a): return False

    def urlopen(req, timeout=0):
        u = req.full_url
        calls.append(u)
        if "releases?" in u:
            return R(json.dumps([{"id": 7, "tag_name": "history-2026"}, {"id": 8, "tag_name": "v1"}]).encode() if u.endswith("&page=1") else b"[]")
        if "/releases/7/assets" in u:
            return R(json.dumps([{"name": "stats2-2026-11-01.csv.gz", "url": "https://x/U1"}, {"name": "stats2-2026-11-02.csv.gz", "url": "https://x/U2"},
                                 {"name": "vehicles-2026-11-01.csv.gz", "url": "https://x/U3"}]).encode() if u.endswith("&page=1") else b"[]")
        return R(b"new-" + u.encode())

    monkeypatch.setattr(A.urllib.request, "urlopen", urlopen)
    got = A.download(tmp_path, "o/r", token="t")
    assert got == ["stats2-2026-11-02.csv.gz"]
    assert (tmp_path / "stats2-2026-11-01.csv.gz").read_bytes() == b"old"
    assert (tmp_path / "stats2-2026-11-02.csv.gz").read_bytes() == b"new-https://x/U2"
    assert not any("releases/8" in c for c in calls) and "https://x/U3" not in calls


def _trav():
    rows = []
    for d in range(5):
        date = f"2026-11-{16 + d:02d}"
        for k in range(20):
            rows.append(("1", 0, 1, 22, 60.0, date))       # evening reference: 60 s
            rows.append(("1", 0, 1, 16, 100.0, date))      # 16h: 100 s
            rows.append(("1", 0, 1, 10, 50.0 if k % 2 else 70.0, date))  # 10h: median 60 -> 0 delay
    T = pd.DataFrame(rows, columns=["route", "direction", "seg", "hour", "run_time_s", "cdate"])
    T["day"] = "weekday"
    return T


def test_congestion_per_bus_delay():
    T = _trav()
    svc = pd.DataFrame({"route": ["1", "1", "1"], "direction": [0, 0, 0], "day": ["weekday"] * 3, "hour": [16, 10, 22], "trips": [6, 2, 1]})
    segs = pd.DataFrame({"route": ["1"], "direction": [0], "seg": [1], "length": [400.0], "stops": [1], "s0": [0.0], "s1": [400.0]})
    x = congestion.hourly(T, svc, segs)
    d16 = x[x.hour == 16].iloc[0]
    assert d16.delay_s == 40 and d16.bus_h == pytest.approx(6 * 40 / 3600)
    assert x[x.hour == 10].iloc[0].delay_s == 0
    # (6*40 + 2*0) / (6*400 + 2*400) * 1000 over 6-20h
    s = congestion.summary(T, x)
    assert s["per_bus_s_per_km_6_20"] == pytest.approx(round(240 / 3200 * 1000, 2))
    assert s["peak_hour"] == 16 and s["peak_per_bus_s_per_km"] == 100.0 and s["weekdays_used"] == 5
    # fewer than 5 dates: dropped
    assert congestion.hourly(T[T.cdate < "2026-11-20"], svc, segs).empty


def test_wait_cells_formulas():
    c = pd.DataFrame({"route": "1", "mode": "bus", "direction": 0, "day": "weekday", "hour": 8, "date": [f"d{i}" for i in range(4)],
                      "h_n": 10, "h_sum": 100.0, "h_sumsq": 1200.0, "n_bunch": 1, "n_gap": 0, "sched_trips": 6.0, "polls": 60})
    g = wait.cells(c)
    r = g.iloc[0]
    assert r.AWT == pytest.approx(4800 / 800) and r.SWT == pytest.approx(5) and r.EWT == pytest.approx(1) and r.EH == 10
    assert wait.cells(c.assign(polls=29)).empty                    # coverage 29/60 < 0.5
    assert wait.cells(c.iloc[:3]).empty                            # 30 headways from 3 dates


def test_speed_k_uniform_is_one_and_heterogeneous_above_one():
    x = pd.DataFrame({"route": "1", "direction": 0, "hour": 8, "seg": range(6), "length": 400.0, "med": 60.0})
    K = wait.speed_k(x)
    assert K.k.iloc[0] == pytest.approx(1) and K.kmean.iloc[0] == pytest.approx(1)
    x2 = x.assign(med=[40, 40, 40, 120, 120, 120])
    v = 400 / np.array([40, 40, 40, 120, 120, 120.0]); w = np.array([40, 40, 40, 120, 120, 120.0])
    Ev, Ev2 = np.average(v, weights=w), np.average(v ** 2, weights=w)
    assert wait.speed_k(x2).k.iloc[0] == pytest.approx(Ev2 / Ev / (400 / 120))
    assert wait.speed_k(x.iloc[:4]).empty


def test_add_riders_allocates_by_scheduled_trips():
    g = pd.DataFrame({"route": ["1", "1"], "direction": [0, 1], "hour": [8, 8]})
    svc = pd.DataFrame({"route": "1", "direction": [0, 1, 0], "day": "weekday", "hour": [8, 8, 9], "trips": [2, 1, 1]})
    out = wait.add_riders(g, pd.Series({"1": 400.0}), svc)
    assert out.riders.tolist() == [200.0, 100.0]


def test_crash_cells_count_each_site_once_across_directions_and_routes():
    # a 1000 m east-west street, both directions of route A and one direction of route B on it
    line = [[0.0, 250.0], [1000.0, 250.0]]
    lines = {("A", 0, 1): line, ("A", 1, 1): line[::-1], ("B", 0, 1): line}
    x = pd.DataFrame({"route": ["A", "A", "B"], "direction": [0, 1, 0], "seg": [1, 1, 1], "hour": 8, "trips": [4, 4, 2],
                      "delay_s": [40.0, 20.0, 10.0], "length": 1000.0})
    sites = pd.DataFrame({"ka_train": [3, 5, 7], "ka_2025": [1, 0, 2], "type": ["segment", "intersection", "segment"], "length_m": [100.0, 0.0, 50.0]})
    sx, sz = np.array([100.0, 600.0, 3000.0]), np.array([255.0, 250.0, 250.0])
    near = crashes.footprint(sites, sx, sz, list(lines.values()))
    assert near.tolist() == [True, True, False]
    C = crashes.cell_table(x, lines, sites, sx, sz, near).sort_values("i").reset_index(drop=True)
    assert len(C) == 2 and C.pieces.tolist() == [3, 3] and C.street_len_m.tolist() == [500.0, 500.0]
    want = (4 * 40 + 4 * 20 + 2 * 10) / (10 * 1000) * 1000
    assert C.per_bus_s_per_km.tolist() == pytest.approx([want, want])
    assert C.ka.tolist() == [3, 5] and C.ka25.tolist() == [1, 0]          # once each, not three times
    sh = crashes.footprint_shares(sites, near)
    assert sh["ka_share_near_bus_routes_2018_2024"] == round(8 / 15, 3) and sh["street_length_share_near_bus_routes"] == round(100 / 150, 3)
    assert sh["ka_total_2018_2024"] == 15 and sh["ka_total_2025"] == 3


def test_partial_spearman_matches_formula_and_removes_a_common_driver():
    rng = np.random.default_rng(1)
    z = rng.normal(size=500)
    x, y = z + 0.1 * rng.normal(size=500), z + 0.1 * rng.normal(size=500)
    assert abs(crashes.partial_spearman(x, y, z)) < 0.2
    assert crashes.partial_spearman(x, y, rng.normal(size=500)) > 0.9


def test_association_reports_bootstrap_interval():
    rng = np.random.default_rng(2)
    n = 400
    C = pd.DataFrame({"i": np.arange(n) % 20, "j": np.arange(n) // 20, "per_bus_s_per_km": rng.normal(size=n), "trips": rng.random(n)})
    C["ka"] = (C.per_bus_s_per_km * 2 + rng.normal(size=n)).round().clip(lower=0).astype(int)
    C["ka25"] = 0
    a = crashes.association(C, n_boot=200)
    lo, hi = a["spearman_ci95_block_bootstrap"]
    assert lo < a["spearman"] < hi and a["bootstrap"]["blocks"] == 25 and len(a["quintiles"]) == 5
    assert "not a cause" in a["wording"]


def test_trains_station_filter_and_awt():
    rows = []
    for st, n in [("a", 20), ("b", 20), ("c", 10)]:
        for d in range(2):
            for k in range(n):
                rows.append({"station_id": st, "line": "Red", "direction": 1, "date": f"2026-11-1{d}", "hour": 8, "day": "weekday",
                             "headway_min": 5.0 if k % 2 else 15.0, "continuous": True})
    h = pd.DataFrame(rows)
    out = trains.by_line_hour(h, pd.DataFrame({"route": ["Red"], "day": ["weekday"], "hour": [8], "trips": [12]}), min_n=10)
    assert out["stations_kept"] == 2 and out["stations_total"] == 3
    r = out["by_line_hour"][0]
    assert r["AWT"] == pytest.approx((25 + 225) / 2 / 20) and r["mean_headway"] == 10 and r["p_wait_over_15"] == 0


def test_ridership_check_quartiles():
    routes = pd.DataFrame({"route": list("abcdefgh"), "AWT": [5, 6, 7, 8, 9, 10, 11, 12.0], "SWT": 5.0})
    R = pd.DataFrame([{"route": r, "date": f"{y}-04-01", "daytype": "W", "rides": 100 if y == 2025 else 100 - 5 * i}
                      for i, r in enumerate("abcdefgh") for y in (2025, 2026)])
    out = ridership.check(routes, R, years=(2025, 2026))
    assert out["n_routes"] == 8 and out["spearman"] == -1.0 and len(out["quartiles"]) == 4


def test_months_back_start():
    assert build.months_back_start(pd.Series(["2026-08-31", "2025-01-01"]), 6) == "2026-03-01"


def test_receipt_fields():
    r = build.receipt("crashes", ["traversals"], "abc")
    assert r == {"badge": "Exploratory", "module": "simchi.findings.cta.crashes", "commit": "abc", "inputs": ["traversals"]}


# Thresholds and method parameters stated in the module docstrings are the only numbers allowed in the code.
ALLOWED = {0, 1, 2, 3, 4, 5, 6, 8, 12, 15, 18, 20, 24, 30, 60, 100, 120, 200, 500, 1000, 2000, 3600,
           0.025, 0.5, 0.9, 0.95, 0.975, 0.1, 25, 1024, 1 << 20}


def test_no_typed_figures_in_findings_code():
    bad = []
    for p in sorted(PKG.glob("*.py")):
        for node in ast.walk(ast.parse(p.read_text())):
            if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)) and not isinstance(node.value, bool):
                if node.value not in ALLOWED:
                    bad.append(f"{p.name}:{node.lineno} {node.value!r}")
    assert not bad, bad


def test_exploratory_transit_findings_are_not_published():
    root = PKG.parents[2]
    for p in (root / "viewer/terminal/src").glob("*.js"):
        assert "chicago_findings" not in p.read_text(), p
    assert "findings.js" not in (root / "viewer/terminal/index.html").read_text()
    assert "!p.endsWith('chicago_findings.json')" in (root / "viewer/build.mjs").read_text()
    dist = root / "viewer/dist/terminal"
    if dist.exists():
        assert not list(dist.rglob("chicago_findings.json"))
    assert str(build.DEFAULT_OUT.relative_to(root)).startswith("build/")


def test_route_gaps_per_date_and_coverage_filter():
    from simchi.findings.cta import gaps
    from simchi.transit.reliability import GAP
    c = pd.DataFrame({"mode": ["bus", "bus", "bus", "train"], "route": ["66", "66", "66", "Red"],
                      "date": ["2026-11-13", "2026-11-13", "2026-11-14", "2026-11-13"], "day": ["weekday"] * 3 + ["weekday"],
                      "h_n": [10, 30, 8, 5], "n_gap": [1, 3, 8, 1], "polls": [60, 45, 20, 60]})
    r = gaps.route_days(c)
    # 2026-11-14 has coverage 20/60 < 0.5 and is dropped; the train row is not a bus
    assert r["rows"] == [["66", "2026-11-13", "weekday", 40, 4, 0.1]]
    assert r["gap_multiplier"] == GAP and str(GAP).rstrip("0").rstrip(".") in r["definition"]
