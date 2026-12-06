"""City layers for the terminal's map: New York and Los Angeles (python -m simchi.cities build nyc|la).

Every layer is built from an official source at build time and carries, in the city's manifest, its
source dataset, portal link, the last date in the data, the period covered, the rows read and the
method. Point datasets (crashes, crime, 311) are aggregated to a grid of about 450 m cells (0.004
degrees of latitude x 0.005 of longitude) over the dataset's own last 365 days of data, so a stale
dataset shows its last year, labelled with its dates, instead of looking current. No individual
record is stored: cells hold counts.
Roads come from OpenStreetMap (major classes, via Overpass; ODbL) where the build can reach it
(GitHub Actions); transit lines and stations from the agencies' GTFS feeds.
"""

from __future__ import annotations

import io
import json
import re
import sys
import time
import urllib.parse
import urllib.request
import zipfile
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

from simchi.paths import VIEWER

CELL_LAT, CELL_LON = 0.004, 0.005
OVERPASS = "https://overpass-api.de/api/interpreter"

CITIES = {
    "nyc": {
        "name": "New York City", "domain": "data.cityofnewyork.us", "center": [-73.95, 40.71], "zoom": 10.2,
        "layers": [
            {"key": "boundary", "title": "Boroughs", "kind": "polygons", "dataset": "gthc-hcne", "geom": "the_geom", "label": "boroname"},
            {"key": "areas", "title": "Neighborhood Tabulation Areas (2020)", "kind": "polygons", "dataset": "9nt8-h7nd", "geom": "the_geom", "label": "ntaname"},
            {"key": "transit", "title": "Subway lines and stations (MTA GTFS)", "kind": "gtfs", "url": "https://rrgtfsfeeds.s3.amazonaws.com/gtfs_subway.zip",
             "agency": "MTA New York City Transit"},
            {"key": "crashes", "title": "Motor vehicle crashes (NYPD)", "kind": "grid", "dataset": "h9gi-nx95", "date": "crash_date",
             "lat": "latitude", "lon": "longitude", "fields": ["number_of_persons_injured", "number_of_persons_killed"],
             "classes": {"injury": "number_of_persons_injured > 0", "fatal": "number_of_persons_killed > 0"}},
            {"key": "crime", "title": "Crime complaints (NYPD, year to date file)", "kind": "grid", "dataset": "5uac-w243", "date": "cmplnt_fr_dt",
             "lat": "latitude", "lon": "longitude", "fields": ["law_cat_cd"], "classes": {"felony": "law_cat_cd == 'FELONY'"}},
            {"key": "requests311", "title": "311 service requests (last 30 days of data)", "kind": "grid", "dataset": "erm2-nwe9", "date": "created_date",
             "lat": "latitude", "lon": "longitude", "fields": ["complaint_type"], "days": 30, "top_field": "complaint_type",
             "classes": {"street_light": "complaint_type == 'Street Light Condition'"}},
        ],
    },
    "la": {
        "name": "Los Angeles", "domain": "data.lacity.org", "center": [-118.38, 34.03], "zoom": 9.6,
        "layers": [
            {"key": "boundary", "title": "City boundary", "kind": "polygons", "dataset": "brvb-jr45", "geom": "the_geom", "label": "city"},
            {"key": "areas", "title": "Council districts (2021)", "kind": "polygons", "dataset": "pxeu-7j74", "geom": "polygon", "label": "name"},
            {"key": "transit", "title": "Metro rail lines and stations (LA Metro GTFS)", "kind": "gtfs",
             "url": "https://gitlab.com/LACMTA/gtfs_rail/-/raw/master/gtfs_rail.zip", "agency": "LA Metro"},
            {"key": "crime", "title": "Crime offenses (LAPD NIBRS; LAPD rounds locations to 0.01°)", "kind": "grid", "dataset": "k7nn-b2ep", "date": "date_occ",
             "lat": "hndrdth_lat", "lon": "hndrdth_lon", "fields": ["crime_against"], "classes": {"person": "crime_against == 'Person'"},
             "date_min": "2024-01-01"},
            {"key": "crashes", "title": "Traffic collisions (LAPD)", "kind": "grid", "dataset": "d5tf-ez2w", "date": "date_occ",
             "latlon_field": "location_1", "fields": [], "classes": {}},
            {"key": "requests311", "title": "MyLA311 service requests (2025 file, last 30 days of data)", "kind": "grid", "dataset": "h73f-gn57",
             "date": "createddate", "lat": "latitude", "lon": "longitude", "fields": ["requesttype"], "days": 30, "top_field": "requesttype",
             "classes": {}},
            {"key": "streetlights", "title": "Streetlights (Bureau of Street Lighting)", "kind": "grid_all", "dataset": "twzm-wihy",
             "point_field": "the_geom", "fields": [], "classes": {}},
        ],
    },
}


def _get(url: str, tries: int = 4, timeout: int = 180) -> bytes:
    last = None
    for k in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "SimChicago-terminal/0.1"}), timeout=timeout) as r:
                return r.read()
        except Exception as e:   # noqa: BLE001  (portal outages: retry with backoff, then report the layer unavailable)
            last = e
            time.sleep(5 * 2 ** k)
    raise RuntimeError(f"{url}: {last}")


def soda(domain: str, dataset: str, params: dict) -> list:
    return json.loads(_get(f"https://{domain}/resource/{dataset}.json?{urllib.parse.urlencode(params)}"))


def soda_all(domain: str, dataset: str, select: str, where: str | None, page: int = 50000, max_rows: int = 2_000_000) -> pd.DataFrame:
    rows, off = [], 0
    while off < max_rows:
        p = {"$select": select, "$limit": page, "$offset": off, "$order": ":id"}
        if where:
            p["$where"] = where
        part = soda(domain, dataset, p)
        rows += part
        off += len(part)
        if len(part) < page:
            break
    return pd.DataFrame(rows)


def soda_recent(domain: str, dataset: str, select: str, date_col: str, days: int, page: int = 50000, max_rows: int = 1_500_000,
                now: pd.Timestamp | None = None) -> tuple[pd.DataFrame, pd.Timestamp]:
    """The last `days` days of records without any $where clause: pages newest first (ties broken by
    :id, so no row is skipped or repeated), drops future-dated records, stops past end - days.
    Used when a portal's filter queries fail (NYC returned 503 for every $where on 2026-12-06)."""
    now = now or pd.Timestamp.now(tz="UTC").tz_localize(None)
    rows, off, end = [], 0, None
    while off < max_rows:
        part = soda(domain, dataset, {"$select": select, "$limit": page, "$offset": off, "$order": f"{date_col} DESC, :id"})
        rows += part
        off += len(part)
        t = pd.to_datetime(pd.Series([r.get(date_col) for r in part]), errors="coerce")
        ok = t[t <= now]
        if end is None and len(ok):
            end = ok.max()
        if len(part) < page or (end is not None and t.min() <= end - pd.Timedelta(days=days)):
            break
    df = pd.DataFrame(rows)
    if end is None or not len(df):
        raise RuntimeError("no dated records")
    t = pd.to_datetime(df[date_col], errors="coerce")
    return df[(t > end - pd.Timedelta(days=days)) & (t <= end)].reset_index(drop=True), end


# ----------------------------------------------------------------------------- layer builders
def _simplify(geom: dict, tol: float) -> dict:
    from shapely.geometry import mapping, shape
    g = shape(geom).simplify(tol, preserve_topology=True)
    return json.loads(json.dumps(mapping(g)), parse_float=lambda x: round(float(x), 5))


def build_polygons(city: dict, L: dict) -> tuple[dict, dict]:
    rows = soda(city["domain"], L["dataset"], {"$limit": 5000})
    feats = [{"type": "Feature", "properties": {"name": str(r.get(L["label"], "")).strip()}, "geometry": _simplify(r[L["geom"]], 0.0003)}
             for r in rows if r.get(L["geom"])]
    return {"type": "FeatureCollection", "features": feats}, {"rows": len(rows)}


def cell_of(lat: np.ndarray, lon: np.ndarray):
    return np.floor(lat / CELL_LAT).astype(int), np.floor(lon / CELL_LON).astype(int)


def grid(df: pd.DataFrame, lat: str, lon: str, classes: dict) -> dict:
    """Counts per cell: total and one count per class (pandas query expression on the rows)."""
    d = df.copy()
    d[lat] = pd.to_numeric(d[lat], errors="coerce")
    d[lon] = pd.to_numeric(d[lon], errors="coerce")
    d = d[d[lat].between(20, 60) & d[lon].between(-130, -60)]
    for c in list(d.columns):
        if c.startswith("number_of"):
            d[c] = pd.to_numeric(d[c], errors="coerce").fillna(0)
    i, j = cell_of(d[lat].to_numpy(float), d[lon].to_numpy(float))
    d = d.assign(ci=i, cj=j)
    for name, expr in classes.items():
        d[name] = d.eval(expr).astype(int)
    agg = d.groupby(["ci", "cj"]).agg(total=(lat, "size"), **{k: (k, "sum") for k in classes}).reset_index()
    feats = [{"type": "Feature", "properties": {"n": int(r.total), **{k: int(getattr(r, k)) for k in classes}},
              "geometry": {"type": "Point", "coordinates": [round((r.cj + 0.5) * CELL_LON, 5), round((r.ci + 0.5) * CELL_LAT, 5)]}}
             for r in agg.itertuples()]
    return {"type": "FeatureCollection", "features": feats}, int(len(d))


def robust_end(mx: pd.Timestamp, monthly: list) -> pd.Timestamp:
    """min(latest record, end of the last month with at least half the largest monthly count)."""
    mm = pd.DataFrame(monthly)
    if not len(mm):
        return mx
    mm["n"], mm["m"] = mm["n"].astype(int), pd.to_datetime(mm["m"])
    ok = mm[mm["n"] >= 0.5 * mm["n"].max()]
    return min(mx, ok["m"].max() + pd.offsets.MonthEnd(0) + pd.Timedelta(hours=23, minutes=59, seconds=59))


def build_grid(city: dict, L: dict) -> tuple[dict, dict]:
    dom, ds, dc = city["domain"], L["dataset"], L["date"]
    cols = ([L["latlon_field"]] if L.get("latlon_field") else [L["lat"], L["lon"]]) + L["fields"] + ([dc] if dc not in L["fields"] else [])
    method = "filtered"
    try:
        w0 = f"{dc} <= '{datetime.now(timezone.utc):%Y-%m-%dT%H:%M:%S}'"          # some files hold dates in the future (data errors)
        if L.get("date_min"):
            w0 += f" AND {dc} >= '{L['date_min']}T00:00:00'"
        mx = pd.Timestamp(soda(dom, ds, {"$select": f"max({dc}) as mx", "$where": w0})[0]["mx"])
        # robust end: the end of the last calendar month whose count is at least half the largest monthly
        # count over the file's last 24 months (some files keep a trickle of records after the bulk stops:
        # LA's 2025 MyLA311 file has ~117,000 requests in March 2025, ~14,000 in April, then mostly graffiti)
        monthly = soda(dom, ds, {"$select": f"date_trunc_ym({dc}) as m, count(*) as n",
                                 "$where": f"{w0} AND {dc} > '{mx - pd.Timedelta(days=730):%Y-%m-%dT%H:%M:%S}'", "$group": "m", "$limit": 100})
        end = robust_end(mx, monthly)
        start = end - pd.Timedelta(days=L.get("days", 365))
        df = soda_all(dom, ds, ", ".join(cols), f"{dc} > '{start:%Y-%m-%dT%H:%M:%S}' AND {dc} <= '{end:%Y-%m-%dT%H:%M:%S}'")
    except RuntimeError:
        # the portal's filter queries fail: newest-first paging (no robust end; the period is the file's latest days)
        method = "newest-first paging (the portal's filter queries failed at build time)"
        df, end = soda_recent(dom, ds, ", ".join(cols), dc, L.get("days", 365))
        start = end - pd.Timedelta(days=L.get("days", 365))
    if L.get("latlon_field"):
        loc = df[L["latlon_field"]].map(lambda v: v if isinstance(v, dict) else {})
        df["lat"], df["lon"] = loc.map(lambda v: v.get("latitude")), loc.map(lambda v: v.get("longitude"))
        lat, lon = "lat", "lon"
    else:
        lat, lon = L["lat"], L["lon"]
    fc, used = grid(df, lat, lon, L["classes"])
    meta = {"data_through": str(end.date()), "period": [str(start.date()), str(end.date())], "rows": int(len(df)), "rows_located": used,
            "classes": {k: int(sum(f["properties"][k] for f in fc["features"])) for k in L["classes"]}, "method": method}
    if L.get("top_field") and len(df):
        meta["top_types"] = df[L["top_field"]].value_counts().head(8).to_dict()
    return fc, meta


def build_grid_all(city: dict, L: dict) -> tuple[dict, dict]:
    df = soda_all(city["domain"], L["dataset"], L["point_field"], None, max_rows=600_000)
    pts = df[L["point_field"]].map(lambda v: (v or {}).get("coordinates") if isinstance(v, dict) else None).dropna()
    xy = pd.DataFrame(pts.tolist(), columns=["lon", "lat"])
    fc, used = grid(xy, "lat", "lon", {})
    return fc, {"rows": int(len(df)), "rows_located": used}


def build_gtfs(city: dict, L: dict) -> tuple[dict, dict]:
    z = zipfile.ZipFile(io.BytesIO(_get(L["url"])))
    rd = lambda n: pd.read_csv(z.open(n), dtype=str, keep_default_na=False)  # noqa: E731
    routes, trips, stops, shapes = rd("routes.txt"), rd("trips.txt"), rd("stops.txt"), rd("shapes.txt")
    routes = routes[routes["route_type"].isin(["0", "1", "2"])]
    shapes["lat"], shapes["lon"], shapes["seq"] = shapes["shape_pt_lat"].astype(float), shapes["shape_pt_lon"].astype(float), shapes["shape_pt_sequence"].astype(int)
    n = shapes.groupby("shape_id").size()
    feats = []
    for r in routes.itertuples():
        sids = trips.loc[trips["route_id"] == r.route_id, "shape_id"].unique()
        sids = [s for s in sids if s in n.index]
        if not sids:
            continue
        best = max(sids, key=lambda s: n[s])
        pts = shapes[shapes["shape_id"] == best].sort_values("seq")
        color = "#" + (r.route_color or "888888")
        feats.append({"type": "Feature", "properties": {"route": r.route_short_name or r.route_id, "name": r.route_long_name, "color": color, "kind": "line"},
                      "geometry": _simplify({"type": "LineString", "coordinates": pts[["lon", "lat"]].values.tolist()}, 0.0001)})
    st = stops[stops.get("location_type", pd.Series("", index=stops.index)).isin(["1"])] if "location_type" in stops else stops
    if st.empty:
        st = stops[stops.get("parent_station", pd.Series("", index=stops.index)) == ""]
    for s in st.itertuples():
        feats.append({"type": "Feature", "properties": {"name": s.stop_name, "kind": "station"},
                      "geometry": {"type": "Point", "coordinates": [round(float(s.stop_lon), 5), round(float(s.stop_lat), 5)]}})
    return {"type": "FeatureCollection", "features": feats}, {"routes": int(sum(f["properties"]["kind"] == "line" for f in feats)),
                                                              "stations": int(sum(f["properties"]["kind"] == "station" for f in feats))}


def build_roads(city: dict, boundary: dict) -> tuple[dict, dict]:
    """Major OSM roads in the bounding box of the city's official boundary layer, kept if they touch it."""
    from shapely.geometry import LineString, shape
    from shapely.ops import unary_union
    from shapely.prepared import prep
    area = unary_union([shape(f["geometry"]) for f in boundary["features"]])
    w, so, e, n = area.bounds
    q = (f'[out:json][timeout:240];way["highway"~"^(motorway|trunk|primary|secondary|tertiary)$"]({so:.4f},{w:.4f},{n:.4f},{e:.4f});out geom;')
    d = json.loads(_get(OVERPASS + "?" + urllib.parse.urlencode({"data": q}), tries=3, timeout=300))
    cls = {"motorway": "1", "trunk": "1", "primary": "2", "secondary": "2", "tertiary": "3"}
    inside, feats = prep(area), []
    for el in d.get("elements", []):
        g = el.get("geometry")
        if not g or len(g) < 2:
            continue
        xy = [[round(p["lon"], 5), round(p["lat"], 5)] for p in g]
        if not inside.intersects(LineString(xy)):
            continue
        feats.append({"type": "Feature", "properties": {"c": cls.get(el["tags"].get("highway"), "3"), "n": el["tags"].get("name", "")},
                      "geometry": {"type": "LineString", "coordinates": xy}})
    if not feats:
        raise RuntimeError("Overpass returned no roads inside the boundary")
    return {"type": "FeatureCollection", "features": feats}, {"ways": len(feats), "osm_base": d.get("osm3s", {}).get("timestamp_osm_base")}


BUILDERS = {"polygons": build_polygons, "grid": build_grid, "grid_all": build_grid_all, "gtfs": build_gtfs}


def build(key: str, out: Path) -> dict:
    city = CITIES[key]
    out.mkdir(parents=True, exist_ok=True)
    man = {"city": key, "name": city["name"], "center": city["center"], "zoom": city["zoom"], "portal": f"https://{city['domain']}",
           "built_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"), "cell_deg": [CELL_LAT, CELL_LON], "layers": []}
    for L in city["layers"] + [{"key": "roads", "title": "Major roads (OpenStreetMap, ODbL)", "kind": "roads"}]:
        entry = {k: L[k] for k in ("key", "title", "kind") if k in L}
        if L.get("dataset"):
            entry["dataset"] = L["dataset"]
            entry["link"] = f"https://{city['domain']}/d/{L['dataset']}"
        if L.get("url"):
            entry["link"] = L["url"]
        try:
            fc, meta = build_roads(city, json.loads((out / "boundary.json").read_text())) if L["kind"] == "roads" else BUILDERS[L["kind"]](city, L)
            (out / f"{L['key']}.json").write_text(json.dumps(fc, separators=(",", ":")))
            entry.update(meta, status="ok", features=len(fc["features"]))
        except Exception as e:   # noqa: BLE001
            entry.update(status="unavailable", reason=re.sub(r"https?://([^/\s]+)\S*", r"\1", f"{type(e).__name__}: {e}")[:200])
        man["layers"].append(entry)
        print(key, L["key"], entry.get("status"), entry.get("features", entry.get("reason", ""))[:120] if isinstance(entry.get("reason"), str) else entry.get("features"), flush=True)
    (out / "manifest.json").write_text(json.dumps(man, indent=1))
    return man


def main(argv=None):
    a = sys.argv[1:] if argv is None else argv
    keys = list(CITIES) if not a[1:] or a[1] == "all" else a[1:]
    out_root = VIEWER / "dist" / "data" / "city"
    for k in keys:
        build(k, out_root / k)


if __name__ == "__main__":
    main()
