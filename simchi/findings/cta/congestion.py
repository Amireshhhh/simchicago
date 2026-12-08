"""Weekday bus segment delay against the evening reference.

For each route, direction and 400 m segment (simchi.transit.stop_time's segments) and each Chicago hour:
  med      median weekday traversal run time in that hour (s)
  ref      median weekday traversal run time 20:00-06:00 (s), the free-flow reference
  delay_s  med - ref
kept when the hour has >= min_n traversals on >= min_days service dates and the reference >= min_n.

Per-bus delay (the headline, which does not grow with the number of buses): seconds lost per km a bus
travels, sum(trips x delay_s) / sum(trips x length) x 1000 over the kept segment-hours of a group, where
trips are the GTFS scheduled weekday trips of that route, direction and hour. Bus-hours
(trips x max(delay_s, 0) / 3600) are kept as a column for reference only: they scale with frequency.
"""
from __future__ import annotations

import json

import numpy as np
import pandas as pd

from simchi.paths import DATA

KEY = ["route", "direction", "seg"]


def segments() -> pd.DataFrame:
    from simchi.transit import stop_time as W
    stops = {s["id"]: (s["x"], s["z"]) for s in json.loads((DATA / "transit" / "stops.json").read_text())}
    return W.segments(W.representative_shapes(), stops, np.zeros((0, 2)))


def hourly(T: pd.DataFrame, svc: pd.DataFrame, segs: pd.DataFrame, min_n: int = 20, min_days: int = 5) -> pd.DataFrame:
    wk = T[T.day == "weekday"]
    ref = wk[(wk.hour >= 20) | (wk.hour < 6)].groupby(KEY).run_time_s.agg(ref="median", nref="size").reset_index()
    hr = wk.groupby(KEY + ["hour"]).agg(med=("run_time_s", "median"), n=("run_time_s", "size"), ndays=("cdate", "nunique")).reset_index()
    sv = svc[svc.day == "weekday"].groupby(["route", "direction", "hour"]).trips.sum().reset_index()
    x = hr.merge(ref, on=KEY).merge(sv, on=["route", "direction", "hour"], how="left").merge(segs, on=KEY)
    x["trips"] = x.trips.fillna(0)
    x = x[(x.nref >= min_n) & (x.n >= min_n) & (x.ndays >= min_days)].copy()
    x["delay_s"] = x.med - x.ref
    x["bus_h"] = x.trips * x.delay_s.clip(lower=0) / 3600
    return x.reset_index(drop=True)


def per_bus_s_per_km(d: pd.DataFrame) -> float:
    w = (d.trips * d.length).sum()
    return float((d.trips * d.delay_s).sum() / w * 1000) if w > 0 else float("nan")


def summary(T: pd.DataFrame, x: pd.DataFrame, top: int = 25) -> dict:
    wk = T[T.day == "weekday"]
    by_hour = []
    for h in range(24):
        d = x[x.hour == h]
        by_hour.append({"hour": h, "per_bus_s_per_km": None if d.empty or d.trips.sum() == 0 else round(per_bus_s_per_km(d), 2),
                        "scheduled_trips": int(d.drop_duplicates(["route", "direction", "hour"]).trips.sum())})
    valid = [b for b in by_hour if b["per_bus_s_per_km"] is not None and b["scheduled_trips"] > 0]
    peak = max(valid, key=lambda b: b["per_bus_s_per_km"]) if valid else None
    day = x[(x.hour >= 6) & (x.hour < 20)]
    routes = [{"route": r, "per_bus_s_per_km": round(per_bus_s_per_km(d), 2), "segments": int(d.groupby(KEY).ngroups)}
              for r, d in day.groupby("route") if d.trips.sum() > 0]
    routes.sort(key=lambda r: -r["per_bus_s_per_km"])
    return {"weekdays_used": int(wk.cdate.nunique()), "weekday_dates": sorted(wk.cdate.dropna().unique().tolist()),
            "segments": int(x.groupby(KEY).ngroups), "routes": int(x.route.nunique()), "segment_hours": int(len(x)),
            "per_bus_s_per_km_6_20": round(per_bus_s_per_km(day), 2) if len(day) else None,
            "by_hour": by_hour, "peak_hour": peak["hour"] if peak else None,
            "peak_per_bus_s_per_km": peak["per_bus_s_per_km"] if peak else None,
            "by_route": routes[:top], "n_routes_ranked": len(routes),
            "definition": "seconds lost per km a bus travels on a weekday vs the 20:00-06:00 median run time of the same segment; "
                          "trips x length weighted over kept segment-hours (>= 20 traversals on >= 5 dates)"}
