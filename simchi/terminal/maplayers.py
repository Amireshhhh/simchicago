"""Map layers: crash points and H3 hexagon counts per month, request and permit counts per area and month
(choropleths), and the CTA network (pinned GTFS extract).

Outputs (in the build directory, per city):
  crashes_points.parquet   lat, lon (float32), month (int16, months since `month0`), serious (int8; -1 = severity
                           not published)
  crashes_hex.json         {res: {"cells": [...], "rows": [[cell, month, n, serious], ...]}} for H3 resolutions 7-9
  <kind>_areas.parquet     type, area, month (string YYYY-MM), n
  cta_routes.json          GeoJSON lines of the representative pattern per route and direction (Chicago)
"""
from __future__ import annotations

import hashlib
import json
from collections import defaultdict

import h3
import pyarrow as pa
import pyarrow.parquet as pq

from simchi.paths import DATA

from . import receipts as R
from .boards import CITY_NAME, STREETS, Ctx, src
from .stats import last_complete_month, month_add, month_range

MODULE = "simchi.terminal.maplayers"
H3_RES = (7, 8, 9)
# (city): crash point fields. Coordinates as Number columns, or one Point column (LA).
CRASH_POINTS = {
    "chi": {"lat": "latitude", "lon": "longitude", "point": None, "sev": ["injuries_fatal", "injuries_incapacitating"]},
    "nyc": {"lat": "latitude", "lon": "longitude", "point": None, "sev": ["number_of_persons_killed"]},
    "la": {"lat": None, "lon": None, "point": "location_1", "sev": []},
}
AREAS = {
    ("chi", "311"): ("v6vf-nfxy", "sr_type", "ward", "created_date", "ward"),
    ("nyc", "311"): ("erm2-nwe9", "complaint_type", "community_board", "created_date", "community_district"),
    ("chi", "permits"): ("ydr8-5enu", "permit_type", "community_area", "issue_date", "community_area"),
    ("nyc", "permits"): ("rbx6-tga4", "work_type", "community_board", "issued_date", "community_district"),
    ("la", "permits"): ("pi9x-tg5x", "permit_type", "cd", "issue_date", "council_district"),
}


def _f(x):
    try:
        return float(x)
    except (TypeError, ValueError):
        return None


def windowed(ctx: Ctx, city: str, ds: str, mlist: list[str], window: int, params, fields: list[str], dt: str):
    """Runs params(where) once per `window` months of mlist (where = the date range on field dt) and returns all
    rows with one receipt: the first window's query, the number of windows, and a sha256 over every response."""
    rows, recs = [], []
    for i in range(0, len(mlist), window):
        a, b = mlist[i], month_add(mlist[min(i + window, len(mlist)) - 1], 1)
        r, rec = ctx.query(city, ds, params(f"{dt} >= '{a}-01T00:00:00' AND {dt} < '{b}-01T00:00:00'"), fields, paged=True)
        rows += r
        recs.append(rec)
    rec = dict(recs[0])
    if len(recs) > 1:
        rec["query"] = f"{recs[0]['query']} (and {len(recs) - 1} more windows of {window} month{'s' if window > 1 else ''}; sha256 over all responses)"
        rec["sha256"] = hashlib.sha256("".join(x["sha256"] for x in recs).encode()).hexdigest()
    return rows, rec


def crash_points(ctx: Ctx, city: str, months: int = 24, window: int = 1):
    c, p = STREETS[city], CRASH_POINTS[city]
    end = last_complete_month(ctx.today)
    mlist = month_range(end, months)
    month0 = mlist[0]
    cols = [c["date"], *(k for k in (p["lat"], p["lon"], p["point"]) if k), *p["sev"]]
    notnull = f"{p['point']} IS NOT NULL" if p["point"] else f"{p['lat']} IS NOT NULL AND {p['lon']} IS NOT NULL"
    # one query per month: a single 24-month query pages at offsets past 200,000 rows and failed on the Chicago
    # portal in all three live runs of 2026-12-08 (HTTP 500, HTTP 503, read timeout)
    rows, rec = windowed(ctx, city, c["ds"], mlist, window,
                         lambda w: {"$select": ", ".join(cols), "$where": f"{w} AND {notnull}", "$order": ":id"}, cols, c["date"])
    idx = {m: i for i, m in enumerate(mlist)}
    lat, lon, mon, sev = [], [], [], []
    dropped = 0
    for r in rows:
        if p["point"]:
            g = r.get(p["point"]) or {}
            xy = g.get("coordinates") if isinstance(g, dict) else None
            la_, lo_ = (_f(xy[1]), _f(xy[0])) if xy and len(xy) == 2 else (None, None)
        else:
            la_, lo_ = _f(r.get(p["lat"])), _f(r.get(p["lon"]))
        m = idx.get(str(r.get(c["date"]))[:7])
        if la_ is None or lo_ is None or m is None or (abs(la_) < 1 and abs(lo_) < 1):
            dropped += 1          # missing or (0, 0) coordinates
            continue
        lat.append(la_)
        lon.append(lo_)
        mon.append(m)
        sev.append(int(any((_f(r.get(k)) or 0) > 0 for k in p["sev"])) if p["sev"] else -1)
    table = pa.table({"lat": pa.array(lat, pa.float32()), "lon": pa.array(lon, pa.float32()), "month": pa.array(mon, pa.int16()),
                      "serious": pa.array(sev, pa.int8())})
    meta = {"layer": "crashes", "city": city, "month0": month0, "months": mlist, "rows": len(lat), "dropped": dropped,
            "severity": c["serious_label"] or None, "badge": "Measured", "receipt": rec, "source": src(ctx, city, c["ds"]),
            "title": f"{len(lat):,} crashes with coordinates, {month0} to {end}" + (f" ({dropped:,} without usable coordinates left out)" if dropped else "")}
    return table, meta


def hex_counts(table: pa.Table, res_list=H3_RES) -> dict:
    lat, lon = table.column("lat").to_pylist(), table.column("lon").to_pylist()
    mon, sev = table.column("month").to_pylist(), table.column("serious").to_pylist()
    out = {}
    for res in res_list:
        acc = defaultdict(lambda: [0, 0])
        for a, b, m, s in zip(lat, lon, mon, sev):
            k = (h3.latlng_to_cell(float(a), float(b), res), m)
            acc[k][0] += 1
            acc[k][1] += 1 if s == 1 else 0
        cells = sorted({k[0] for k in acc})
        ci = {c: i for i, c in enumerate(cells)}
        out[str(res)] = {"cells": cells, "rows": [[ci[k[0]], k[1], v[0], v[1]] for k, v in sorted(acc.items())]}
    return out


def area_table(ctx: Ctx, city: str, kind: str, months: int = 24, name_to_code: dict | None = None, window: int = 1):
    """Counts by type, area and month, queried in windows of `window` months (one grouped query over two years
    times out on the largest portals, and 3-month windows still drew 503s and timeouts on 2026-12-08)."""
    ds, typ, area, dt, layer = AREAS[(city, kind)]
    end = last_complete_month(ctx.today)
    mlist = month_range(end, months)
    rows, rec = windowed(ctx, city, ds, mlist, window,
                         lambda w: {"$select": f"{typ} AS t, {area} AS a, date_trunc_ym({dt}) AS m, count(*) AS n", "$where": w,
                                    "$group": "t, a, m", "$order": "t, a, m"}, [typ, area, dt], dt)
    T, A, M, N = [], [], [], []
    unmatched = 0
    for r in rows:
        a = normalize_area(city, layer, r.get("a"), name_to_code)
        if a is None or not r.get("m"):
            unmatched += int(float(r.get("n") or 0))
            continue
        T.append(r.get("t") or "(none)")
        A.append(a)
        M.append(r["m"][:7])
        N.append(int(float(r["n"])))
    table = pa.table({"type": T, "area": A, "month": M, "n": pa.array(N, pa.int32())})
    start = mlist[0]
    meta = {"layer": kind, "city": city, "geography": layer, "months": mlist, "rows": len(N), "unmatched": unmatched,
            "badge": "Measured", "receipt": rec, "source": src(ctx, city, ds),
            "title": f"{kind} by {layer.replace('_', ' ')} and month, {start} to {end}" + (f"; {unmatched:,} without a usable area left out" if unmatched else "")}
    return table, meta


def normalize_area(city: str, layer: str, v, name_to_code: dict | None = None):
    """Area value as the boundary layer's id. NYC 311 community boards come as 'NN BOROUGH' and become the
    community district code borough*100+NN, the borough code read from the borough boundary layer."""
    if v in (None, ""):
        return None
    s = str(v).strip()
    if layer == "community_district" and city == "nyc":
        if s.replace(".", "", 1).isdigit():
            return str(int(float(s)))
        parts = s.split(" ", 1)
        if len(parts) == 2 and parts[0].isdigit() and name_to_code:
            code = name_to_code.get(parts[1].strip().upper())
            return str(code * 100 + int(parts[0])) if code else None
        return None
    try:
        return str(int(float(s)))
    except ValueError:
        return s


def cta_routes(ctx: Ctx) -> dict:
    """Representative GTFS pattern of each route and direction (the most frequent), as lon/lat lines."""
    import tomllib

    from simchi.data.cds import load_cds
    T = DATA / "transit"
    frame = load_cds().frame
    routes = {r["id"]: r for r in json.loads((T / "routes.json").read_text())}
    shapes = json.loads((T / "shapes.json").read_text())
    pats = json.loads((T / "patterns.json").read_text())
    best = {}
    for p in pats:
        k = (p["route"], p["direction"])
        if k not in best or p.get("share_of_trips", 0) > best[k].get("share_of_trips", 0):
            best[k] = p
    feats = []
    for (rid, d), p in sorted(best.items()):
        xz = shapes.get(p["shape"])
        if not xz:
            continue
        lon, lat = frame.to_lonlat([q[0] for q in xz], [q[1] for q in xz])
        r = routes.get(rid, {})
        feats.append({"type": "Feature", "properties": {"route": rid, "direction": d, "name": r.get("long", ""), "mode": "rail" if r.get("type") == 1 else "bus",
                                                         "color": r.get("color", "#888888"), "trips_weekday": p.get("trips_weekday")},
                      "geometry": {"type": "LineString", "coordinates": [[round(float(a), 5), round(float(b), 5)] for a, b in zip(lon, lat)]}})
    meta = json.loads((T / "meta.json").read_text())
    src_ = tomllib.loads((DATA / "sources.toml").read_text())["gtfs_cta"]
    rec = R.pinned("data/transit/", meta["source_sha256"], "CTA GTFS static feed, derived extract", MODULE, ctx.sha,
                   dataset={"id": "gtfs", "domain": "transitchicago.com", "url": src_["source_url"]}, data_as_of=meta.get("built_utc"))
    return {"type": "FeatureCollection", "features": feats, "badge": "Measured", "receipt": rec,
            "title": f"{len(feats)} CTA route patterns ({sum(f['properties']['mode'] == 'rail' for f in feats)} rail)", "source": "CTA GTFS"}


def frame_params() -> dict:
    """The simulation frame (UTM 16N metres relative to an origin, z south) so the browser can place live tracks."""
    from simchi.data.cds import load_cds
    f = load_cds().frame
    return {"crs": "UTM zone 16N (WGS 84), metres; x = easting - e0, z = -(northing - n0)", "zone": 16, "e0": f.e0, "n0": f.n0}


def write_points_bin(table: pa.Table, path) -> str:
    """Crash points for the map as little-endian float32 records [lon, lat, month, serious] (16 bytes each),
    read in the browser without a Parquet reader."""
    import numpy as np
    a = np.empty((table.num_rows, 4), dtype="<f4")
    for j, c in enumerate(("lon", "lat", "month", "serious")):
        a[:, j] = table.column(c).to_numpy()
    open(path, "wb").write(a.tobytes())
    return hashlib.sha256(a.tobytes()).hexdigest()


def area_json(table: pa.Table) -> dict:
    """Area table as indexed rows [type, area, month, n] (indexes into the three lists), for the map."""
    T, A, M, N = (table.column(c).to_pylist() for c in ("type", "area", "month", "n"))
    types, areas, months = sorted(set(T)), sorted(set(A)), sorted(set(M))
    ti, ai, mi = ({v: i for i, v in enumerate(x)} for x in (types, areas, months))
    return {"types": types, "areas": areas, "months": months,
            "rows": [[ti[t], ai[a], mi[m], n] for t, a, m, n in zip(T, A, M, N)]}


def write_parquet(table: pa.Table, path) -> str:
    pq.write_table(table, path, compression="zstd")
    return hashlib.sha256(open(path, "rb").read()).hexdigest()


__all__ = ["crash_points", "hex_counts", "area_table", "area_json", "normalize_area", "cta_routes", "frame_params", "write_parquet", "write_points_bin", "CITY_NAME"]
