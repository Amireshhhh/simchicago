"""simchi.findings on constructed reports: numbers are read from the report files, failures stay
on the board, and the pending dates follow the stated rules."""

import json

from simchi import findings as F


def _write(root, rel, obj):
    p = root / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(obj))


def test_numbers_come_from_reports_and_failures_are_kept(tmp_path, monkeypatch):
    monkeypatch.setattr(F, "REPORTS", tmp_path)
    _write(tmp_path, "transit/frequent_effect.json", {"pooled": {"b": 0.1, "pct": 10.517, "ci95": [0.05, 0.15]},
                                                      "weekly_boardings_gained_implied": 12345.6, "event_profile": [{"week": 0, "difference": 0.1}]})
    _write(tmp_path, "safety/lights.json", {"pass": False, "coef": {"night_x_outage": 0.0}, "ci95_night_x_outage": [-0.001, 0.001],
                                            "blocks": 10, "mean_y": {"night_after": 0.01}})
    out = F.build()
    ids = {t["id"]: t for t in out["tested"]}
    assert ids["W11"]["status"] == "pass" and ids["W11"]["number"] == "+10.5%"
    assert "+5.1% to +16.2%" == ids["W11"]["interval"]                    # 100 (e^0.05 - 1), 100 (e^0.15 - 1)
    assert "12,346" in ids["W11"]["headline"]
    assert ids["W9"]["status"] == "fail" and out["counts"] == {"tests": 2, "passed": 1, "failed": 1, "measured": 0, "pending": 0}


def test_pending_dates(tmp_path, monkeypatch):
    monkeypatch.setattr(F, "REPORTS", tmp_path)
    _write(tmp_path, "archive_dates.json", {"first_stats2": "2026-11-13", "first_headways2": "2026-11-23"})
    P = {p["id"]: p["earliest"] for p in F.pending()}
    assert P["W3"] == "2026-12-14"          # 2026-11-13 + 27 days = 2026-12-10 (Thu) -> next Monday
    assert P["W10"] == "2027-02-21"         # 2026-11-23 + 83 days = 2027-02-14, + 7-day crime lag
    assert P["W2"] == "2027-01-09"          # 56 days and 8 dates of each day type, holidays (calendar table) excluded


def test_portal_freshness_fact(tmp_path, monkeypatch):
    monkeypatch.setattr(F, "REPORTS", tmp_path)
    _write(tmp_path, "portal/freshness.json", {"portals": {
        "a": {"portal": "City of A", "declared_daily": 20, "declared_daily_overdue": 5, "fetched_utc": "2026-12-06T00:00:00"},
        "b": {"portal": "B", "declared_daily": 10, "declared_daily_overdue": 6, "fetched_utc": "2026-12-05T00:00:00"}}})
    m = next(x for x in F.measured() if x["id"] == "portal-freshness")
    assert m["headline"].startswith("A: 5 of 20 (25%); B: 6 of 10 (60%)") and "2026-12-05" in m["headline"] and m["number"] == "60% max"
