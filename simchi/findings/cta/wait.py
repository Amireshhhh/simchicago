"""Weekday bus excess wait time from the archive's headway sufficient statistics.

Per route, direction and hour, summing over dates whose date-hour system poll coverage is >= 0.5
(polls / 60): AWT = sum h^2 / (2 sum h), SWT = Hs / 2 with Hs = 60 / mean scheduled trips, EWT = AWT - SWT;
kept with >= 30 headways from >= 4 dates.

Speed-heterogeneity correction: headways are measured in space (distance between consecutive buses /
speed) so with uneven speeds along the route sum h^2 / (2 sum h) overstates the wait at a stop by
k = E_t[v^2] / (E_t[v] v_med) (time-weighted over the route-direction-hour's segments, v = length / median
run time, v_med the time-weighted median speed); AWTc = AWT / k, mean headway EHc = EH / (E_t[v] / v_med).
Cells need >= 5 segments with speeds. Missing-bus part = EHc / 2 - SWT, irregularity part = AWTc - EHc / 2.

Riders per cell = the route's mean weekday rides (CTA ridership mirror, from `riders_from`) x the cell's
share of the route's scheduled weekday trips: an allocation assumption, stated with the result.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

KEY = ["route", "direction", "hour"]


def cells(c: pd.DataFrame, min_cov: float = 0.5, min_h: int = 30, min_dates: int = 4) -> pd.DataFrame:
    w = c[(c.day == "weekday") & (c["mode"] == "bus")]
    w = w[w.polls / 60 >= min_cov]
    g = w.groupby(KEY).agg(h_n=("h_n", "sum"), h_sum=("h_sum", "sum"), h_sumsq=("h_sumsq", "sum"), nb=("n_bunch", "sum"),
                           ng=("n_gap", "sum"), trips=("sched_trips", "mean"), dates=("h_n", lambda s: int((s > 0).sum()))).reset_index()
    g = g[(g.h_n >= min_h) & (g.dates >= min_dates) & (g.trips > 0)].copy()
    g["EH"] = g.h_sum / g.h_n
    g["Hs"] = 60 / g.trips
    g["AWT"] = g.h_sumsq / (2 * g.h_sum)
    g["SWT"] = g.Hs / 2
    g["EWT"] = g.AWT - g.SWT
    return g.reset_index(drop=True)


def weekday_rides(R: pd.DataFrame, since: str) -> pd.Series:
    R = R.copy()
    R["date"] = pd.to_datetime(R.date)
    return R[(R.daytype == "W") & (R.date >= since)].groupby("route").rides.mean()


def add_riders(g: pd.DataFrame, rides: pd.Series, svc: pd.DataFrame) -> pd.DataFrame:
    sv = svc[svc.day == "weekday"]
    tr = sv.groupby(KEY).trips.sum().rename("trips_sched").reset_index()
    tot = tr.groupby("route").trips_sched.sum().rename("rt")
    g = g.merge(tr, on=KEY, how="left").merge(tot, on="route")
    g["riders"] = g.route.map(rides) * g.trips_sched / g.rt
    return g


def speed_k(x: pd.DataFrame, min_seg: int = 5) -> pd.DataFrame:
    """k and E_t[v]/v_med per route-direction-hour from the congestion table (length, med per segment-hour)."""
    def kf(d):
        v = (d["length"] / d["med"]).values
        w = d["med"].values
        Ev, Ev2 = np.average(v, weights=w), np.average(v ** 2, weights=w)
        o = np.argsort(v)
        cw = np.cumsum(w[o])
        vmed = v[o][np.searchsorted(cw, cw[-1] / 2)]
        return pd.Series({"k": Ev2 / Ev / vmed, "kmean": Ev / vmed, "nseg": len(d)})
    K = x.groupby(KEY).apply(kf, include_groups=False).reset_index()
    return K[K.nseg >= min_seg].reset_index(drop=True)


def corrected(g: pd.DataFrame, K: pd.DataFrame) -> pd.DataFrame:
    g = g.merge(K, on=KEY, how="inner")
    g["AWTc"] = g.AWT / g.k
    g["EHc"] = g.EH / g.kmean
    g["EWTc"] = g.AWTc - g.SWT
    g["xh"] = g.riders * g.EWT / 60
    g["xhc"] = g.riders * g.EWTc / 60
    return g


def summary(g: pd.DataFrame, rides: pd.Series, route_names: dict, hf_headway: float = 12, min_hour_riders: float = 2000) -> dict:
    g = g.dropna(subset=["riders"])
    g = g[g.riders > 0]
    wa = lambda col, d=g: float(np.average(d[col], weights=d.riders))
    rt = (g.groupby("route").apply(lambda d: pd.Series({
        "riders": d.riders.sum(), "k": np.average(d.k, weights=d.riders), "EWT": np.average(d.EWTc, weights=d.riders),
        "AWT": np.average(d.AWTc, weights=d.riders), "SWT": np.average(d.SWT, weights=d.riders), "xh": d.xhc.sum()}), include_groups=False)
        .sort_values("xh", ascending=False).reset_index())
    rt["name"] = rt.route.map(lambda r: route_names.get(r, ""))
    eh = []
    for h, d in g.groupby("hour"):
        if d.riders.sum() > min_hour_riders:
            eh.append({"hour": int(h), "AWT": round(wa("AWTc", d), 2), "SWT": round(wa("SWT", d), 2)})
    return {
        "riders_covered": round(float(g.riders.sum())), "weekday_rides_all_routes": round(float(rides.sum())),
        "AWT": round(wa("AWTc"), 2), "SWT": round(wa("SWT"), 2), "EWT": round(wa("EWTc"), 2),
        "excess_rider_hours": round(float(g.xhc.sum())), "uncorrected_excess_rider_hours_same_cells": round(float(g.xh.sum())),
        "missing_bus_part": round(wa("EHc") / 2 - wa("SWT"), 2), "irregularity_part": round(wa("AWTc") - wa("EHc") / 2, 2),
        "hf_headway_min": hf_headway, "hf_rider_share": round(float(g[g.Hs <= hf_headway].riders.sum() / g.riders.sum()), 3),
        "k_quantiles": [round(float(q), 3) for q in g.k.quantile([0.1, 0.5, 0.9])],
        "share_routes_worse_than_schedule": round(float((rt.EWT > 0).mean()), 3), "n_routes": int(len(rt)), "cells": int(len(g)),
        "by_hour": eh, "routes": rt.round(3).to_dict("records"),
        "assumption": "riders per route-direction-hour = route mean weekday rides x that hour's share of the route's scheduled trips"}
