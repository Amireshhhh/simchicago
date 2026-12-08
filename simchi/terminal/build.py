"""python -m simchi.terminal build --out DIR [--offline] [--cities chi,nyc,la] [--no-map]

Writes DIR/index.json (what was built, every problem), DIR/<city>/<board>.json, DIR/<city>/map/*, DIR/geo/*,
DIR/feed.json, DIR/frame.json, DIR/sources.json (data sources and terms) and DIR/geo_hashes.json (observed boundary hashes, for pinning). Exits 1 if any
public item lacks a receipt, carries a badge other than the five, shows Exploratory, or uses causal wording
without a passed causal test.
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import date, datetime, timezone
from pathlib import Path

from . import boards as B
from . import feed, geo, maplayers, sources
from . import receipts as R


def _dump(path: Path, obj) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, separators=(",", ":"), allow_nan=False, default=str))
    return path.stat().st_size


def build(out: Path, cities=("chi", "nyc", "la"), offline=False, with_map=True, today: date | None = None, request=None) -> dict:
    today = today or datetime.now(timezone.utc).date()
    ctx = B.Ctx(today=today, sha=R.commit(), request=request, offline=offline)
    index = {"generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "commit": ctx.sha, "offline": offline,
             "cities": {}, "problems": [], "feed": "feed.json"}
    all_boards = []
    for city in cities:
        c = ctx.catalog(city)
        entry = {"name": B.CITY_NAME[city], "domain": c["domain"], "portal": c["portal"], "boards": {}, "map": {}, "geo": {}}
        for board in B.BOARDS:
            bd = B.build_board(ctx, city, board)
            for p in bd["panels"]:
                for pr in R.problems(p):
                    index["problems"].append(f"{p['id']}: {pr}")
            _dump(out / city / f"{board}.json", bd)
            all_boards.append(bd)
            entry["boards"][board] = {"title": bd["title"], "panels": len(bd["panels"]),
                                      "measured": sum(p["badge"] == "Measured" for p in bd["panels"])}
        if with_map and not offline:
            entry["map"] = build_map(ctx, city, out, index)
            entry["geo"] = build_geo(ctx, city, out, index)
        index["cities"][city] = entry
    if "chi" in cities:
        try:
            r = maplayers.cta_routes(ctx)
            _dump(out / "chi" / "map" / "cta_routes.json", r)
            index["cities"]["chi"]["map"]["cta_routes"] = {"file": "chi/map/cta_routes.json", "title": r["title"], "badge": r["badge"], "receipt": r["receipt"]}
        except Exception as e:
            index["problems"].append(f"chi cta_routes not built: {type(e).__name__}: {e}")
    _dump(out / "frame.json", maplayers.frame_params())
    _dump(out / "sources.json", sources.build(ctx, cities))
    wk = feed.week_label(today)
    cards = feed.from_boards(all_boards, wk) + feed.from_tests(wk, ctx.sha)
    for cd in cards:
        for pr in R.problems(cd):
            index["problems"].append(f"feed {cd['id']}: {pr}")
    _dump(out / "feed.json", {"week": wk, "generated_utc": index["generated_utc"], "cards": cards})
    _dump(out / "index.json", index)
    return index


def build_map(ctx, city, out: Path, index: dict) -> dict:
    res = {}
    try:
        t, meta = maplayers.crash_points(ctx, city)
        h = maplayers.write_parquet(t, _mk(out / city / "map" / "crashes_points.parquet"))
        hb = maplayers.write_points_bin(t, _mk(out / city / "map" / "crashes_points.f32"))
        hexes = maplayers.hex_counts(t)
        _dump(out / city / "map" / "crashes_hex.json", {**{k: v for k, v in meta.items() if k != "receipt"}, "receipt": meta["receipt"], "hex": hexes})
        res["crashes"] = {**{k: v for k, v in meta.items()}, "points": f"{city}/map/crashes_points.parquet", "points_sha256": h,
                          "bin": f"{city}/map/crashes_points.f32", "bin_sha256": hb, "hex": f"{city}/map/crashes_hex.json"}
    except Exception as e:
        index["problems"].append(f"{city} crashes layer not built: {type(e).__name__}: {str(e)[:200]}")
        res["crashes"] = {"badge": "Insufficient data", "reason": f"could not be computed in this build: {type(e).__name__}"}
    codes = None
    if city == "nyc":
        try:
            codes = _borough_codes(ctx)
        except Exception as e:
            index["problems"].append(f"nyc borough codes unavailable: {type(e).__name__}: {e}")
    if codes:
        res["borough_codes"] = codes
    for kind in ("311", "permits"):
        if (city, kind) not in maplayers.AREAS:
            res[kind] = {"badge": "Insufficient data", "reason": "not published by this city"}
            continue
        try:
            t, meta = maplayers.area_table(ctx, city, kind, name_to_code=codes)
            h = maplayers.write_parquet(t, _mk(out / city / "map" / f"{kind}_areas.parquet"))
            _dump(out / city / "map" / f"{kind}_areas.json", maplayers.area_json(t))
            res[kind] = {**meta, "file": f"{city}/map/{kind}_areas.parquet", "sha256": h, "json": f"{city}/map/{kind}_areas.json"}
        except Exception as e:
            index["problems"].append(f"{city} {kind} areas not built: {type(e).__name__}: {str(e)[:200]}")
            res[kind] = {"badge": "Insufficient data", "reason": f"could not be computed in this build: {type(e).__name__}"}
    return res


def _borough_codes(ctx) -> dict:
    """Borough name -> borough code, from the borough boundary dataset's own fields (boroname, borocode)."""
    rows, _ = ctx.query("nyc", "gthc-hcne", {"$select": "boroname, borocode", "$limit": 10}, ["boroname", "borocode"])
    return {r["boroname"].strip().upper(): int(float(r["borocode"])) for r in rows}


def build_geo(ctx, city, out: Path, index: dict) -> dict:
    res = {}
    pins = geo.manifest()
    for (c, layer) in geo.LAYERS:
        if c != city:
            continue
        try:
            g = geo.build_layer(city, layer, ctx.sha, request=ctx.request, pins=pins)
            if g["badge"] != "Measured":
                index["problems"].append(f"{city}/{layer}: {g['reason']}")
                res[layer] = g
                continue
            _dump(out / "geo" / f"{city}_{layer}.json", g["geojson"])
            res[layer] = {"file": f"geo/{city}_{layer}.json", "label": g["label"], "features": g["features"], "badge": "Measured",
                          "receipt": g["receipt"]}
            index.setdefault("geo_hashes", {})[f"{city}/{layer}"] = g["receipt"]["sha256"]
        except Exception as e:
            index["problems"].append(f"{city}/{layer} boundaries not built: {type(e).__name__}: {str(e)[:200]}")
            res[layer] = {"badge": "Insufficient data", "reason": f"could not be fetched in this build: {type(e).__name__}"}
    for (c, layer), why in geo.NOT_ON_PORTAL.items():
        if c == city:
            res[layer] = {"badge": "Insufficient data", "reason": f"not published by this city on its portal: {why}"}
    return res


def _mk(p: Path) -> Path:
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="python -m simchi.terminal")
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build")
    b.add_argument("--out", required=True)
    b.add_argument("--offline", action="store_true", help="no portal requests: catalog and pinned-file panels only")
    b.add_argument("--cities", default="chi,nyc,la")
    b.add_argument("--no-map", action="store_true")
    a = ap.parse_args(argv)
    idx = build(Path(a.out), tuple(a.cities.split(",")), offline=a.offline, with_map=not a.no_map)
    print(json.dumps({c: v["boards"] for c, v in idx["cities"].items()}))
    hard = [p for p in idx["problems"] if not any(s in p for s in (" not built:", "unavailable:", "differs from the pinned"))]
    for p in idx["problems"]:
        print("PROBLEM" if p in hard else "note", p, file=sys.stderr)
    return 1 if hard else 0


if __name__ == "__main__":
    sys.exit(main())
