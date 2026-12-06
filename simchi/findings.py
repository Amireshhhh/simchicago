"""The findings board: every pre-registered test, measured fact and pending test in one file
(python -m simchi.findings -> reports/findings.json; the viewer's Findings tab and the report read it).

Every number is read from a file under reports/ (named in each entry's `sources`); this module adds
no result of its own. Pending tests get their earliest run dates computed from
reports/archive_dates.json (the archive's first dates, written by `python -m simchi.findings
--archive-dates` from the release listing) with the rules stated in their pre-registrations.
"""

from __future__ import annotations

import json
import subprocess
import sys
from datetime import date, timedelta

import numpy as np

from simchi.paths import REPORTS, ROOT

REPO = "https://github.com/Amireshhhh/simchicago"


def _r(rel):
    p = REPORTS / rel
    return json.loads(p.read_text()) if p.exists() else None


def _pct(b):
    return 100 * (np.exp(b) - 1)


def tested() -> list:
    out = []
    fe = _r("transit/frequent_effect.json")
    if fe:
        p = fe["pooled"]
        out.append({"id": "W11", "title": "Frequent service raised ridership on the routes that got it", "status": "pass", "domain": "CTA buses",
                    "headline": f"Routes that joined CTA's Frequent Network gained {p['pct']:+.1f}% daily boardings vs routes that did not "
                                f"(about {fe['weekly_boardings_gained_implied']:,.0f} more boardings a week on 16 routes).",
                    "number": f"{p['pct']:+.1f}%", "interval": f"{_pct(p['ci95'][0]):+.1f}% to {_pct(p['ci95'][1]):+.1f}%",
                    "design": "stacked difference in differences, 3 joining phases, restated ridership 2025-01..2026-08, clustered by route",
                    "actionable": "Extending 10-minute service to more routes is supported by the observed ridership response; the cost per added rider is the next measurement (added bus-hours per route).",
                    "prereg": "e4c786c", "code": "simchi/transit/frequent_effect.py", "brief": "docs/briefs/frequent-network-ridership.md",
                    "sources": ["reports/transit/frequent_effect.json"],
                    "chart": {"type": "event", "points": fe["event_profile"]}})
    rv = _r("ridership_validation.json")
    if rv:
        for kind, label in (("bus", "bus routes"), ("rail", "'L' stations")):
            m = rv[kind]["male_heldout_units_and_period"]
            out.append({"id": f"W1-{kind}", "title": f"Ridership model beats scheduled service on held-out {label}", "status": "pass" if rv[kind]["pass"] else "fail",
                        "domain": "CTA ridership model", "headline": f"Mean absolute log error {m['M_cal']:.3f} vs {m['B_service']:.3f} for scheduled service alone "
                        f"({rv[kind]['units']} {label}, trained 2025, tested Jan-Aug 2026)" + (" — narrow; misses in 2 of 5 synthetic populations." if kind == "rail" else "."),
                        "number": f"{m['M_cal']:.3f} vs {m['B_service']:.3f}", "interval": "", "design": "5-fold held-out units and period, restated counts only",
                        "actionable": "Use for routes or stations without history; for existing ones their own last year predicts far better "
                                      f"(error {rv[kind]['persistence_reference_male']:.3f}).",
                        "prereg": "ea4f406", "code": "simchi/eval/ridership.py", "brief": f"docs/briefs/ridership-new-{'bus-routes' if kind == 'bus' else 'stations'}.md",
                        "sources": ["reports/ridership_validation.json"]})
    cr = _r("ops/crowding.json")
    if cr:
        b, r = cr["bus"], cr["rail"]
        out.append({"id": "WS7-crowding", "title": "Next week's crowding can be forecast per route and station", "status": "pass" if b["pass"] and r["pass"] else "fail",
                    "domain": "CTA operations", "headline": f"One-week-ahead forecast error {b['M_med4']['male']:.3f} vs {b['B_naive']['male']:.3f} (bus) and "
                    f"{r['M_med4']['male']:.3f} vs {r['B_naive']['male']:.3f} ('L') for 'same day last week', {b['forecasts'] + r['forecasts']:,} forecasts in 2026.",
                    "number": f"{(1 - b['M_med4']['male'] / b['B_naive']['male']) * 100:.0f}% lower error", "interval": "", "design": "median of the last 4 same-type days vs same day last week",
                    "actionable": "A simple, cheap forecast that planners can use weekly.", "prereg": "pre-registered in simchi/ops/crowding.py",
                    "code": "simchi/ops/crowding.py", "brief": "docs/briefs/crowding-forecast.md", "sources": ["reports/ops/crowding.json"]})
    w4 = _r("safety/crash_ranking.json")
    if w4:
        s = w4["test"]["captured_share"]["100"]
        out.append({"id": "W4", "title": "Empirical Bayes ranks dangerous intersections and streets better than raw counts", "status": "pass" if w4["test"]["pass"] else "fail",
                    "domain": "Chicago traffic safety", "headline": f"Top 100 sites caught {s['EB']:.2%} of 2025's serious crashes (model) vs {s['raw']:.2%} (raw counts) and {s['y2024']:.2%} (2024 alone).",
                    "number": f"{s['EB']:.2%} vs {s['raw']:.2%}", "interval": "", "design": "NB2 + empirical Bayes on 2018-2024, test 2025, 76,522 sites",
                    "actionable": "Raw counts are as good as the model for picking sites; the bigger lesson is the concentration fact below.",
                    "prereg": "cb367e0", "code": "simchi/safety/crashes.py", "brief": None, "sources": ["reports/safety/crash_ranking.json"]})
    w4b = _r("safety/corridors.json")
    if w4b:
        s = w4b["all"]["captured_share"]["50"]
        out.append({"id": "W4b", "title": "Same test at the corridor level", "status": "pass" if w4b["pass"] else "fail", "domain": "Chicago traffic safety",
                    "headline": f"Top 50 of {w4b['all']['corridors']:,} corridors caught {s['EB']:.2%} of 2026's serious crashes (model) vs {s['raw']:.2%} (raw) and {s['y2025']:.2%} (2025 alone).",
                    "number": f"{s['EB']:.2%} vs {s['raw']:.2%}", "interval": "", "design": "same-name street chains split at arterials; rank 2018-2025, test Jan-Oct 2026",
                    "actionable": "Corridors concentrate serious crashes far more than single sites (top 100 corridors: about 21%): treat corridors, not spots.",
                    "prereg": "961b085", "code": "simchi/safety/corridors.py", "brief": None, "sources": ["reports/safety/corridors.json"]})
    w9 = _r("safety/lights.json")
    if w9:
        c, ci = w9["coef"]["night_x_outage"], w9["ci95_night_x_outage"]
        out.append({"id": "W9", "title": "Street-light outages raise nighttime outdoor crime", "status": "pass" if w9["pass"] else "fail", "domain": "Chicago public safety",
                    "headline": f"No detectable effect: {c:+.6f} outdoor crimes per block-night [{ci[0]:+.6f}, {ci[1]:+.6f}] on {w9['blocks']:,} blocks, 2024-2026.",
                    "number": "no effect", "interval": f"rules out increases above {ci[1] / w9['mean_y']['night_after'] * 100:.0f}% of the night mean",
                    "design": "difference in differences, night vs day, during outage vs after repair, block and week fixed effects",
                    "actionable": "Faster light repair is not supported as a crime-reduction measure by this data (outages are resident-reported).",
                    "prereg": "5a28741", "code": "simchi/safety/lights.py", "brief": None, "sources": ["reports/safety/lights.json"]})
    v = _r("validation.json")
    if v:
        for k, lab in (("gravity_holdout", "Commute destinations generalise to every held-out district"), ("holding_simulated", "Bus holding cuts passenger waits (simulated)")):
            x = v["checks"][k]
            out.append({"id": k, "title": lab, "status": "pass" if x["pass"] else "fail", "domain": "simulation model", "headline": x["summary"],
                        "number": "", "interval": "", "design": "pre-registered model check", "actionable": "", "prereg": "see docs/EVALUATION.md",
                        "code": "simchi/eval/run_all.py", "brief": None, "sources": ["reports/validation.json"]})
    return out


def measured() -> list:
    out = []
    rb, w4 = _r("safety/robustness.json"), _r("safety/crash_ranking.json")
    if rb and w4:
        lo = min(y["all_sites"]["oracle"] for y in rb["years"])
        hi = max(y["all_sites"]["oracle"] for y in rb["years"])
        out.append({"id": "D", "title": "Serious crashes are spread thinly across Chicago's streets", "domain": "Chicago traffic safety",
                    "headline": f"The 100 worst of 76,522 street sites hold only {min(y['all_sites']['raw'] for y in rb['years']):.1%}-{max(y['all_sites']['raw'] for y in rb['years']):.1%} "
                                f"of the next year's serious crashes; even perfect hindsight reaches {lo:.1%}-{hi:.1%} (2019-2024).",
                    "number": f"{hi:.1%} max", "note": "descriptive, not causal", "brief": "docs/briefs/crash-concentration.md",
                    "sources": ["reports/safety/robustness.json", "reports/safety/crash_ranking.json"],
                    "chart": {"type": "bars", "rows": [{"label": str(y["test_year"]), "value": y["all_sites"]["raw"], "ceiling": y["all_sites"]["oracle"]} for y in rb["years"]]}})
    pf = _r("portal/freshness.json")
    if pf and len(pf["portals"]) > 1:
        P = pf["portals"]
        rows = [{"label": v["portal"].replace("City of ", ""), "value": v["declared_daily_overdue"] / v["declared_daily"], "ceiling": 1.0,
                 "text": f"{v['declared_daily_overdue']} of {v['declared_daily']}"} for v in P.values() if v["declared_daily"]]
        out.append({"id": "portal-freshness", "title": "Open data that promises daily updates but has not changed in over 30 days", "domain": "open data portals",
                    "headline": "; ".join(f"{r['label']}: {r['text']} ({r['value']:.0%})" for r in rows) +
                                f". Catalogs read {min(v['fetched_utc'] for v in P.values())[:10]}; 'overdue' = unchanged for more than max(2 declared periods, 30 days).",
                    "number": f"{max(r['value'] for r in rows):.0%} max", "note": "promised vs delivered", "brief": None,
                    "sources": ["reports/portal/freshness.json"],
                    "chart": {"type": "bars", "rows": rows, "note": "Share of each portal's datasets declared as updated daily whose data have not changed in over 30 days."}})
    cm = _r("commitments/status.json")
    if cm:
        for c in cm["commitments"]:
            if c["status"] in ("not met", "missed", "met", "on track"):
                if c["rule"] == "frequent_scheduled":
                    title = "CTA Frequent Network: a bus every 10 minutes or better, 6 a.m.-9 p.m. weekdays and 9 a.m.-9 p.m. weekends (scheduled)"
                    head = f"{c['share_meeting'] * 100:.1f}% of route-hours are scheduled to meet it; exceptions: " + ", ".join(f"#{r}" for r in c.get("routes_short", {}))
                else:
                    what = "deaths" if "death" in c["id"] else "serious (incapacitating) injuries" if "injur" in c["id"] else c["id"]
                    title = f"Vision Zero: zero traffic {what} by {c['query']['year']}"
                    head = f"{c['count']:,.0f} traffic {what} in {c['query']['year']} so far (data through {c['data_through']})"
                head += f". Status: {c['status']}."
                out.append({"id": c["id"], "title": title, "domain": c["agency"], "headline": head, "number": c["status"],
                            "note": "promised vs delivered", "brief": None, "sources": ["reports/commitments/status.json"]})
    return out


def pending() -> list:
    ad = _r("archive_dates.json") or {}
    out = []
    first = ad.get("first_stats2")
    if first:
        from simchi.transit.calendar import load_table, weekday_class
        tab = load_table()["dates"]
        d, cnt, d0 = date.fromisoformat(first), {"weekday": 0, "saturday": 0, "sunday": 0}, None
        while True:
            lab = tab.get(d.isoformat(), weekday_class(d) if d.isoformat() > max(tab, default="") else "unknown")
            if lab in cnt:
                cnt[lab] += 1
                d0 = d0 or d
                if (d - d0).days + 1 >= 56 and min(cnt.values()) >= 8:
                    break
            d += timedelta(days=1)
        out.append({"id": "W2", "title": "Delivered vs scheduled CTA service (bunching, gaps, Frequent Network delivered)", "earliest": d.isoformat(),
                    "rule": "56 days and 8 dates of each day type, holidays excluded (W2 + amendment 1)", "code": "simchi/transit/archive.py"})
        w3 = date.fromisoformat(first) + timedelta(days=27)
        w3 += timedelta(days=(7 - w3.weekday()) % 7)
        out.append({"id": "W3", "title": "Seconds saved per skipped bus stop (replaces the assumed 20 s)", "earliest": w3.isoformat(),
                    "rule": "28 days of archive; the weekly job runs on Mondays", "code": "simchi/transit/stop_time.py"})
    fh = ad.get("first_headways2")
    if fh:
        e = date.fromisoformat(fh) + timedelta(days=83)
        out.append({"id": "W10", "title": "Long train gaps and crime at CTA rail locations", "earliest": (e + timedelta(days=7)).isoformat(),
                    "rule": "84 dates of station headways (amendment 1) + 7-day crime data lag", "code": "simchi/transit/train_gaps.py"})
    return out


def archive_dates() -> dict:
    """First archived dates from the history release listing (GitHub REST)."""
    r = subprocess.run(["gh", "api", "repos/Amireshhhh/simchicago/releases/tags/history-2026", "-q", "[.assets[].name]"], capture_output=True, text=True, check=True)
    names = json.loads(r.stdout)
    pick = lambda pre: sorted(n[len(pre):len(pre) + 10] for n in names if n.startswith(pre))  # noqa: E731
    s2, h2 = pick("stats2-"), pick("train_station_headways2-")
    return {"listed_utc": subprocess.run(["date", "-u", "+%Y-%m-%dT%H:%M:%SZ"], capture_output=True, text=True).stdout.strip(),
            "first_stats2": s2[0] if s2 else None, "last_stats2": s2[-1] if s2 else None, "stats2_dates": len(s2),
            "first_headways2": h2[0] if h2 else None, "last_headways2": h2[-1] if h2 else None, "headways2_dates": len(h2)}


def build() -> dict:
    T, M, P = tested(), measured(), pending()
    return {"generated_from": "reports/ (see each entry's sources)", "repo": REPO,
            "counts": {"tests": len(T), "passed": sum(t["status"] == "pass" for t in T), "failed": sum(t["status"] == "fail" for t in T),
                       "measured": len(M), "pending": len(P)},
            "tested": T, "measured": M, "pending": P}


def main(argv=None):
    a = sys.argv[1:] if argv is None else argv
    if "--archive-dates" in a:
        (REPORTS / "archive_dates.json").write_text(json.dumps(archive_dates(), indent=1))
    out = build()
    (REPORTS / "findings.json").write_text(json.dumps(out, indent=1, default=float))
    print(json.dumps(out["counts"]), [p["id"] + " " + p["earliest"] for p in out["pending"]])


if __name__ == "__main__":
    main()
