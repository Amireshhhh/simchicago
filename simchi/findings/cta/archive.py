"""Locating, downloading and fingerprinting polling-archive files.

The archive directory is, in order: the --archive argument, the SIMCHI_ARCHIVE environment variable,
<repo>/.archive. download() copies release assets of tags history-* into it and never replaces a file that
is already there (read-only towards the releases; the local copy only grows).
"""
from __future__ import annotations

import hashlib
import json
import os
import urllib.request
from pathlib import Path

import pandas as pd

from simchi.paths import DATA, ROOT

PREFIXES = ("stats2", "traversals", "train_station_headways2")


def archive_dir(arg: str | os.PathLike | None = None) -> Path:
    return Path(arg or os.environ.get("SIMCHI_ARCHIVE") or ROOT / ".archive")


def files(adir: Path, prefix: str) -> list[Path]:
    """Daily files <prefix>-YYYY-MM-DD.csv.gz, sorted by date ('stats-' never matches 'stats2-')."""
    return sorted(p for p in Path(adir).glob(f"{prefix}-[0-9]*.csv.gz"))


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def manifest(paths) -> list[dict]:
    return [{"name": Path(p).name, "bytes": Path(p).stat().st_size, "sha256": sha256(Path(p))} for p in paths]


def calendar() -> dict:
    return json.loads((DATA / "transit" / "calendar.json").read_text())["dates"]


def service() -> pd.DataFrame:
    return pd.DataFrame(json.loads((DATA / "transit" / "service.json").read_text()))


def stats2(adir: Path) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Cells (route, direction, day, hour, date sufficient statistics) with the date-hour system poll count."""
    s = pd.concat([pd.read_csv(f, dtype={"route": str}) for f in files(adir, "stats2")], ignore_index=True)
    c = s[s.kind == "cell"].copy()
    p = s[s.kind == "polls"][["mode", "day", "hour", "date", "polls"]].copy()
    c = c.drop(columns=["polls"]).merge(p, on=["mode", "day", "hour", "date"], how="left")
    c["direction"] = c["direction"].astype(int)
    return c, p


def traversals(adir: Path, cal: dict | None = None) -> pd.DataFrame:
    """Segment traversals with the Chicago service date: in the UTC-dated file D, rows whose Chicago start
    hour is >= 18 began on Chicago date D-1 (Chicago is UTC-5/-6, so UTC date D covers Chicago D-1 18:00 on)."""
    cal = cal if cal is not None else calendar()
    T = pd.concat([pd.read_csv(f, dtype={"route": str}) for f in files(adir, "traversals")], ignore_index=True)
    d = pd.to_datetime(T.date)
    T["cdate"] = (d - pd.to_timedelta((T.hour >= 18).astype(int), unit="D")).dt.strftime("%Y-%m-%d")
    T["day"] = T.cdate.map(cal)
    return T


def train_headways(adir: Path, cal: dict | None = None) -> pd.DataFrame:
    cal = cal if cal is not None else calendar()
    fs = files(adir, "train_station_headways2")
    h = pd.concat([pd.read_csv(f, dtype={"station_id": str}) for f in fs], ignore_index=True)
    t = pd.to_datetime(h.arrival_utc, utc=True).dt.tz_convert("America/Chicago")
    h["date"] = t.dt.strftime("%Y-%m-%d")
    h["hour"] = t.dt.hour
    h["day"] = h.date.map(cal)
    return h


def download(adir: Path, repo: str, token: str | None = None, prefixes=PREFIXES) -> list[str]:
    """Copy the release assets of tags history-* whose names start with one of prefixes into adir through
    the GitHub REST API. Existing files are skipped, never replaced. Returns the names downloaded."""
    adir = Path(adir)
    adir.mkdir(parents=True, exist_ok=True)
    token = token or os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN")
    hdr = {"Accept": "application/vnd.github+json", "User-Agent": "simchi-findings"}
    if token:
        hdr["Authorization"] = f"Bearer {token}"

    def get(url, accept=None):
        h = dict(hdr)
        if accept:
            h["Accept"] = accept
        with urllib.request.urlopen(urllib.request.Request(url, headers=h), timeout=120) as r:
            return r.read()

    got, page = [], 1
    while True:
        rel = json.loads(get(f"https://api.github.com/repos/{repo}/releases?per_page=100&page={page}"))
        if not rel:
            break
        for r in rel:
            if not str(r.get("tag_name", "")).startswith("history-"):
                continue
            assets, ap = [], 1
            while True:   # the releases listing may truncate assets; the assets endpoint is paginated
                chunk = json.loads(get(f"https://api.github.com/repos/{repo}/releases/{r['id']}/assets?per_page=100&page={ap}"))
                if not chunk:
                    break
                assets += chunk
                ap += 1
            for a in assets:
                name = a["name"]
                if not any(name.startswith(p + "-") for p in prefixes) or (adir / name).exists():
                    continue
                tmp = adir / (name + ".part")
                tmp.write_bytes(get(a["url"], "application/octet-stream"))
                tmp.rename(adir / name)
                got.append(name)
        page += 1
    return got
