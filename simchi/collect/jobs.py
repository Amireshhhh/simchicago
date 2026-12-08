"""Poll, archive and backup jobs over a Storage (layout below), equivalent to live.yml and archive.yml.

Storage layout
  runs/<YYYY-MM-DD>/<HHMMSS>Z/history.csv.gz, requests.json   one poll run (UTC start), like a live.yml artifact
  history-<YYYY>/<name>                                        archive files, like the release assets of history-<YYYY>
Runs are never removed by this code (on GitHub they expire after 14 days; here they stay).
"""
from __future__ import annotations

import gzip
import tempfile
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from .storage import Storage, sha256

GTFS_URL = "https://www.transitchicago.com/downloads/sch_data/google_transit.zip"


def _live_main(argv):
    from simchi.transit.live import main
    return main(argv)


def _archive_main(argv):
    from simchi.transit.archive import main
    return main(argv)


def poll(store: Storage, polls: int = 5, interval: float = 60, now: datetime | None = None, runner=_live_main) -> list[str]:
    now = now or datetime.now(timezone.utc)
    key = f"runs/{now:%Y-%m-%d}/{now:%H%M%S}Z"
    with tempfile.TemporaryDirectory() as t:
        runner(["--polls", str(polls), "--interval", str(interval), "--out", t])
        stored = []
        for f in ("history.csv.gz", "requests.json"):
            p = Path(t) / f
            if p.exists() and store.put_new(f"{key}/{f}", p):
                stored.append(f"{key}/{f}")
        if not any(s.endswith("history.csv.gz") for s in stored):
            raise RuntimeError(f"poll produced no history.csv.gz for {key}")
        return stored


def _rows(path: Path) -> int:
    with gzip.open(path, "rt") as fh:
        return sum(1 for _ in fh)


def archive(store: Storage, today: date | None = None, days: int = 13, raw: bool = False, builder=_archive_main,
            fetch_feed=None) -> dict:
    """Every UTC date of the last `days` days whose stats2 and train_station_headways2 files are not stored yet."""
    today = today or datetime.now(timezone.utc).date()
    done, skipped = [], []
    feed = None
    with tempfile.TemporaryDirectory() as t:
        t = Path(t)
        for back in range(days, 0, -1):
            d = today - timedelta(days=back)
            ds, tag = d.isoformat(), f"history-{d.year}"
            if store.exists(f"{tag}/stats2-{ds}.csv.gz") and store.exists(f"{tag}/train_station_headways2-{ds}.csv.gz"):
                continue
            runs = [n for dd in (d - timedelta(days=1), d, d + timedelta(days=1)) for n in store.list(f"runs/{dd.isoformat()}/")
                    if n.endswith("/history.csv.gz")]
            if not runs:
                skipped.append((ds, "no runs"))
                continue
            if feed is None:
                feed = t / "gtfs.zip"
                (fetch_feed or (lambda p: urllib.request.urlretrieve(GTFS_URL, p)))(feed)
            art, out = t / f"art-{ds}", t / f"out-{ds}"
            for i, n in enumerate(runs):
                store.get(n, art / f"vehicles-{i}" / "history.csv.gz")
            out.mkdir()
            builder(["build", "--date", ds, "--artifacts", str(art), "--out", str(out), "--feed", str(feed)])
            veh = out / f"vehicles-{ds}.csv.gz"
            if not veh.exists() or _rows(veh) <= 1:
                skipped.append((ds, "no observations"))
                continue
            names = [f"stats2-{ds}.csv.gz", f"traversals-{ds}.csv.gz", f"train_station_headways2-{ds}.csv.gz"] + ([f"vehicles-{ds}.csv.gz"] if raw else [])
            stored = [n for n in names if (out / n).exists() and store.put_new(f"{tag}/{n}", out / n)]
            done.append((ds, stored))
    return {"archived": done, "skipped": skipped}


def backup(src: Storage, dst: Storage, prefix: str = "") -> dict:
    """Copy every object of src under prefix that dst lacks; verify its sha256 after the copy. Never deletes or replaces."""
    copied, present, bad = [], 0, []
    with tempfile.TemporaryDirectory() as t:
        for i, n in enumerate(src.list(prefix)):
            if dst.exists(n):
                present += 1
                continue
            a = src.get(n, Path(t) / f"{i}-a")
            dst.put_new(n, a)
            b = dst.get(n, Path(t) / f"{i}-b")
            (copied if sha256(a) == sha256(b) else bad).append(n)
    return {"copied": copied, "already_present": present, "checksum_mismatch": bad}
