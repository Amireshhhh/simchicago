"""Board panels for Chicago, New York City and Los Angeles, computed from the portals and pinned files.

Every panel is a dict: id, board, city, kind (kpi, line, columns, hbar, heat, table), title (states the finding,
built from the computed numbers), units, source, badge, receipt, data, note. A panel that cannot be computed is
badged "Insufficient data" with its reason; a board the city does not publish says "not published by this city".
Datasets and fields were read from the committed catalogs (data/portal/catalog*.json.gz); the meaning of each
field used is taken from the portal's column description at build time and stored in the receipt.
"""
from __future__ import annotations

import csv
import gzip
import hashlib
import json
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, timedelta

from simchi.paths import DATA, REPORTS, ROOT

from . import receipts as R
from . import soda
from .stats import (days_between_pairs, day, fmt_int, fmt_pct, hour_of, last_complete_month, month_add, month_range,
                    pct_change, since, trailing, weighted_median)

CITY_NAME = {"chi": "Chicago", "nyc": "New York City", "la": "Los Angeles"}
CATALOG = {"chi": "catalog.json.gz", "nyc": "catalog_nyc.json.gz", "la": "catalog_la.json.gz"}
RAIL = "'L'"
WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
MODULE = "simchi.terminal.boards"

# ---------------------------------------------------------------- per-city definitions (ids and fields from the catalogs)
STREETS = {
    "chi": {"ds": "85ca-t3if", "date": "crash_date", "time": None, "hour_expr": "date_extract_hh(crash_date)",
            "serious": "injuries_fatal > 0 OR injuries_incapacitating > 0", "serious_fields": ["injuries_fatal", "injuries_incapacitating"],
            "serious_label": "crashes with a fatal or incapacitating injury", "street": "street_name",
            "harm_expr": "sum(injuries_fatal) + sum(injuries_incapacitating)", "harm_label": "people who died or were incapacitated"},
    "nyc": {"ds": "h9gi-nx95", "date": "crash_date", "time": "crash_time", "hour_expr": None,
            "serious": "number_of_persons_killed > 0", "serious_fields": ["number_of_persons_killed"],
            "serious_label": "crashes in which someone died", "street": "on_street_name",
            "harm_expr": "sum(number_of_persons_killed) + sum(number_of_persons_injured)", "harm_label": "people who died or were injured"},
    "la": {"ds": "d5tf-ez2w", "date": "date_occ", "time": "time_occ", "hour_expr": None,
           "serious": None, "serious_fields": [], "serious_label": None, "street": None, "harm_expr": None, "harm_label": None},
}
SERVICES = {
    "chi": {"ds": "v6vf-nfxy", "created": "created_date", "closed": "closed_date", "type": "sr_type", "area": "ward", "area_label": "ward"},
    "nyc": {"ds": "erm2-nwe9", "created": "created_date", "closed": "closed_date", "type": "complaint_type", "area": "borough", "area_label": "borough"},
    "la": None,
}
PERMITS = {
    "chi": {"ds": "ydr8-5enu", "issued": "issue_date", "type": "permit_type", "proc": "processing_time", "start": None, "units": "residential_unit_change"},
    "nyc": {"ds": "rbx6-tga4", "issued": "issued_date", "type": "work_type", "proc": None, "start": "approved_date", "units": None},
    "la": {"ds": "pi9x-tg5x", "issued": "issue_date", "type": "permit_type", "proc": None, "start": "submitted_date", "units": None},
}
BOARDS = ["streets", "services", "permits", "transit", "supply"]
BOARD_TITLE = {"streets": "Streets & safety", "services": "311 & services", "permits": "Housing & permits", "transit": "Transit", "supply": "Data supply"}


# ---------------------------------------------------------------- context
@dataclass
class Ctx:
    today: date
    sha: str
    request: object = None              # injected HTTP for tests; None = network through soda._request
    offline: bool = False
    _meta: dict = field(default_factory=dict)
    _catalog: dict = field(default_factory=dict)

    def catalog(self, city: str) -> dict:
        if city not in self._catalog:
            with gzip.open(DATA / "portal" / CATALOG[city], "rt") as fh:
                self._catalog[city] = json.load(fh)
        return self._catalog[city]

    def dataset(self, city: str, ds: str) -> dict | None:
        return next((d for d in self.catalog(city)["datasets"] if d["id"] == ds), None)

    def meta(self, city: str, ds: str) -> dict:
        k = (city, ds)
        if k not in self._meta:
            self._meta[k] = soda.metadata(soda.DOMAINS[city], ds, request=self.request)
        return self._meta[k]

    def query(self, city: str, ds: str, params: dict, fields: list[str], paged: bool = False) -> tuple[list, dict]:
        if self.offline:
            raise RuntimeError("offline build: portal queries are not run")
        dom = soda.DOMAINS[city]
        res = soda.fetch_all(dom, ds, params, request=self.request) if paged else soda.fetch(dom, ds, params, request=self.request)
        m = self.meta(city, ds)
        cols = m["columns"]
        rec = R.portal(dom, ds, m.get("name") or self.dataset(city, ds)["name"], res["url"], res["fetched_utc"], res["sha256"],
                       m.get("rows_updated"), {f: cols.get(f, "") for f in fields}, MODULE, self.sha)
        return res["rows"], rec


def panel(city, board, pid, kind, title, units, source, badge, receipt, data, note="", **kw) -> dict:
    return {"id": f"{city}.{board}.{pid}", "board": board, "city": city, "kind": kind, "title": title, "units": units,
            "source": source, "badge": badge, "receipt": receipt, "data": data, "note": note, **kw}


def insufficient(city, board, pid, title, reason) -> dict:
    return {"id": f"{city}.{board}.{pid}", "board": board, "city": city, "kind": "empty", "title": title, "units": "",
            "source": "", "badge": "Insufficient data", "reason": reason, "receipt": None, "data": None, "note": ""}


def not_published(ctx, city, board, pid, title, what) -> dict:
    c = ctx.catalog(city)
    return insufficient(city, board, pid, title, f"not published by this city: {what} (catalog of {c['domain']} read {str(c.get('fetched_utc'))[:10]})")


def guarded(fn, city, board, pid, title):
    try:
        return fn()
    except Exception as e:
        return insufficient(city, board, pid, title, f"could not be computed in this build: {type(e).__name__}: {str(e)[:160]}")


def src(ctx, city, ds) -> str:
    d = ctx.dataset(city, ds)
    return f"{d['name'] if d else ds} ({soda.DOMAINS[city]}, {ds})"


def combine(recs: list, what: str) -> dict:
    """One receipt for several queries of one dataset: the first query, how many more, and a sha256 over every
    response's sha256 in order."""
    rec = dict(recs[0])
    if len(recs) > 1:
        rec["query"] = f"{recs[0]['query']} (and {len(recs) - 1} more {what}; sha256 over all responses)"
        rec["sha256"] = hashlib.sha256("".join(x["sha256"] for x in recs).encode()).hexdigest()
    return rec


def windowed(ctx, city: str, ds: str, mlist: list, window: int, params, fields: list, dt: str):
    """Runs params(where) once per `window` months of mlist (where = the date range on field dt); all rows, one
    receipt. Used where one query over the whole range failed on the portal (HTTP 500/503, read timeouts)."""
    rows, recs = [], []
    for i in range(0, len(mlist), window):
        a, b = mlist[i], month_add(mlist[min(i + window, len(mlist)) - 1], 1)
        r, rec = ctx.query(city, ds, params(f"{dt} >= '{a}-01T00:00:00' AND {dt} < '{b}-01T00:00:00'"), fields, paged=True)
        rows += r
        recs.append(rec)
    return rows, combine(recs, f"windows of {window} month{'s' if window > 1 else ''}")


def monthly(ctx, city, ds, date_field, n, extra_where=None, fields=(), window=None):
    """Counts per month for the n complete months to the last one; window=k runs one query per k months."""
    end = last_complete_month(ctx.today)
    mlist = month_range(end, n)
    extra = f" AND ({extra_where})" if extra_where else ""
    rows, rec = windowed(ctx, city, ds, mlist, window or n,
                         lambda w: {"$select": f"date_trunc_ym({date_field}) AS m, count(*) AS n", "$where": w + extra,
                                    "$group": "m", "$order": "m", "$limit": 5000}, [date_field, *fields], date_field)
    s = {r["m"][:7]: int(float(r["n"])) for r in rows if r.get("m")}
    return {m: s.get(m, 0) for m in mlist}, rec, end


def yoy(series: dict, end: str):
    a, b = sum(trailing(series, end, 12)), sum(trailing(series, month_add(end, -12), 12))
    return a, b, pct_change(a, b)


def line_data(series: dict, name: str) -> dict:
    return {"x": list(series), "series": [{"name": name, "values": list(series.values())}]}


# ---------------------------------------------------------------- Streets & safety
def streets(ctx: Ctx, city: str) -> list:
    c, b = STREETS[city], "streets"
    if not ctx.dataset(city, c["ds"]):
        return [not_published(ctx, city, b, "all", "Traffic crashes", "no crash dataset in the catalog")]
    out = []

    def crashes_month():
        s, rec, end = monthly(ctx, city, c["ds"], c["date"], 36)
        a, p, ch = yoy(s, end)
        return panel(city, b, "monthly", "line", f"{fmt_int(a)} crashes recorded in the 12 months to {end}, {fmt_pct(ch)} on the 12 months before",
                     "crashes per month", src(ctx, city, c["ds"]), "Measured", rec, line_data(s, "crashes"),
                     note="reported crashes; recent months can still be revised by the publisher",
                     kpi={"value": a, "label": f"crashes, 12 months to {end}", "change": ch})
    out.append(guarded(crashes_month, city, b, "monthly", "Crashes per month"))

    if c["serious"]:
        def serious_month():
            s, rec, end = monthly(ctx, city, c["ds"], c["date"], 36, c["serious"], c["serious_fields"])
            a, p, ch = yoy(s, end)
            return panel(city, b, "serious", "line", f"{fmt_int(a)} {c['serious_label']} in the 12 months to {end}, {fmt_pct(ch)} on the 12 months before",
                         "crashes per month", src(ctx, city, c["ds"]), "Measured", rec, line_data(s, c["serious_label"]),
                         kpi={"value": a, "label": f"{c['serious_label']}, 12 months to {end}", "change": ch})
        out.append(guarded(serious_month, city, b, "serious", "Serious crashes per month"))

        def corridors():
            y1 = ctx.today.year - 1
            y0 = y1 - 2
            w = f"{c['date']} >= '{y0}-01-01T00:00:00' AND {c['date']} < '{y1 + 1}-01-01T00:00:00' AND ({c['serious']})"
            rows, rec = ctx.query(city, c["ds"], {"$select": f"{c['street']} AS street, count(*) AS n", "$where": w, "$group": "street",
                                                  "$order": "n DESC", "$limit": 15}, [c["street"], c["date"], *c["serious_fields"]])
            rows = [r for r in rows if r.get("street")][:10]
            years = y1 - y0 + 1
            data = {"rows": [{"label": r["street"], "value": round(int(float(r["n"])) / years, 1)} for r in rows]}
            top = data["rows"][0] if data["rows"] else None
            title = (f"{top['label']} has the most {c['serious_label']}: {top['value']} a year, {y0}-{y1}" if top else "No serious crashes found")
            return panel(city, b, "corridors", "hbar", title, f"{c['serious_label']} per year", src(ctx, city, c["ds"]), "Measured", rec, data,
                         note="whole streets, all segments together; long streets collect more crashes, and no traffic counts are used (no exposure adjustment)")
        out.append(guarded(corridors, city, b, "corridors", "Streets with the most serious crashes"))
    else:
        out.append(not_published(ctx, city, b, "serious", "Serious crashes", f"injury severity is not a field of {c['ds']}"))

    def heat():
        start = since(ctx.today, 365)
        if c["hour_expr"]:
            sel, grp, fields = f"date_trunc_ymd({c['date']}) AS d, {c['hour_expr']} AS h, count(*) AS n", "d, h", [c["date"]]
        else:
            sel, grp, fields = f"date_trunc_ymd({c['date']}) AS d, {c['time']} AS t, count(*) AS n", "d, t", [c["date"], c["time"]]
        rows, rec = ctx.query(city, c["ds"], {"$select": sel, "$where": f"{c['date']} >= '{start}T00:00:00'", "$group": grp, "$order": grp},
                              fields, paged=True)
        grid = [[0] * 24 for _ in range(7)]
        bad = 0
        for r in rows:
            h = int(float(r["h"])) if "h" in r and r.get("h") is not None else hour_of(r.get("t"))
            if h is None or not r.get("d"):
                bad += int(float(r["n"]))
                continue
            grid[day(r["d"]).weekday()][h] += int(float(r["n"]))
        tot = sum(map(sum, grid))
        wd, hh = max(((w, h) for w in range(7) for h in range(24)), key=lambda k: grid[k[0]][k[1]])
        return panel(city, b, "heat", "heat", f"Crashes peak on {WEEKDAYS[wd]} at {hh:02d}:00 ({fmt_int(grid[wd][hh])} in the last 365 days)",
                     "crashes per hour of the week, last 365 days", src(ctx, city, c["ds"]), "Measured", rec,
                     {"rows": WEEKDAYS, "cols": list(range(24)), "values": grid, "total": tot, "unparsed_time": bad},
                     note=(f"{fmt_int(bad)} crashes without a usable time are left out" if bad else ""))
    out.append(guarded(heat, city, b, "heat", "Crashes by hour and weekday"))
    return out


# ---------------------------------------------------------------- 311 & services
def services(ctx: Ctx, city: str) -> list:
    c, b = SERVICES[city], "services"
    if not c or not ctx.dataset(city, c["ds"]):
        return [not_published(ctx, city, b, "all", "311 service requests", "no current 311 service-request dataset in the catalog")]
    out = []

    def volume():
        s, rec, end = monthly(ctx, city, c["ds"], c["created"], 36, window=1)   # 311 sets are the largest on both portals
        a, p, ch = yoy(s, end)
        by_m = defaultdict(list)
        for m, v in s.items():
            by_m[m[5:7]].append(v)
        peak = max(by_m, key=lambda k: sum(by_m[k]) / len(by_m[k]))
        return panel(city, b, "volume", "line", f"{fmt_int(a)} requests in the 12 months to {end}, {fmt_pct(ch)}; the busiest calendar month is {date(2000, int(peak), 1):%B}",
                     "requests per month", src(ctx, city, c["ds"]), "Measured", rec, line_data(s, "requests"),
                     kpi={"value": a, "label": f"311 requests, 12 months to {end}", "change": ch})
    out.append(guarded(volume, city, b, "volume", "311 requests per month"))

    def close_times():
        start = since(ctx.today, 90)
        w = f"{c['created']} >= '{start}T00:00:00'"
        top, rec = ctx.query(city, c["ds"], {"$select": f"{c['type']} AS k, count(*) AS n", "$where": w, "$group": "k", "$order": "n DESC", "$limit": 10},
                             [c["type"], c["created"]])
        types = [r["k"] for r in top if r.get("k")]
        if not types:
            raise RuntimeError("no requests in the last 90 days")
        tw = " OR ".join(f"{c['type']} = {soda.quote(t)}" for t in types)
        # the 90 days in windows of 15 days created (one 90-day query timed out on both 311 sets on 2026-12-08)
        pairs, recs = [], []
        d0 = date.fromisoformat(start)
        for k in range(0, 90, 15):
            a, z = d0 + timedelta(days=k), d0 + timedelta(days=min(k + 15, 90))
            wk = f"{c['created']} >= '{a}T00:00:00' AND {c['created']} < '{z}T00:00:00'"
            r, rc = ctx.query(city, c["ds"], {"$select": f"{c['type']} AS k, date_trunc_ymd({c['created']}) AS a, date_trunc_ymd({c['closed']}) AS z, count(*) AS n",
                                              "$where": f"{wk} AND ({tw})", "$group": "k, a, z", "$order": "k, a, z"},
                              [c["type"], c["created"], c["closed"]], paged=True)
            pairs += r
            recs.append(rc)
        rec2 = combine(recs, "windows of 15 days created")
        rows = []
        for t in types:
            pr = [p for p in pairs if p.get("k") == t]
            closed = days_between_pairs(pr, "a", "z")
            n_all = sum(int(float(p["n"])) for p in pr)
            n_open = sum(int(float(p["n"])) for p in pr if not p.get("z"))
            med = weighted_median(closed)
            rows.append({"label": t, "value": med, "requests": n_all, "open_share": round(n_open / n_all, 3) if n_all else None})
        rows.sort(key=lambda r: (r["value"] is None, -(r["value"] or 0)))
        slow = next((r for r in rows if r["value"] is not None), None)
        title = f"Of the 10 most requested types, {slow['label']} takes longest to close: median {slow['value']:g} days" if slow else "No closed requests"
        return panel(city, b, "close", "hbar", title, "median days from created to closed (whole days)", src(ctx, city, c["ds"]), "Measured", rec2,
                     {"rows": rows}, note="requests created in the last 90 days; still-open requests are not in the median (their share is listed)")
    out.append(guarded(close_times, city, b, "close", "Time to close by request type"))

    def backlog():
        s, rec, end = monthly(ctx, city, c["ds"], c["created"], 12, f"{c['closed']} IS NULL", [c["closed"]], window=1)
        tot = sum(s.values())
        return panel(city, b, "backlog", "columns", f"{fmt_int(tot)} requests from the last 12 months are still open",
                     "open requests by month created", src(ctx, city, c["ds"]), "Measured", rec, line_data(s, "still open"),
                     note="open = no closed date at fetch time")
    out.append(guarded(backlog, city, b, "backlog", "Open requests"))

    def by_area():
        start = since(ctx.today, 365)
        rows, rec = ctx.query(city, c["ds"], {"$select": f"{c['area']} AS k, count(*) AS n", "$where": f"{c['created']} >= '{start}T00:00:00'",
                                              "$group": "k", "$order": "n DESC", "$limit": 60}, [c["area"], c["created"]])
        rows = [{"label": str(r["k"]), "value": int(float(r["n"]))} for r in rows if r.get("k") not in (None, "")]
        return panel(city, b, "area", "hbar", f"{c['area_label'].capitalize()} {rows[0]['label']} filed the most requests in the last 365 days ({fmt_int(rows[0]['value'])})",
                     "requests, last 365 days", src(ctx, city, c["ds"]), "Measured", rec, {"rows": rows[:15]},
                     note="raw counts; areas differ in population")
    out.append(guarded(by_area, city, b, "area", "Requests by area"))
    return out


# ---------------------------------------------------------------- Housing & permits
def permits(ctx: Ctx, city: str) -> list:
    c, b = PERMITS[city], "permits"
    if not ctx.dataset(city, c["ds"]):
        return [not_published(ctx, city, b, "all", "Building permits", "no building-permit dataset in the catalog")]
    out = []

    def issued():
        s, rec, end = monthly(ctx, city, c["ds"], c["issued"], 36)
        a, p, ch = yoy(s, end)
        return panel(city, b, "issued", "line", f"{fmt_int(a)} permits issued in the 12 months to {end}, {fmt_pct(ch)} on the 12 months before",
                     "permits per month", src(ctx, city, c["ds"]), "Measured", rec, line_data(s, "permits"),
                     kpi={"value": a, "label": f"permits issued, 12 months to {end}", "change": ch})
    out.append(guarded(issued, city, b, "issued", "Permits issued per month"))

    def processing():
        start = since(ctx.today, 365)
        w = f"{c['issued']} >= '{start}T00:00:00'"
        if c["proc"]:
            rows, rec = ctx.query(city, c["ds"], {"$select": f"{c['type']} AS k, {c['proc']} AS v, count(*) AS n", "$where": f"{w} AND {c['proc']} IS NOT NULL",
                                                  "$group": "k, v", "$order": "k, v"}, [c["type"], c["proc"], c["issued"]], paged=True)
            desc = rec["fields"][c["proc"]]
            groups = defaultdict(list)
            for r in rows:
                groups[r.get("k") or "(none)"].append((float(r["v"]), int(float(r["n"]))))
            unit = f"median {c['proc']} (portal: {desc})"
        else:
            rows, rec = ctx.query(city, c["ds"], {"$select": f"{c['type']} AS k, date_trunc_ymd({c['start']}) AS a, date_trunc_ymd({c['issued']}) AS z, count(*) AS n",
                                                  "$where": f"{w} AND {c['start']} IS NOT NULL", "$group": "k, a, z", "$order": "k, a, z"},
                                  [c["type"], c["start"], c["issued"]], paged=True)
            groups = defaultdict(list)
            for r in rows:
                for d, n in days_between_pairs([r], "a", "z"):
                    groups[r.get("k") or "(none)"].append((d, n))
            unit = f"median days from {c['start']} to {c['issued']}"
        data = [{"label": k, "value": weighted_median(v), "permits": sum(n for _, n in v)} for k, v in groups.items()]
        data = sorted([d for d in data if d["value"] is not None], key=lambda d: -d["permits"])[:10]
        allv = [p for v in groups.values() for p in v]
        med = weighted_median(allv)
        return panel(city, b, "processing", "hbar", f"Median {med:g} for permits issued in the last 365 days ({fmt_int(sum(n for _, n in allv))} permits)",
                     unit, src(ctx, city, c["ds"]), "Measured", rec, {"rows": data}, note="ten most common types shown")
    out.append(guarded(processing, city, b, "processing", "Permit processing time"))

    if c["units"]:
        def units():
            d = ctx.meta(city, c["ds"])["columns"].get(c["units"], "")
            if not d:
                return insufficient(city, b, "units", "Housing units", f"the portal gives no description of {c['units']}, so it is not interpreted")
            s, rec, end = None, None, None
            start = month_range(last_complete_month(ctx.today), 36)[0]
            rows, rec = ctx.query(city, c["ds"], {"$select": f"date_trunc_ym({c['issued']}) AS m, sum({c['units']}) AS u",
                                                  "$where": f"{c['issued']} >= '{start}-01T00:00:00'", "$group": "m", "$order": "m"}, [c["units"], c["issued"]])
            end = last_complete_month(ctx.today)
            s = {m: 0.0 for m in month_range(end, 36)}
            for r in rows:
                if r.get("m") and r["m"][:7] in s:
                    s[r["m"][:7]] = float(r.get("u") or 0)
            a = sum(trailing(s, end, 12))
            return panel(city, b, "units", "columns", f"Net {fmt_int(a)} units ({c['units']}) on permits issued in the 12 months to {end}",
                         f"sum of {c['units']} per month (portal: {d})", src(ctx, city, c["ds"]), "Measured", rec, line_data(s, c["units"]))
        out.append(guarded(units, city, b, "units", "Housing units"))
    else:
        out.append(not_published(ctx, city, b, "units", "Housing units", f"no unit-change field in {c['ds']}"))
    return out


# ---------------------------------------------------------------- Transit (Chicago): pinned ridership mirrors + findings board
def _sources() -> dict:
    import tomllib
    return tomllib.loads((DATA / "sources.toml").read_text())


def _sha(path) -> str:
    return hashlib.sha256((ROOT / path).read_bytes()).hexdigest()


def transit(ctx: Ctx, city: str) -> list:
    b = "transit"
    if city != "chi":
        return [insufficient(city, b, "all", "Transit", "transit boards are built for Chicago first; not built for this city yet")]
    out = []
    S = _sources()

    def ridership():
        series, recs = {}, []
        for key, label in (("cta_bus_route_daily", "bus"), ("cta_l_station_daily", RAIL)):
            s = S[key]
            if _sha(s["file"]) != s["sha256"]:
                raise RuntimeError(f"{s['file']} does not match its pinned sha256")
            tot = defaultdict(float)
            days = defaultdict(set)
            with gzip.open(ROOT / s["file"], "rt") as fh:
                for r in csv.DictReader(fh):
                    if r["daytype"] == "W":
                        m = r["date"][:7]
                        tot[m] += float(r["rides"])
                        days[m].add(r["date"][:10])
            series[label] = {m: round(tot[m] / len(days[m])) for m in sorted(tot)}
            recs.append({"file": s["file"], "sha256": s["sha256"], "title": s["title"], "query": s.get("query")})
        months = sorted(set(series["bus"]) & set(series["'L'"]))
        end = months[-1]
        same = month_add(end, -12)
        ch = {k: pct_change(series[k][end], series[k].get(same, 0)) for k in series}
        rec = R.pinned(recs[0]["file"], recs[0]["sha256"], recs[0]["title"], MODULE, ctx.sha,
                       dataset={"id": "jyb9-n7fm", "domain": soda.DOMAINS["chi"], "url": f"https://{soda.DOMAINS['chi']}/d/jyb9-n7fm"},
                       query=recs[0]["query"], data_as_of=end)
        rec["also"] = recs[1:]
        return panel(city, b, "ridership", "line",
                     f"In {end} an average weekday had {fmt_int(series['bus'][end])} bus and {fmt_int(series[RAIL][end])} 'L' rides ({fmt_pct(ch['bus'])} and {fmt_pct(ch[RAIL])} on a year earlier)",
                     "average weekday rides per month", "CTA ridership, City of Chicago data portal (jyb9-n7fm, 5neh-572f), pinned mirror", "Measured", rec,
                     {"x": months, "series": [{"name": k, "values": [series[k][m] for m in months]} for k in ("bus", RAIL)]},
                     note="bus boardings and 'L' station entries are counted differently and are not summed",
                     kpi={"value": series["bus"][end], "label": f"weekday bus rides, {end}", "change": ch["bus"]})
    out.append(guarded(ridership, city, b, "ridership", "CTA ridership"))

    def delivered():
        f = json.loads((REPORTS / "findings.json").read_text())
        w2 = next((p for p in f.get("pending", []) if p["id"] == "W2"), None)
        if w2:
            return insufficient(city, b, "delivered", "Delivered vs scheduled service",
                                f"pre-registered test W2 has not run: earliest {w2['earliest']} ({w2['rule']})")
        return insufficient(city, b, "delivered", "Delivered vs scheduled service", "W2 result not yet exported to the terminal")
    out.append(delivered())

    def tests():
        p = REPORTS / "findings.json"
        f = json.loads(p.read_text())
        rec = R.pinned("reports/findings.json", hashlib.sha256(p.read_bytes()).hexdigest(), "Findings board (python -m simchi.findings)", "simchi.findings", ctx.sha)
        rows = [{"id": t["id"], "label": t["title"], "status": t["status"], "number": t.get("number"), "interval": t.get("interval"),
                 "headline": t.get("headline"), "domain": t.get("domain"), "prereg": t.get("prereg"),
                 "badge": "Pre-registered pass" if t["status"] == "pass" else "Pre-registered fail"} for t in f["tested"]
                if t.get("domain") != R.SIM_DOMAIN]   # tests of the simulation are shown in the Lab only
        n_pass = sum(r["status"] == "pass" for r in rows)
        return panel(city, b, "tests", "table", f"{n_pass} of {len(rows)} pre-registered tests passed; the {len(rows) - n_pass} failures stay listed",
                     "pre-registered tests", "reports/findings.json", "Measured", rec, {"rows": rows})
    out.append(guarded(tests, city, b, "tests", "Pre-registered tests"))
    return out


# ---------------------------------------------------------------- Data supply (catalog freshness)
def supply(ctx: Ctx, city: str) -> list:
    b = "supply"
    c = ctx.catalog(city)
    p = DATA / "portal" / CATALOG[city]
    rec = R.pinned(str(p.relative_to(ROOT)), hashlib.sha256(p.read_bytes()).hexdigest(), f"{c['portal']} catalog ({c['domain']})",
                   "simchi.portal.catalog", ctx.sha, dataset={"id": "catalog", "domain": c["domain"], "url": f"https://{c['domain']}/browse"},
                   query="Socrata catalog API, all public datasets of the domain", data_as_of=c.get("fetched_utc"))
    from simchi.portal.catalog import FRESH_SLACK_DAYS, GRACE_DAYS
    ds = c["datasets"]
    declared = [d for d in ds if d.get("period_days")]
    st = defaultdict(int)
    for d in declared:
        st[d.get("status") or "unknown"] += 1
    undeclared = defaultdict(int)
    for d in ds:
        if not d.get("period_days"):
            undeclared[d.get("status") or "unknown"] += 1
    n = len(declared)
    rows = [{"label": f"{k} (declared schedule)", "value": st[k]} for k in ("fresh", "late", "overdue") if st.get(k)]
    rows += [{"label": "updated recently, no schedule" if k == "fresh" else f"{k}, no schedule", "value": v} for k, v in undeclared.items()]
    note = (f"each dataset against its own declared update period (simchi.portal.catalog): fresh = updated within the period + "
            f"{FRESH_SLACK_DAYS} days; late = within max(2 x period, {GRACE_DAYS} days); overdue = older. Without a declared period: "
            f"updated within {GRACE_DAYS} days, else static")
    out = [panel(city, b, "status", "hbar", f"{fmt_int(st['fresh'])} of {fmt_int(n)} datasets with a declared update schedule are on time; {fmt_int(st['overdue'])} are overdue",
                 "datasets", f"{c['portal']} catalog", "Measured", rec, {"rows": rows}, note=note,
                 kpi={"value": st["fresh"] / n if n else None, "label": "datasets with a schedule that are on time", "format": "pct"})]
    top = sorted(ds, key=lambda d: -(d.get("views_month") or 0))[:12]
    out.append(panel(city, b, "viewed", "table", f"Most viewed in the last 30 days: {top[0]['name']} ({fmt_int(top[0].get('views_month') or 0)} views)",
                     "views in 30 days", f"{c['portal']} catalog", "Measured", rec,
                     {"rows": [{"id": d["id"], "label": d["name"], "value": d.get("views_month") or 0, "status": d.get("status"), "updated": (d.get("updated") or "")[:10]} for d in top]}))
    od = sorted([d for d in ds if d.get("status") == "overdue"], key=lambda d: -(d.get("views_month") or 0))[:12]
    if od:
        out.append(panel(city, b, "overdue", "table", f"Most viewed overdue dataset: {od[0]['name']}, last updated {(od[0].get('updated') or '')[:10]}",
                         "views in 30 days", f"{c['portal']} catalog", "Measured", rec,
                         {"rows": [{"id": d["id"], "label": d["name"], "value": d.get("views_month") or 0, "declared": d.get("declared"), "updated": (d.get("updated") or "")[:10]} for d in od]}))
    return out


BUILDERS = {"streets": streets, "services": services, "permits": permits, "transit": transit, "supply": supply}


def build_board(ctx: Ctx, city: str, board: str) -> dict:
    panels = BUILDERS[board](ctx, city)
    return {"city": city, "board": board, "title": BOARD_TITLE[board], "generated_utc": soda.now_utc(), "commit": ctx.sha, "panels": panels}
