"""Sources and terms page data (sources.json).

Every dataset id the terminal queries is collected from the code that queries it (boards, map layers, boundaries,
transit mirrors), joined with the pinned portal catalogs for its name, publishing agency and link. Terms come
from data/terminal/terms.toml; a source's terms are stated only if that file marks them read, and the Chicago
disclaimer text is copied from the document where it was quoted verbatim (docs/DATASETS.md).
"""
from __future__ import annotations

import re
import tomllib

from simchi.paths import DATA, ROOT

from . import boards as B
from . import geo, maplayers

TERMS = DATA / "terminal" / "terms.toml"
TRANSIT_MIRRORS = {"chi": ["jyb9-n7fm", "5neh-572f"]}   # pinned ridership mirrors read by boards.transit


def dataset_ids(city: str) -> dict[str, list[str]]:
    """id -> what uses it, from the definitions the queries are built from."""
    use: dict[str, list[str]] = {}

    def add(ds, what):
        if ds:
            use.setdefault(ds, [])
            if what not in use[ds]:
                use[ds].append(what)
    for name, table in (("Streets & safety board", B.STREETS), ("311 & services board", B.SERVICES), ("Housing & permits board", B.PERMITS)):
        add((table.get(city) or {}).get("ds"), name)
    for (c, kind), spec in maplayers.AREAS.items():
        if c == city:
            add(spec[0], f"map: {kind} by area")
    if city in maplayers.CRASH_POINTS:
        add(B.STREETS[city]["ds"], "map: crashes")
    for (c, _layer), (ds, _field, label) in geo.LAYERS.items():
        if c == city:
            add(ds, f"map boundaries: {label}")
    for ds in TRANSIT_MIRRORS.get(city, []):
        add(ds, "Transit board (pinned mirror)")
    return use


def disclaimer(doc: str) -> str:
    """The quoted disclaimer (the '> "..."' block after the terms heading) in doc, joined into one line."""
    text = (ROOT / doc).read_text()
    m = re.search(r"(?:^> .*\n)+", text[text.index("City of Chicago data portal: terms"):], re.M)
    if not m:
        raise ValueError(f"no quoted disclaimer in {doc}")
    q = " ".join(line[2:].strip() for line in m.group(0).splitlines())
    return q.strip().strip('"')


def build(ctx, cities=("chi", "nyc", "la")) -> dict:
    t = tomllib.loads(TERMS.read_text())
    out = {"cities": [], "others": []}
    for city in cities:
        c = ctx.catalog(city)
        terms = t[city]
        rows = []
        for ds, uses in dataset_ids(city).items():
            d = ctx.dataset(city, ds) or {}
            rows.append({"id": ds, "name": d.get("name"), "owner": (d.get("owner") or "").strip() or None,
                         "link": d.get("link") or f"https://{c['domain']}/d/{ds}", "uses": uses, "in_catalog": bool(d)})
        e = {"city": city, "name": B.CITY_NAME[city], "portal": c["portal"], "domain": c["domain"],
             "home": terms["portal_home"], "catalog_api": c["source"], "catalog_fetched_utc": c["fetched_utc"],
             "terms": {k: terms[k] for k in ("terms_url", "status", "read", "doc", "summary", "why") if k in terms},
             "datasets": sorted(rows, key=lambda r: r["id"])}
        if terms.get("must_show") == "disclaimer":
            e["terms"]["disclaimer"] = disclaimer(terms["doc"])
        out["cities"].append(e)
    for key in ("cta", "osm"):
        s = t[key]
        out["others"].append({k: s[k] for k in ("name", "home", "terms_url", "status", "read", "doc", "credit", "summary") if k in s})
    return out
