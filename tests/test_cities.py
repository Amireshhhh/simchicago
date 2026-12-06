"""simchi.cities on constructed data with known answers: grid cell counts and classes, the robust
end of a file that trails off, GTFS parsing (rail routes only, longest shape, parent stations)."""

import io
import zipfile

import pandas as pd

from simchi import cities as C


def test_grid_counts_and_classes():
    # cells are 0.004 deg lat x 0.005 deg lon; two points share a cell, one is elsewhere, one is off-map
    df = pd.DataFrame({"lat": [40.7001, 40.7002, 40.7101, 0.0], "lon": [-73.9001, -73.9002, -73.9001, 0.0],
                       "sev": ["fatal", "minor", "fatal", "fatal"]})
    fc, used = C.grid(df, "lat", "lon", {"fatal": "sev == 'fatal'"})
    assert used == 3
    cells = sorted((f["properties"]["n"], f["properties"]["fatal"]) for f in fc["features"])
    assert cells == [(1, 1), (2, 1)]
    lon, lat = next(f["geometry"]["coordinates"] for f in fc["features"] if f["properties"]["n"] == 2)
    assert abs(lat - 40.702) < 1e-9 and abs(lon - (-73.9025)) < 1e-9      # centre of cell [40.700, 40.704) x [-73.905, -73.900)


def test_robust_end_drops_a_trickle_after_the_bulk():
    mx = pd.Timestamp("2025-12-20")
    monthly = [{"m": "2025-01-01", "n": 100000}, {"m": "2025-02-01", "n": 90000}, {"m": "2025-03-01", "n": 117000},
               {"m": "2025-04-01", "n": 14000}, {"m": "2025-12-01", "n": 30}]
    assert C.robust_end(mx, monthly) == pd.Timestamp("2025-03-31 23:59:59")
    assert C.robust_end(pd.Timestamp("2025-03-10"), monthly) == pd.Timestamp("2025-03-10")   # never later than the last record
    assert C.robust_end(mx, []) == mx


def _zip(files):
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w") as z:
        for n, t in files.items():
            z.writestr(n, t)
    return b.getvalue()


def test_gtfs_rail_routes_longest_shape_and_stations(monkeypatch):
    feed = _zip({
        "routes.txt": "route_id,route_short_name,route_long_name,route_type,route_color\nR1,1,Red,1,EE352E\nB9,9,Bus,3,000000\n",
        "trips.txt": "route_id,trip_id,shape_id\nR1,t1,s_short\nR1,t2,s_long\nB9,t3,s_bus\n",
        "shapes.txt": "shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\n"
                      "s_short,40.0,-73.0,1\ns_short,40.1,-73.0,2\n"
                      "s_long,40.0,-73.0,1\ns_long,40.05,-73.01,2\ns_long,40.1,-73.0,3\n"
                      "s_bus,41,-74,1\ns_bus,41.1,-74,2\n",
        "stops.txt": "stop_id,stop_name,stop_lat,stop_lon,location_type,parent_station\nP1,Main St,40.0,-73.0,1,\nC1,Main St N,40.0,-73.0,0,P1\n",
    })
    monkeypatch.setattr(C, "_get", lambda url, **k: feed)
    fc, meta = C.build_gtfs({}, {"url": "constructed"})
    assert meta == {"routes": 1, "stations": 1}
    line = next(f for f in fc["features"] if f["properties"]["kind"] == "line")
    assert line["properties"]["color"] == "#EE352E" and line["properties"]["route"] == "1"
    assert len(line["geometry"]["coordinates"]) == 3                       # the longest shape was chosen (not simplified away: off-line point)
    st = next(f for f in fc["features"] if f["properties"]["kind"] == "station")
    assert st["properties"]["name"] == "Main St"


def test_catalog_uses_each_portals_frequency_field_and_reports(tmp_path):
    import datetime as dt
    import json

    from simchi.portal import catalog as K
    now = dt.datetime(2026, 12, 6, tzinfo=dt.timezone.utc)
    raw = [{"resource": {"id": "abcd-1234", "name": "x", "type": "dataset", "data_updated_at": "2026-10-01T00:00:00Z"},
            "classification": {"domain_metadata": [{"key": "Update_Update-Frequency", "value": "Daily"}, {"key": "Dataset-Information_Agency", "value": "DOT"}]}}]
    cat = K.normalise(raw, now=now, city="nyc")
    d = cat["datasets"][0]
    assert d["period_days"] == 1 and d["status"] == "overdue" and d["owner"] == "DOT" and cat["domain"] == "data.cityofnewyork.us"
    assert K.parse_period("Every weekday") == 1 and K.parse_period("every 15 minutes") == 1
    out = K.report(cat, tmp_path / "f.json")
    assert json.loads(out.read_text())["portals"]["nyc"]["declared_daily_overdue"] == 1


def test_soda_recent_pages_newest_first_and_drops_future_records(monkeypatch):
    # 10 records, one future-dated; page size 3; last 3 days before the newest valid record (2026-12-05)
    dates = ["2027-05-01", "2026-12-05", "2026-12-05", "2026-12-04", "2026-12-03", "2026-12-02", "2026-12-01", "2026-11-30", "2026-11-29", "2026-11-28"]
    calls = []

    def fake(domain, ds, p):
        calls.append(p["$offset"])
        assert "$where" not in p and p["$order"].endswith(", :id")
        return [{"d": d, "i": i} for i, d in enumerate(dates)][p["$offset"]:p["$offset"] + p["$limit"]]
    monkeypatch.setattr(C, "soda", fake)
    df, end = C.soda_recent("x", "y", "d", "d", days=3, page=3, now=pd.Timestamp("2026-12-06"))
    assert end == pd.Timestamp("2026-12-05")
    assert sorted(df["d"]) == ["2026-12-03", "2026-12-04", "2026-12-05", "2026-12-05"]     # (end - 3 days, end]
    assert calls == [0, 3]                                                               # stopped once a page reached end - 3 days
