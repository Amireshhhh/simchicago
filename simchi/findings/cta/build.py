"""CLI: python -m simchi.findings.cta --archive DIR [--download] [--repo OWNER/NAME] [--out FILE]

Computes every exploratory CTA figure from the archive files and the repository's mirrors and writes one
JSON file (default build/lab/cta_exploratory.json, outside data/ and reports/). Every block carries its
receipt: badge, code module, commit, input files with sha256. Nothing is typed in.
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd

from simchi.paths import DATA, MIRROR, REPORTS, ROOT

from . import archive as A
from . import congestion, crashes, gaps, geometry, ridership, trains, wait

BADGE = "Exploratory"
STATUS = ("not validated: computed on polling-archive dates that the pre-registered tests W2, W3 and W10 will also use; "
          "shown only in the Lab until recomputed by this code and passed by a check committed before its data are read")
DEFAULT_OUT = ROOT / "build" / "lab" / "cta_exploratory.json"


def commit() -> str:
    if os.environ.get("GITHUB_SHA"):
        return os.environ["GITHUB_SHA"]
    try:
        return subprocess.run(["git", "rev-parse", "HEAD"], cwd=ROOT, capture_output=True, text=True, check=True).stdout.strip()
    except Exception:
        return "unknown"


def receipt(module: str, inputs: list[str], sha: str) -> dict:
    return {"badge": BADGE, "module": f"simchi.findings.cta.{module}", "commit": sha, "inputs": inputs}


def months_back_start(dates: pd.Series, months: int) -> str:
    last = pd.to_datetime(dates).max()
    return (last.to_period("M") - (months - 1)).start_time.strftime("%Y-%m-%d")


def build(adir: Path, cell_m: float = 500, n_boot: int = 2000) -> dict:
    sha = commit()
    cal = A.calendar()
    svc = A.service()
    arch = {p: A.files(adir, p) for p in A.PREFIXES}
    missing = [p for p, fs in arch.items() if not fs]
    if missing:
        raise SystemExit(f"archive {adir} has no {', '.join(missing)} files (use --download)")
    rides_path = MIRROR / "bus_route_daily.csv.gz"
    sites_path = REPORTS / "safety" / "sites.csv.gz"
    R = pd.read_csv(rides_path, dtype={"route": str})
    routes = {r["id"]: r.get("long", "") for r in json.loads((DATA / "transit" / "routes.json").read_text())}
    gtfs = ["data/transit/service.json", "data/transit/stops.json", "data/transit/calendar.json"]
    out = {"badge": BADGE, "status": STATUS, "generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "commit": sha,
           "archive": {p: A.manifest(fs) for p, fs in arch.items()},
           "mirrors": {str(p.relative_to(ROOT)): A.sha256(p) for p in (rides_path, sites_path)}}

    T = A.traversals(adir, cal)
    segs = congestion.segments()
    x = congestion.hourly(T, svc, segs)
    out["slowdown"] = congestion.summary(T, x) | {"receipt": receipt("congestion", ["traversals"] + gtfs, sha)}

    c, _ = A.stats2(adir)
    since = months_back_start(R.date, 6)
    rides = wait.weekday_rides(R, since)
    g = wait.corrected(wait.add_riders(wait.cells(c), rides, svc), wait.speed_k(x))
    ew = wait.summary(g, rides, routes)
    out["route_gaps"] = gaps.route_days(c) | {"receipt": receipt("gaps", ["stats2"], sha)}
    out["excess_wait"] = ew | {"rides_since": since, "receipt": receipt("wait", ["stats2", "traversals", str(rides_path.relative_to(ROOT))] + gtfs, sha)}

    lines = {k: v["xz"] for k, v in geometry.segment_lines(segs).items()}
    from simchi.data.cds import load_cds
    frame = load_cds().frame
    S = pd.read_csv(sites_path)
    sx, sz = frame.from_lonlat(S.lon.values, S.lat.values)
    near = crashes.footprint(S, sx, sz, list(lines.values()))
    C = crashes.cell_table(x, lines, S, sx, sz, near, cell_m=cell_m)
    lon, lat = frame.to_lonlat((C.i.values + 0.5) * cell_m, (C.j.values + 0.5) * cell_m)
    C["lon"], C["lat"] = lon.round(5), lat.round(5)
    out["crash_overlap"] = (crashes.footprint_shares(S, near) | crashes.association(C, cell_m=cell_m, n_boot=n_boot)
                            | {"cells": {"fields": ["lon", "lat", "per_bus_s_per_km", "trips", "ka", "ka25"],
                                         "rows": C[["lon", "lat", "per_bus_s_per_km", "trips", "ka", "ka25"]].round(2).values.tolist()},
                               "receipt": receipt("crashes", ["traversals", str(sites_path.relative_to(ROOT)), "data/map/streets.json.gz"] + gtfs, sha)})

    h = A.train_headways(adir, cal)
    out["trains"] = trains.by_line_hour(h, svc) | {"receipt": receipt("trains", ["train_station_headways2"] + gtfs, sha)}

    last = pd.to_datetime(R.date).max()
    out["ridership_check"] = ridership.check(pd.DataFrame(ew["routes"]), R, years=(last.year - 1, last.year), months=(3, min(8, last.month))) | {
        "receipt": receipt("ridership", ["stats2", str(rides_path.relative_to(ROOT))], sha)}
    return out


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--archive", help="archive directory (default $SIMCHI_ARCHIVE or .archive)")
    ap.add_argument("--download", action="store_true", help="first copy missing history-* release assets into the archive directory")
    ap.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY", "Amireshhhh/simchicago"))
    ap.add_argument("--out", default=str(DEFAULT_OUT))
    ap.add_argument("--bootstrap", type=int, default=2000)
    a = ap.parse_args(argv)
    adir = A.archive_dir(a.archive)
    if a.download:
        got = A.download(adir, a.repo)
        print(f"downloaded {len(got)} files into {adir}")
    res = build(adir, n_boot=a.bootstrap)
    Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    Path(a.out).write_text(json.dumps(res, separators=(",", ":"), allow_nan=False))
    print(a.out, Path(a.out).stat().st_size // 1024, "KB")
    return 0


if __name__ == "__main__":
    sys.exit(main())
