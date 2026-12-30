"""Health checks of the GitHub collection (live.yml, archive.yml, history-* release assets).

Problems reported:
  live      no successful live.yml run started within `live_gap_h` hours (default 2);
  archive   the latest completed archive.yml run concluded 'failure' (a 'cancelled' run is replaced by a newer one);
  coverage  a UTC date from the first archived date up to `lag_days` (2) days ago has no stats2 file; flagged
            URGENT when it is `urgent_days` (10) or more days old, because live.yml artifacts expire after 14 days
            and the date can then never be archived; LOST from `expire_days` (15) days old, when the last of
            its runs (which reach into the next day) has expired.
`actionable` keeps the problems something can still fix; `python -m simchi.collect watch` exits 1 when there is
one, so the run shows as failed (and GitHub notifies the owner) instead of only logging it.
"""
from __future__ import annotations

import re
from datetime import date, datetime, timedelta, timezone


def _t(s: str) -> datetime:
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def check(live_runs: list[dict], archive_runs: list[dict], asset_names: list[str], now: datetime,
          live_gap_h: float = 2, lag_days: int = 2, urgent_days: int = 10, expire_days: int = 15) -> list[str]:
    out = []
    ok = [_t(r["run_started_at"]) for r in live_runs if r.get("conclusion") == "success"]
    if not ok or now - max(ok) > timedelta(hours=live_gap_h):
        last = max(ok).strftime("%Y-%m-%d %H:%M UTC") if ok else "none in the runs listed"
        out.append(f"live: no successful live.yml run in the last {live_gap_h:g} h (last success: {last})")
    done = sorted((r for r in archive_runs if r.get("status") == "completed" and r.get("conclusion") != "cancelled"),
                  key=lambda r: r["run_started_at"])
    if done and done[-1].get("conclusion") == "failure":
        out.append(f"archive: latest archive.yml run failed ({done[-1].get('html_url', done[-1].get('id'))})")
    dates = sorted({m.group(1) for n in asset_names if (m := re.fullmatch(r"stats2-(\d{4}-\d{2}-\d{2})\.csv\.gz", n))})
    if dates:
        d, end, today = date.fromisoformat(dates[0]), now.date() - timedelta(days=lag_days), now.date()
        have = set(dates)
        while d <= end:
            if d.isoformat() not in have:
                age = (today - d).days
                note = (" LOST: its run artifacts expired at 14 days" if age >= expire_days
                        else " URGENT: run artifacts expire at 14 days" if age >= urgent_days else "")
                out.append(f"coverage: stats2-{d} missing ({age} days old){note}")
            d += timedelta(days=1)
    return out


def actionable(problems: list[str]) -> list[str]:
    return [p for p in problems if " LOST:" not in p]


def fetch(repo: str, token: str | None, req=None) -> tuple[list, list, list]:
    from .alert import _req
    req = req or _req
    api = f"https://api.github.com/repos/{repo}"
    live = req(f"{api}/actions/workflows/live.yml/runs?per_page=50", token=token)["workflow_runs"]
    arch = req(f"{api}/actions/workflows/archive.yml/runs?per_page=20", token=token)["workflow_runs"]
    names, page = [], 1
    while True:
        rel = req(f"{api}/releases?per_page=100&page={page}", token=token)
        if not rel:
            break
        for r in rel:
            if str(r.get("tag_name", "")).startswith("history-"):
                ap = 1
                while True:
                    a = req(f"{api}/releases/{r['id']}/assets?per_page=100&page={ap}", token=token)
                    if not a:
                        break
                    names += [x["name"] for x in a]
                    ap += 1
        page += 1
    return live, arch, names


def now_utc() -> datetime:
    return datetime.now(timezone.utc)
