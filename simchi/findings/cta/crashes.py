"""Serious crashes and bus delay concentrate on the same arterials: a description, not a cause.

Inputs: crash sites (reports/safety/sites.csv.gz: one row per street segment or intersection of
data/map/streets.json.gz with its killed-or-seriously-injured (KA) crash counts 2018-2024 'ka_train' and
2025 'ka_2025', point lon/lat, length_m for street segments), the weekday segment delay table
(congestion.hourly) and the segment polylines (geometry.segment_lines).

Footprint: a site is near a bus route when its point is within `buffer_m` (30 m) of any bus segment
polyline (any route, either direction). Reported: share of KA crashes at such sites, and share of
street-segment length (type 'segment' sites, length_m) at such sites.

Deduplication: both directions of a route, and different routes on one street, cover the same pavement
and the same crashes. The unit of comparison is therefore a square cell of `cell_m` (500 m) of the local
metric grid, not a route segment. A cell enters when its bus street length is >= `min_len_m` (200 m), the
street length being estimated as the bus polyline length inside the cell divided by the number of distinct
(route, direction) pieces in it. For each cell:
  per_bus_s_per_km  sum(trips x delay_s x f) / sum(trips x length x f) x 1000 over every bus segment-hour
                    (all routes, both directions, 06:00-20:00), f = share of the segment's polyline length
                    inside the cell: seconds lost per km a bus travels there, which does not grow with
                    the number of buses;
  trips             scheduled weekday trips 06:00-20:00 through the cell (sum over segments of trips x f);
  ka, ka25          KA crashes of the near-route sites whose point lies in the cell, each site counted once.
Association: Spearman rank correlation of per_bus_s_per_km and ka over cells; the partial rank correlation
holding scheduled trips fixed; and a 95% interval from a block bootstrap that resamples
`block_m` (2 km) squares of cells (cells near each other are not independent), seed fixed.
"""
from __future__ import annotations

import numpy as np
import pandas as pd
from scipy.stats import rankdata, spearmanr
from shapely.geometry import LineString, Point, box
from shapely.ops import unary_union
from shapely.strtree import STRtree


def footprint(sites: pd.DataFrame, sx: np.ndarray, sz: np.ndarray, lines: list, buffer_m: float = 30) -> np.ndarray:
    """Boolean per site: point within buffer_m of any polyline."""
    U = unary_union([LineString(l).buffer(buffer_m) for l in lines if len(l) >= 2])
    tree = STRtree([U]) if U.geom_type != "MultiPolygon" else STRtree(list(U.geoms))
    out = np.zeros(len(sites), bool)
    for i, (a, b) in enumerate(zip(sx, sz)):
        p = Point(a, b)
        out[i] = any(tree.geometries[j].covers(p) for j in tree.query(p))
    return out


def footprint_shares(sites: pd.DataFrame, near: np.ndarray) -> dict:
    seg = sites["type"] == "segment"
    return {"ka_share_near_bus_routes_2018_2024": round(float(sites.ka_train[near].sum() / sites.ka_train.sum()), 3),
            "ka_share_near_bus_routes_2025": round(float(sites.ka_2025[near].sum() / sites.ka_2025.sum()), 3),
            "street_length_share_near_bus_routes": round(float(sites.length_m[seg & near].sum() / sites.length_m[seg].sum()), 3),
            "ka_total_2018_2024": int(sites.ka_train.sum()), "ka_total_2025": int(sites.ka_2025.sum()),
            "sites_total": int(len(sites)), "sites_near": int(near.sum())}


def cell_table(x: pd.DataFrame, lines: dict, sites: pd.DataFrame, sx, sz, near, cell_m: float = 500, min_len_m: float = 200,
               hours=(6, 20)) -> pd.DataFrame:
    day = x[(x.hour >= hours[0]) & (x.hour < hours[1])]
    seg = day.assign(td=day.trips * day.delay_s, tl=day.trips * day["length"]).groupby(["route", "direction", "seg"]).agg(
        td=("td", "sum"), tl=("tl", "sum"), trips=("trips", "sum")).reset_index()
    acc = {}
    for r in seg.itertuples():
        xz = lines.get((r.route, int(r.direction), int(r.seg)))
        if xz is None or len(xz) < 2:
            continue
        ln = LineString(xz)
        L = ln.length
        if L <= 0:
            continue
        x0, z0, x1, z1 = ln.bounds
        for i in range(int(np.floor(x0 / cell_m)), int(np.floor(x1 / cell_m)) + 1):
            for j in range(int(np.floor(z0 / cell_m)), int(np.floor(z1 / cell_m)) + 1):
                part = ln.intersection(box(i * cell_m, j * cell_m, (i + 1) * cell_m, (j + 1) * cell_m)).length
                if part <= 0:
                    continue
                f = part / L
                a = acc.setdefault((i, j), {"td": 0.0, "tl": 0.0, "trips": 0.0, "pieces": set(), "len": 0.0})
                a["td"] += r.td * f
                a["tl"] += r.tl * f
                a["trips"] += r.trips * f
                a["pieces"].add((r.route, int(r.direction)))
                a["len"] += part
    rows = []
    for (i, j), a in acc.items():
        # pavement covered: polyline length per distinct (route, direction) piece, averaged, is the street length
        street_len = a["len"] / max(len(a["pieces"]), 1)
        if street_len < min_len_m or a["tl"] <= 0:
            continue
        rows.append({"i": i, "j": j, "per_bus_s_per_km": a["td"] / a["tl"] * 1000, "trips": a["trips"],
                     "street_len_m": street_len, "pieces": len(a["pieces"])})
    C = pd.DataFrame(rows)
    if C.empty:
        return C
    ci = np.floor(np.asarray(sx) / cell_m).astype(int)
    cj = np.floor(np.asarray(sz) / cell_m).astype(int)
    S = pd.DataFrame({"i": ci, "j": cj, "ka": sites.ka_train.values, "ka25": sites.ka_2025.values})[np.asarray(near)]
    k = S.groupby(["i", "j"])[["ka", "ka25"]].sum().reset_index()
    C = C.merge(k, on=["i", "j"], how="left").fillna({"ka": 0, "ka25": 0})
    C[["ka", "ka25"]] = C[["ka", "ka25"]].astype(int)
    return C


def partial_spearman(x, y, z) -> float:
    rx, ry, rz = rankdata(x), rankdata(y), rankdata(z)
    rxy, rxz, ryz = np.corrcoef(rx, ry)[0, 1], np.corrcoef(rx, rz)[0, 1], np.corrcoef(ry, rz)[0, 1]
    return float((rxy - rxz * ryz) / np.sqrt((1 - rxz ** 2) * (1 - ryz ** 2)))


def block_bootstrap(C: pd.DataFrame, block_cells: int, n: int = 2000, seed: int = 0) -> tuple[list, int]:
    rng = np.random.default_rng(seed)
    b = (C.i // block_cells).astype(str) + ":" + (C.j // block_cells).astype(str)
    groups = [g.index.values for _, g in C.groupby(b)]
    rs = []
    for _ in range(n):
        idx = np.concatenate([groups[k] for k in rng.integers(0, len(groups), len(groups))])
        d = C.loc[idx]
        if d.per_bus_s_per_km.nunique() > 1 and d.ka.nunique() > 1:
            rs.append(spearmanr(d.per_bus_s_per_km, d.ka).statistic)
    return [round(float(np.quantile(rs, 0.025)), 3), round(float(np.quantile(rs, 0.975)), 3)], len(groups)


def association(C: pd.DataFrame, cell_m: float = 500, block_m: float = 2000, n_boot: int = 2000, seed: int = 0) -> dict:
    rho = spearmanr(C.per_bus_s_per_km, C.ka).statistic
    ci, nblocks = block_bootstrap(C, int(round(block_m / cell_m)), n_boot, seed)
    C = C.copy()
    C["q"] = pd.qcut(C.per_bus_s_per_km.rank(method="first"), 5, labels=False)
    quint = [{"quintile": int(q) + 1, "n_cells": int(len(d)), "median_per_bus_s_per_km": round(float(d.per_bus_s_per_km.median()), 1),
              "ka_per_cell_2018_2024": round(float(d.ka.mean()), 2), "ka_per_cell_2025": round(float(d.ka25.mean()), 2)} for q, d in C.groupby("q")]
    return {"n_cells": int(len(C)), "cell_m": cell_m, "spearman": round(float(rho), 3), "spearman_ci95_block_bootstrap": ci,
            "bootstrap": {"blocks": nblocks, "block_m": block_m, "replicates": n_boot, "seed": seed},
            "partial_spearman_holding_trips": round(partial_spearman(C.per_bus_s_per_km, C.ka, C.trips), 3),
            "spearman_trips_vs_ka": round(float(spearmanr(C.trips, C.ka).statistic), 3),
            "quintiles": quint,
            "wording": "Serious crashes and bus delay concentrate on the same arterials. This is a co-location, not a cause: "
                       "neither direction is tested."}
