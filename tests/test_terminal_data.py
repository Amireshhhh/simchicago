"""simchi.terminal on constructed data: SODA adapter, exact statistics, receipts and wording, boards, map layers,
boundaries and the offline build."""
import gzip
import hashlib
import io
import json
import math
import re
from datetime import date

import pytest

from simchi.paths import DATA
from simchi.terminal import boards as B
from simchi.terminal import build as TB
from simchi.terminal import feed, geo, maplayers
from simchi.terminal import receipts as R
from simchi.terminal import soda
from simchi.terminal import stats as S

TODAY = date(2026, 12, 8)


# ---------------------------------------------------------------- SODA adapter
def test_typed_filters_reject_bad_values():
    F = soda.Filter
    assert soda.where([F("injuries_fatal", "Number", ">", "2")]) == "injuries_fatal > 2"
    assert soda.where([F("x", "Number", "<=", 2.5)]) == "x <= 2.5"
    for bad in ["abc", "", None, "nan", "inf", float("nan"), True]:
        with pytest.raises(soda.FilterError):
            soda.where([F("x", "Number", "=", bad)])
    assert soda.where([F("crash_date", "Calendar date", ">=", "2024-01-01")]) == "crash_date >= '2024-01-01T00:00:00'"
    with pytest.raises(soda.FilterError):
        soda.where([F("crash_date", "Calendar date", ">=", "01/02/2024")])
    with pytest.raises(soda.FilterError):
        soda.where([F("x; drop", "Text", "=", "a")])
    with pytest.raises(soda.FilterError):
        soda.where([F("x", "Text", ">", "a")])
    assert soda.where([F("sr_type", "Text", "contains", "rat's")]) == "upper(sr_type) like '%RAT''S%'"
    assert soda.where([F("closed_date", "Calendar date", "null")]) == "closed_date IS NULL"


def test_query_url_and_token_header(monkeypatch):
    u = soda.query_url("data.cityofchicago.org", "85ca-t3if", {"$select": "count(*)", "where": "a > 1"})
    assert u.startswith("https://data.cityofchicago.org/resource/85ca-t3if.json?") and "%24where=a%20%3E%201" in u
    with pytest.raises(ValueError):
        soda.query_url("evil.example.com", "85ca-t3if", {})
    with pytest.raises(ValueError):
        soda.query_url("data.cityofchicago.org", "../x", {})
    seen = {}

    class Resp(io.BytesIO):
        def __enter__(self): return self
        def __exit__(self, *a): return False

    def urlopen(req, timeout=0):
        seen["url"], seen["hdr"] = req.full_url, dict(req.header_items())
        return Resp(b'[{"n":"3"}]')
    monkeypatch.setattr(soda.urllib.request, "urlopen", urlopen)
    monkeypatch.setenv("SOCRATA_APP_TOKEN", "tok123")
    r = soda.fetch("data.cityofnewyork.us", "h9gi-nx95", {"$select": "count(*)"})
    assert seen["hdr"]["X-app-token"] == "tok123" and "tok123" not in seen["url"] and "tok123" not in json.dumps(r)
    assert r["rows"] == [{"n": "3"}] and len(r["sha256"]) == 64


def test_fetch_retries_then_pages(monkeypatch):
    monkeypatch.setattr(soda.time, "sleep", lambda s: None)
    calls = []

    class E(Exception):
        code = 503

    def req(url):
        calls.append(url)
        if len(calls) == 1:
            raise E()
        off = int(url.split("%24offset=")[1].split("&")[0]) if "%24offset=" in url else 0
        return json.dumps([{"i": off + k} for k in range(2 if off < 4 else 1)]).encode()
    r = soda.fetch_all("data.lacity.org", "pi9x-tg5x", {"$order": ":id"}, page=2, request=req)
    assert [x["i"] for x in r["rows"]] == [0, 1, 2, 3, 4] and r["pages"] == 3
    with pytest.raises(ValueError):
        soda.fetch_all("data.lacity.org", "pi9x-tg5x", {}, request=req)

    class E4(Exception):
        code = 400
    n = []

    def bad(url):
        n.append(1)
        raise E4()
    with pytest.raises(E4):
        soda.fetch("data.lacity.org", "pi9x-tg5x", {}, request=bad)
    assert len(n) == 1                                  # a 400 is not retried


# ---------------------------------------------------------------- statistics
def test_weighted_median_and_helpers():
    assert S.weighted_median([(1, 1), (2, 1), (10, 1)]) == 2
    assert S.weighted_median([(1, 1), (3, 1)]) == 2
    assert S.weighted_median([(5, 3), (1, 1)]) == 5
    assert S.weighted_median([(1, 2), (3, 2)]) == 2
    assert S.weighted_median([]) is None and S.weighted_median([(4, 0)]) is None
    assert [S.hour_of(x) for x in ["9:35", "09:35", "0935", "935", "23:59", "24:00", "x", None, "12:61"]] == [9, 9, 9, 9, 23, None, None, None, None]
    assert S.last_complete_month(date(2026, 1, 15)) == "2025-12" and S.month_range("2026-02", 3) == ["2025-12", "2026-01", "2026-02"]
    assert S.days_between_pairs([{"a": "2026-01-01T00:00:00.000", "z": "2026-01-04T00:00:00.000", "n": "5"}, {"a": "2026-01-01", "z": None, "n": "2"}], "a", "z") == [(3, 5)]


# ---------------------------------------------------------------- receipts and wording
def _rec():
    return R.portal("data.cityofchicago.org", "85ca-t3if", "Crashes", "https://x/q", "2026-12-08T00:00:00Z", "a" * 64, None, {"crash_date": ""}, "m", "c")


def test_receipt_and_language_rules():
    ok = {"badge": "Measured", "title": "Crashes rose 3%", "receipt": _rec()}
    assert R.problems(ok) == [] and ok["receipt"]["fields"]["crash_date"] == "the portal gives no description"
    assert "no receipt" in R.problems({"badge": "Measured", "title": "x"})
    assert R.problems({"badge": "Simulated", "receipt": _rec()})[0].startswith("badge")
    assert "Exploratory item in a public view" in R.problems({"badge": "Exploratory", "receipt": _rec()})
    assert R.problems({"badge": "Exploratory", "receipt": _rec()}, public=False) == []
    for verb in ["Speeding kills", "delay leads to crashes", "Rain caused delays", "Slow buses drive riders away", "this drove the change"]:
        assert any("causal" in p for p in R.problems({**ok, "title": verb})), verb
        assert R.problems({**ok, "title": verb, "causal_test_passed": True}) == []
    assert R.problems({**ok, "title": "Blocked Driveway is the top complaint"}) == []
    assert R.problems({"badge": "Insufficient data"}) == ["Insufficient data without a reason"]
    r = _rec()
    r["sha256"] = ""
    assert "receipt lacks sha256" in R.problems({**ok, "receipt": r})


# ---------------------------------------------------------------- boards with a constructed portal
class FakeCtx(B.Ctx):
    def __init__(self, handler, **kw):
        super().__init__(today=TODAY, sha="abc", **kw)
        self.handler, self.calls = handler, []

    def meta(self, city, ds):
        return {"name": ds, "rows_updated": "2026-12-07T00:00:00Z", "columns": {"processing_time": "Days from application to issue", "residential_unit_change": ""}}

    def query(self, city, ds, params, fields, paged=False):
        self.calls.append((city, ds, params))
        rows = self.handler(city, ds, params)
        rec = R.portal(soda.DOMAINS[city], ds, ds, soda.query_url(soda.DOMAINS[city], ds, params), "2026-12-08T00:00:00Z", "b" * 64,
                       "2026-12-07T00:00:00Z", {f: self.meta(city, ds)["columns"].get(f, "") for f in fields}, "simchi.terminal.boards", "abc")
        return rows, rec


def months(n_end="2026-11", k=36, f=lambda i: 100 + i):
    return [{"m": f"{m}-01T00:00:00.000", "n": str(f(i))} for i, m in enumerate(S.month_range(n_end, k))]


def handler(city, ds, p):
    sel = p.get("$select", "")
    if sel.startswith("date_trunc_ym(") and "sum(" not in sel:
        return months()
    if "AS street" in sel:
        return [{"street": "WESTERN AVE", "n": "30"}, {"street": "PULASKI RD", "n": "15"}, {"n": "99"}]
    if "AS d," in sel and " AS h" in sel:
        return [{"d": "2026-12-07T00:00:00.000", "h": "17", "n": "9"}, {"d": "2026-12-06T00:00:00.000", "h": "3", "n": "2"}]
    if "AS d," in sel:
        return [{"d": "2026-12-07T00:00:00.000", "t": "17:05", "n": "4"}, {"d": "2026-12-07T00:00:00.000", "t": "bad", "n": "1"}]
    if sel.startswith("sr_type AS k, count(*)") or sel.startswith("complaint_type AS k, count(*)"):
        return [{"k": "Graffiti", "n": "50"}, {"k": "Pothole", "n": "40"}]
    if "AS a, date_trunc_ymd" in sel and ("sr_type" in sel or "complaint_type" in sel):
        lo, hi = re.findall(r"'(\d{4}-\d{2}-\d{2})T", p["$where"])[:2]   # the portal applies the created-date window
        return [r for r in [{"k": "Graffiti", "a": "2026-11-01T00:00:00.000", "z": "2026-11-03T00:00:00.000", "n": "3"},
                            {"k": "Graffiti", "a": "2026-11-01T00:00:00.000", "z": "2026-11-11T00:00:00.000", "n": "1"},
                            {"k": "Graffiti", "a": "2026-11-02T00:00:00.000", "n": "4"},
                            {"k": "Pothole", "a": "2026-11-01T00:00:00.000", "z": "2026-11-01T00:00:00.000", "n": "2"}] if lo <= r["a"][:10] < hi]
    if " AS k, count(*)" in sel:
        return [{"k": "27", "n": "500"}, {"k": "42", "n": "300"}, {"k": None, "n": "1"}]
    if "processing_time AS v" in sel:
        return [{"k": "NEW", "v": "10", "n": "3"}, {"k": "NEW", "v": "40", "n": "1"}, {"k": "EASY", "v": "1", "n": "4"}]
    if "AS a, date_trunc_ymd" in sel:
        return [{"k": "NB", "a": "2026-06-01T00:00:00.000", "z": "2026-06-21T00:00:00.000", "n": "2"}]
    if sel.startswith("date_trunc_ym") or "sum(" in sel:
        return []
    raise AssertionError(sel)


def test_streets_board_numbers_and_titles():
    ctx = FakeCtx(handler)
    ps = {p["id"].split(".")[-1]: p for p in B.streets(ctx, "chi")}
    m = ps["monthly"]
    # 36 months valued 100..135: last 12 = 124..135, previous 12 = 112..123
    last, prev = sum(range(124, 136)), sum(range(112, 124))
    assert m["kpi"]["value"] == last and math.isclose(m["kpi"]["change"], (last - prev) / prev)
    assert m["title"].startswith(f"{last:,} crashes recorded in the 12 months to 2026-11") and m["badge"] == "Measured"
    c = ps["corridors"]
    assert c["data"]["rows"][0] == {"label": "WESTERN AVE", "value": 10.0} and len(c["data"]["rows"]) == 2   # 30 over 2023-2025
    h = ps["heat"]
    assert h["data"]["values"][0][17] == 9 and h["data"]["values"][6][3] == 2 and h["title"].startswith("Crashes peak on Mon at 17:00")
    for p in ps.values():
        assert R.problems(p) == [], p["id"]
    la = {p["id"].split(".")[-1]: p for p in B.streets(FakeCtx(handler), "la")}
    assert la["serious"]["badge"] == "Insufficient data" and la["serious"]["reason"].startswith("not published by this city")
    assert la["heat"]["data"]["values"][0][17] == 4 and la["heat"]["data"]["unparsed_time"] == 1          # the 'bad' time
    assert "1 crashes without a usable time are left out" in la["heat"]["note"]


def test_services_close_time_median_and_open_share():
    ps = {p["id"].split(".")[-1]: p for p in B.services(FakeCtx(handler), "chi")}
    rows = {r["label"]: r for r in ps["close"]["data"]["rows"]}
    assert rows["Graffiti"]["value"] == 2 and rows["Graffiti"]["requests"] == 8 and rows["Graffiti"]["open_share"] == 0.5     # 3x2d, 1x10d
    assert rows["Pothole"]["value"] == 0
    assert ps["close"]["title"].startswith("Of the 10 most requested types, Graffiti takes longest to close: median 2 days")
    assert ps["area"]["data"]["rows"][0] == {"label": "27", "value": 500}
    # 311 is queried in windows: 36 one-month windows for volume, 12 for the open backlog, six 15-day windows of
    # created dates covering the 90 days for time to close; each receipt names the windows and hashes every response
    ctx = FakeCtx(handler)
    ps = {p["id"].split(".")[-1]: p for p in B.services(ctx, "chi")}
    sels = [q[2]["$select"] for q in ctx.calls]
    assert sum(s.startswith("date_trunc_ym(created_date)") for s in sels) == 36 + 12
    pw = [q[2]["$where"] for q in ctx.calls if "AS a, date_trunc_ymd" in q[2]["$select"]]
    assert len(pw) == 6 and pw[0].startswith("created_date >= '2026-09-09T00:00:00' AND created_date < '2026-09-24T00:00:00'")
    assert pw[-1].startswith("created_date >= '2026-11-23T00:00:00' AND created_date < '2026-12-08T00:00:00'")
    assert "(and 5 more windows of 15 days created; sha256 over all responses)" in ps["close"]["receipt"]["query"]
    assert "(and 35 more windows of 1 month; sha256 over all responses)" in ps["volume"]["receipt"]["query"]
    assert ps["close"]["receipt"]["sha256"] == hashlib.sha256(("b" * 64 * 6).encode()).hexdigest()
    la = B.services(FakeCtx(handler), "la")
    assert len(la) == 1 and la[0]["reason"].startswith("not published by this city: no current 311")


def test_permits_processing_and_undocumented_field():
    ps = {p["id"].split(".")[-1]: p for p in B.permits(FakeCtx(handler), "chi")}
    pr = ps["processing"]
    assert {r["label"]: r["value"] for r in pr["data"]["rows"]} == {"NEW": 10, "EASY": 1}
    assert pr["title"].startswith("Median 5.5 for permits issued") and "Days from application to issue" in pr["units"]
    assert ps["units"]["badge"] == "Insufficient data" and "no description" in ps["units"]["reason"]
    nyc = {p["id"].split(".")[-1]: p for p in B.permits(FakeCtx(handler), "nyc")}
    assert nyc["processing"]["data"]["rows"][0]["value"] == 20


def test_failed_query_becomes_insufficient_data():
    def boom(city, ds, p):
        raise TimeoutError("portal slow")
    ps = B.streets(FakeCtx(boom), "nyc")
    assert all(p["badge"] == "Insufficient data" and "TimeoutError" in p["reason"] for p in ps)


def test_transit_board_uses_pinned_mirror_and_findings():
    ps = {p["id"].split(".")[-1]: p for p in B.transit(FakeCtx(handler), "chi")}
    r = ps["ridership"]
    assert r["receipt"]["source"] == "pinned" and r["data"]["x"][-1] == "2026-08" and R.problems(r) == []
    assert ps["delivered"]["badge"] == "Insufficient data" and "W2" in ps["delivered"]["reason"]
    f = json.loads((DATA.parent / "reports/findings.json").read_text())
    assert len(ps["tests"]["data"]["rows"]) == len([t for t in f["tested"] if t.get("domain") != R.SIM_DOMAIN])


def test_every_queried_field_exists_in_the_catalog():
    """Ids and fields were read from the committed catalogs; this keeps them true."""
    def cols(city, ds):
        with gzip.open(DATA / "portal" / B.CATALOG[city], "rt") as fh:
            d = next(x for x in json.load(fh)["datasets"] if x["id"] == ds)
        return {c["field"] for c in d["columns"]}
    for city, c in B.STREETS.items():
        f = {c["date"], *c["serious_fields"]} | {k for k in (c["time"], c["street"]) if k}
        f |= {k for k in maplayers.CRASH_POINTS[city].values() if isinstance(k, str)} | set(maplayers.CRASH_POINTS[city]["sev"])
        assert f <= cols(city, c["ds"]), (city, f - cols(city, c["ds"]))
    for city, c in B.SERVICES.items():
        if c:
            assert {c["created"], c["closed"], c["type"], c["area"]} <= cols(city, c["ds"])
    for city, c in B.PERMITS.items():
        assert {k for k in (c["issued"], c["type"], c["proc"], c["start"], c["units"]) if k} <= cols(city, c["ds"])
    for (city, _), (ds, typ, area, dt, _) in maplayers.AREAS.items():
        assert {typ, area, dt} <= cols(city, ds)
    for (city, _), (ds, key, _) in geo.LAYERS.items():
        assert key in cols(city, ds)


# ---------------------------------------------------------------- map layers and boundaries
def test_crash_points_and_hexes():
    rows = {"chi": [{"crash_date": "2025-01-05T10:00:00.000", "latitude": "41.88", "longitude": "-87.63", "injuries_fatal": "1"},
                    {"crash_date": "2026-11-30T10:00:00.000", "latitude": "41.8801", "longitude": "-87.6301", "injuries_fatal": "0", "injuries_incapacitating": "0"},
                    {"crash_date": "2025-01-05T10:00:00.000", "latitude": "0", "longitude": "0"},
                    {"crash_date": "2024-01-05T10:00:00.000", "latitude": "41.9", "longitude": "-87.7"}],
            "la": [{"date_occ": "2025-03-01T00:00:00.000", "location_1": {"type": "Point", "coordinates": [-118.25, 34.05]}}, {"date_occ": "2025-03-01T00:00:00.000"}]}
    def in_window(c, d, p):   # a portal that applies the query's date range
        a, b = re.findall(r"'(\d{4}-\d{2})-01T", p["$where"])
        return [r for r in rows[c] if "date_occ" in r or a <= r["crash_date"][:7] < b]
    ctx = FakeCtx(in_window)
    t, meta = maplayers.crash_points(ctx, "chi")
    assert t.num_rows == 2 and meta["dropped"] == 1 and meta["month0"] == "2024-12"   # the (0, 0) row; 2024-01 is outside every window
    # one query per month, oldest first, each with the coordinate filter; one receipt over all 24 responses
    assert len(ctx.calls) == 24 and "crash_date >= '2024-12-01T00:00:00' AND crash_date < '2025-01-01T00:00:00'" in ctx.calls[0][2]["$where"]
    assert all("latitude IS NOT NULL AND longitude IS NOT NULL" in q[2]["$where"] for q in ctx.calls)
    assert "(and 23 more windows of 1 month; sha256 over all responses)" in meta["receipt"]["query"]
    assert meta["receipt"]["sha256"] == hashlib.sha256(("b" * 64 * 24).encode()).hexdigest()
    assert t.column("month").to_pylist() == [1, 23] and t.column("serious").to_pylist() == [1, 0]
    hx = maplayers.hex_counts(t, (8,))["8"]
    assert len(hx["cells"]) == 1 and sorted(r[1:] for r in hx["rows"]) == [[1, 1, 1], [23, 1, 0]]
    t2, m2 = maplayers.crash_points(FakeCtx(lambda c, d, p: rows[c] if "'2025-03-01T" in p["$where"].split(" AND ")[0] else []), "la")
    assert t2.num_rows == 1 and t2.column("serious").to_pylist() == [-1] and abs(t2.column("lon")[0].as_py() + 118.25) < 1e-4


def test_area_normalization():
    codes = {"MANHATTAN": 1, "STATEN ISLAND": 5}
    assert maplayers.normalize_area("nyc", "community_district", "01 MANHATTAN", codes) == "101"
    assert maplayers.normalize_area("nyc", "community_district", "03 STATEN ISLAND", codes) == "503"
    assert maplayers.normalize_area("nyc", "community_district", "Unspecified MANHATTAN", codes) is None
    assert maplayers.normalize_area("nyc", "community_district", "101", codes) == "101"
    assert maplayers.normalize_area("chi", "ward", "27.0") == "27" and maplayers.normalize_area("chi", "ward", "") is None


def test_boundaries_simplified_and_pinned():
    fc = {"type": "FeatureCollection", "features": [{"properties": {"ward": "3"}, "geometry": {"type": "Polygon", "coordinates": [[[-87.6, 41.8], [-87.5, 41.8], [-87.5, 41.9], [-87.55, 41.900001], [-87.6, 41.9], [-87.6, 41.8]]]}}]}
    body = json.dumps(fc).encode()
    g = geo.build_layer("chi", "ward", "abc", request=lambda u: body, pins={})
    assert g["badge"] == "Measured" and g["features"] == 1 and g["geojson"]["features"][0]["properties"]["id"] == "3" and g["receipt"]["pinned"] is False
    import hashlib
    h = hashlib.sha256(body).hexdigest()
    assert geo.build_layer("chi", "ward", "abc", request=lambda u: body, pins={"chi/ward": h})["receipt"]["pinned"] is True
    refused = geo.build_layer("chi", "ward", "abc", request=lambda u: body, pins={"chi/ward": "0" * 64})
    assert refused["badge"] == "Insufficient data" and "differs from the pinned" in refused["reason"]


# ---------------------------------------------------------------- offline build and feed
def test_offline_build_publishes_only_receipted_items(tmp_path):
    idx = TB.build(tmp_path, offline=True, today=TODAY)
    assert idx["problems"] == []
    for city in ("chi", "nyc", "la"):
        for board in B.BOARDS:
            for p in json.loads((tmp_path / city / f"{board}.json").read_text())["panels"]:
                assert R.problems(p) == [] and p["badge"] in R.PUBLIC_BADGES
    cards = json.loads((tmp_path / "feed.json").read_text())["cards"]
    assert cards and all(R.problems(c) == [] for c in cards)
    assert {c["badge"] for c in cards} <= set(R.PUBLIC_BADGES)
    json.loads((tmp_path / "index.json").read_text())


def test_feed_rejects_causal_wording_without_a_causal_test():
    board = {"board": "streets", "panels": [{"id": "chi.streets.x", "city": "chi", "badge": "Measured", "title": "Speeding kills 40 people",
                                             "kpi": {"value": 40, "label": "x"}, "receipt": _rec(), "note": ""}]}
    cards = feed.from_boards([board], "2026-W50")
    assert any("causal" in p for p in R.problems(cards[0]))


def test_points_binary_and_area_json(tmp_path):
    import numpy as np
    import pyarrow as pa
    from simchi.terminal import maplayers
    t = pa.table({"lat": pa.array([41.5, 41.75], pa.float32()), "lon": pa.array([-87.5, -87.25], pa.float32()),
                  "month": pa.array([0, 3], pa.int16()), "serious": pa.array([1, -1], pa.int8())})
    p = tmp_path / "p.f32"
    h = maplayers.write_points_bin(t, p)
    a = np.frombuffer(p.read_bytes(), dtype="<f4").reshape(-1, 4)
    assert a.tolist() == [[-87.5, 41.5, 0, 1], [-87.25, 41.75, 3, -1]]
    import hashlib
    assert h == hashlib.sha256(p.read_bytes()).hexdigest()
    at = pa.table({"type": ["b", "a", "b"], "area": ["2", "1", "2"], "month": ["2025-01", "2025-01", "2025-02"], "n": pa.array([5, 7, 9], pa.int32())})
    j = maplayers.area_json(at)
    assert j["types"] == ["a", "b"] and j["areas"] == ["1", "2"] and j["months"] == ["2025-01", "2025-02"]
    assert sorted(j["rows"]) == [[0, 0, 0, 7], [1, 1, 0, 5], [1, 1, 1, 9]]


def test_area_table_queries_in_windows_and_combines_receipts():
    seen = []

    def h(c, d, p):
        seen.append(p["$where"])
        lo = p["$where"].split("'")[1][:7]
        return [{"t": "Rodent", "a": "27", "m": f"{lo}-01T00:00:00.000", "n": "2"}, {"t": "Rodent", "a": None, "m": f"{lo}-01T00:00:00.000", "n": "5"}]
    t, meta = maplayers.area_table(FakeCtx(h), "chi", "311", months=24, window=3)
    assert len(seen) == 8                                    # 24 months in windows of 3
    # TODAY 2026-12-08: last complete month 2026-11, 24 months from 2024-12; first window 2024-12..2025-02
    assert seen[0].startswith("created_date >= '2024-12-01T00:00:00'") and "< '2025-03-01T00:00:00'" in seen[0]
    assert "< '2026-12-01T00:00:00'" in seen[-1]
    assert t.num_rows == 8 and sum(t.column("n").to_pylist()) == 16 and meta["unmatched"] == 40
    assert "7 more windows" in meta["receipt"]["query"]


def test_boundary_fetch_retries_on_503(monkeypatch):
    import urllib.error
    monkeypatch.setattr(soda.time, "sleep", lambda s: None)
    body = json.dumps({"type": "FeatureCollection", "features": [{"type": "Feature", "properties": {"ward": "1"},
                       "geometry": {"type": "Polygon", "coordinates": [[[0, 0], [1, 0], [1, 1], [0, 0]]]}}]}).encode()
    calls = []

    def req(u):
        calls.append(u)
        if len(calls) < 3:
            raise urllib.error.HTTPError(u, 503, "Service Unavailable", {}, None)
        return body
    g = geo.build_layer("chi", "ward", "abc", request=req, pins={})
    assert len(calls) == 3 and g["features"] == 1


def test_tests_of_the_simulation_stay_out_of_public_views(tmp_path):
    from simchi.terminal import feed as F
    cards = F.from_tests("2026-W50", "abc")
    sim = {t["id"] for t in json.loads((R.REPORTS if hasattr(R, "REPORTS") else __import__("simchi.paths", fromlist=["REPORTS"]).REPORTS).joinpath("findings.json").read_text())["tested"]
           if t.get("domain") == R.SIM_DOMAIN}
    assert sim                                              # the board has such tests today
    assert not [c for c in cards if c["id"].split("@")[0].removeprefix("test.") in sim]
    idx = TB.build(tmp_path, offline=True, today=TODAY)
    rows = json.loads((tmp_path / "chi" / "transit.json").read_text())
    tests = next(p for p in rows["panels"] if p["id"] == "chi.transit.tests")
    assert not [r for r in tests["data"]["rows"] if r["id"] in sim]


# ---------------------------------------------------------------- sources and terms page
def _sources():
    from simchi.terminal import sources
    ctx = B.Ctx(today=date(2026, 12, 8), sha="t", request=None, offline=True)
    return sources, sources.build(ctx)


def test_sources_list_every_dataset_the_terminal_queries():
    sources, s = _sources()
    by_city = {c["city"]: {d["id"]: d for d in c["datasets"]} for c in s["cities"]}
    for city in ("chi", "nyc", "la"):
        for table in (B.STREETS, B.SERVICES, B.PERMITS):
            ds = (table.get(city) or {}).get("ds")
            if ds:
                assert ds in by_city[city], (city, ds)
        for (c, _), spec in maplayers.AREAS.items():
            if c == city:
                assert spec[0] in by_city[city]
        for (c, _), (ds, *_r) in geo.LAYERS.items():
            if c == city:
                assert ds in by_city[city]
        for d in by_city[city].values():
            assert d["in_catalog"] and d["name"], (city, d["id"])   # name and agency come from the pinned catalog
            assert d["link"].startswith("https://")
    assert {"jyb9-n7fm", "5neh-572f"} <= set(by_city["chi"])


def test_terms_are_only_stated_where_read():
    sources, s = _sources()
    terms = {c["city"]: c["terms"] for c in s["cities"]}
    # the Chicago disclaimer is the verbatim quote in docs/DATASETS.md, copied by code, not retyped
    doc = (sources.ROOT / "docs" / "DATASETS.md").read_text()
    assert terms["chi"]["status"] == "read"
    assert terms["chi"]["disclaimer"].startswith("This site provides applications using data that has been modified")
    assert terms["chi"]["disclaimer"].endswith("being used at one's own risk.")
    assert " ".join(terms["chi"]["disclaimer"].split()[:12]) in " ".join(doc.split())
    for city in ("nyc", "la"):
        # read by the owner (2026-12-08); the build environment could not fetch them, so nothing is summarised or quoted
        assert terms[city]["status"] == "owner_read" and terms[city]["read"] == "2026-12-08"
        assert "summary" not in terms[city] and "disclaimer" not in terms[city] and "doc" not in terms[city]
    for o in s["others"]:
        assert o["status"] == "read" and (sources.ROOT / o["doc"]).exists()
    cta = (sources.ROOT / "docs" / "CTA_TERMS.md").read_text()
    assert "must not express or imply any affiliation" in cta
    assert "must visibly attribute © OpenStreetMap" in (sources.ROOT / "docs" / "TERMINAL_DESIGN.md").read_text()


def test_build_writes_sources_json(tmp_path, monkeypatch):
    from simchi.terminal import sources
    monkeypatch.setattr(TB.B, "build_board", lambda ctx, city, board: {"city": city, "board": board, "title": board, "panels": []})
    monkeypatch.setattr(TB.maplayers, "cta_routes", lambda ctx: (_ for _ in ()).throw(RuntimeError("offline")))
    TB.build(tmp_path, offline=True, today=date(2026, 12, 8))
    s = json.loads((tmp_path / "sources.json").read_text())
    assert [c["city"] for c in s["cities"]] == ["chi", "nyc", "la"]
    assert sources.TERMS.exists()


def test_get_backs_off_2_4_8_16_32_then_raises():
    import urllib.error
    waits = []

    def req(u):
        raise urllib.error.HTTPError(u, 503, "Service Unavailable", {}, None)
    with pytest.raises(urllib.error.HTTPError):
        soda.get("https://x/y", request=req, sleep=waits.append)
    assert waits == [2, 4, 8, 16, 32]
    waits.clear()
    with pytest.raises(urllib.error.HTTPError):   # a 4xx other than 429 is not retried
        soda.get("https://x/y", request=lambda u: (_ for _ in ()).throw(urllib.error.HTTPError(u, 400, "Bad", {}, None)), sleep=waits.append)
    assert waits == []


def test_area_table_default_window_is_one_month():
    import inspect
    assert inspect.signature(maplayers.area_table).parameters["window"].default == 1


def test_get_logs_each_failed_attempt(capsys):
    calls = []

    def req(url):
        calls.append(url)
        if len(calls) < 3:
            raise TimeoutError("The read operation timed out")
        return b"[]"
    assert soda.get("https://data.example.org/resource/abcd-1234.json", request=req, sleep=lambda s: None) == b"[]"
    err = capsys.readouterr().err.splitlines()
    assert len(err) == 2 and err[0].startswith("soda attempt 1/6 failed after 0s: TimeoutError")
    assert err[1].startswith("soda attempt 2/6 failed") and err[1].endswith("abcd-1234.json")
