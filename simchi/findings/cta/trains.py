"""'L' train waits by line and hour from station arrival headways (archive train_station_headways2).

Station completeness: a station-direction is kept when its median weekday 06:00-20:00 daily arrival count is
>= `ratio` (0.95) of the 90th percentile of its line-direction (stations with missed detections would show
long false gaps). Only headways flagged continuous are used. Per line and hour (weekday, Saturday and Sunday
dates pooled) with >= `min_n` headways: mean headway, AWT = sum h^2 / (2 sum h), and the share of waiting
time beyond 15 minutes, sum max(h - 15, 0) / sum h.
"""
from __future__ import annotations

import pandas as pd

LINES = ["Red", "Blue", "Brn", "G", "Org", "Pink", "P"]


def keep_stations(h: pd.DataFrame, ratio: float = 0.95) -> tuple[pd.DataFrame, int]:
    d = h[(h.day == "weekday") & (h.hour >= 6) & (h.hour < 20)]
    cnt = d.groupby(["line", "direction", "station_id", "date"]).size().rename("n").reset_index()
    med = cnt.groupby(["line", "direction", "station_id"]).n.median().reset_index()
    med["ratio"] = med.n / med.groupby(["line", "direction"]).n.transform(lambda q: q.quantile(0.9))
    return med[med.ratio >= ratio][["line", "direction", "station_id"]], len(med)


def by_line_hour(h: pd.DataFrame, svc: pd.DataFrame, min_n: int = 200, ratio: float = 0.95) -> dict:
    hw = h[h.day.isin(["weekday", "saturday", "sunday"])]
    good, total = keep_stations(hw, ratio)
    y = hw.merge(good, on=["line", "direction", "station_id"])
    y = y[y.continuous.astype(bool)]
    rows = []
    for line in LINES:
        for hh in range(24):
            q = y[(y.line == line) & (y.hour == hh)].headway_min
            if len(q) < min_n:
                continue
            sched = svc[(svc.route == line) & (svc.day == "weekday") & (svc.hour == hh)].trips.sum()
            rows.append({"line": line, "hour": hh, "n": int(len(q)), "mean_headway": round(float(q.mean()), 2),
                         "AWT": round(float((q ** 2).sum() / 2 / q.sum()), 2),
                         "p_wait_over_15": round(float((q - 15).clip(lower=0).sum() / q.sum()), 3), "scheduled_trips_both_dirs": int(sched)})
    return {"dates": [h.date.min(), h.date.max()], "stations_kept": int(len(good)), "stations_total": int(total), "by_line_hour": rows,
            "rule": f"station-direction kept if its weekday 6-20h median daily arrivals >= {ratio:.0%} of the line-direction 90th percentile; continuous headways only"}
