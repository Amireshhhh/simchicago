"""Bus headway gaps per route and Chicago service date, from the archive's stats2 sufficient statistics.

A gap is a headway longer than `simchi.transit.reliability.GAP` times that date's scheduled headway for the
route, direction and hour (counted by the collector into n_gap; h_n is the number of headways measured).
Date-hours whose system poll coverage (polls / 60) is below `min_cov` are left out, as in wait.cells.
Per route and date: headways measured, gaps, gap share. Exploratory (Lab only).
"""
from __future__ import annotations

import pandas as pd

from simchi.transit.reliability import GAP


def route_days(c: pd.DataFrame, min_cov: float = 0.5) -> dict:
    w = c[(c["mode"] == "bus") & (c.polls / 60 >= min_cov)]
    g = (w.groupby(["route", "date", "day"]).agg(headways=("h_n", "sum"), gaps=("n_gap", "sum")).reset_index())
    g = g[g.headways > 0].sort_values(["route", "date"]).reset_index(drop=True)
    g["headways"] = g.headways.astype(int)
    g["gaps"] = g.gaps.astype(int)
    g["gap_share"] = (g.gaps / g.headways).round(4)
    return {"definition": f"gap = headway longer than {GAP:g} x the date's scheduled headway (route, direction, hour); "
                          f"date-hours with system poll coverage below {min_cov:.0%} left out",
            "gap_multiplier": GAP, "min_coverage": min_cov,
            "fields": ["route", "date", "day", "headways", "gaps", "gap_share"],
            "rows": g[["route", "date", "day", "headways", "gaps", "gap_share"]].values.tolist(),
            "dates": sorted(g.date.unique().tolist())}
