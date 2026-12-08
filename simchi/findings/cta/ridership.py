"""Bus reliability (AWT / SWT from wait.summary) against the change in weekday ridership, March-August
2025 to 2026 (CTA ridership mirror, restated counts). Spearman over routes and quartiles of the ratio.
Descriptive: reliability and ridership change are both outcomes; nothing here is a cause."""
from __future__ import annotations

import pandas as pd
from scipy.stats import spearmanr


def check(routes: pd.DataFrame, R: pd.DataFrame, years: tuple, months=(3, 8)) -> dict:
    R = R.copy()
    R["date"] = pd.to_datetime(R.date)
    w = R[R.daytype == "W"].copy()
    w["m"], w["y"] = w.date.dt.month, w.date.dt.year
    a = w[(w.m >= months[0]) & (w.m <= months[1])].groupby(["route", "y"]).rides.mean().unstack()
    y0, y1 = years
    xr = routes.set_index("route").join(a, how="inner").dropna(subset=[y0, y1])
    xr["rel"] = xr.AWT / xr.SWT
    xr["chg"] = xr[y1] / xr[y0] - 1
    r = spearmanr(xr.rel, xr.chg)
    xr["q"] = pd.qcut(xr.rel, 4, labels=False)
    return {"n_routes": int(len(xr)), "spearman": round(float(r.statistic), 3), "p": round(float(r.pvalue), 4),
            "years": list(years), "months": list(months),
            "quartiles": [{"q": int(k) + 1, "n": int(len(d)), "median_ratio": round(float(d.rel.median()), 3),
                           "weighted_change": round(float(d[y1].sum() / d[y0].sum() - 1), 4)} for k, d in xr.groupby("q")]}
