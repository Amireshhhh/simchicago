"""W11 stacked difference in differences on constructed ridership with a known effect."""

import numpy as np
import pandas as pd
import pytest

from simchi.transit import frequent_effect as FE


def _panel(effect=0.10, seed=0):
    rng = np.random.default_rng(seed)
    dates = pd.date_range("2025-01-01", "2025-07-31")
    rows = []
    routes = ["T1", "T2", "T3"] + [f"c{i}" for i in range(30)] + ["4"]
    for r in routes:
        lvl = rng.normal(7, 0.5)
        for d in dates:
            dt = "W" if d.weekday() < 5 else ("A" if d.weekday() == 5 else "U")
            y = lvl + (-0.3 if dt != "W" else 0) + 0.002 * (d - dates[0]).days + rng.normal(0, 0.05)
            if r.startswith("T") and d >= pd.Timestamp("2025-03-23"):
                y += effect
            rows.append({"id": r, "date": d, "daytype": dt, "rides": float(np.exp(y))})
    return pd.DataFrame(rows)


def test_stack_windows_and_groups():
    S = FE.stack(_panel(), cohorts={"A": ("2025-03-23", ["T1", "T2", "T3"])}, excluded={"4"}, late={})
    assert S["date"].min() == pd.Timestamp("2025-01-01") and S["date"].max() == pd.Timestamp("2025-06-14")   # 84 days after
    assert set(S.loc[S["treated"] == 1, "id"]) == {"T1", "T2", "T3"} and "4" not in set(S["id"])
    assert S.loc[S["date"] == pd.Timestamp("2025-03-23"), "post"].eq(1).all()


def test_estimate_recovers_known_effect():
    S = FE.stack(_panel(0.10), cohorts={"A": ("2025-03-23", ["T1", "T2", "T3"])}, excluded={"4"}, late={})
    r = FE.estimate(S)
    assert r["b"] == pytest.approx(0.10, abs=0.01) and r["ci95"][0] > 0
    assert r["pct"] == pytest.approx(100 * (np.exp(r["b"]) - 1))
    prof = {p["week"]: p["difference"] for p in FE.event_profile(S)}
    assert abs(prof[-5]) < 0.03 and prof[5] == pytest.approx(0.10, abs=0.03)
    S0 = FE.stack(_panel(0.0, seed=1), cohorts={"A": ("2025-03-23", ["T1", "T2", "T3"])}, excluded={"4"}, late={})
    assert abs(FE.estimate(S0)["b"]) < 0.02
