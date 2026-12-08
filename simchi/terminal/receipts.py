"""Badges, receipts and the language rule, shared by every panel, map layer and finding."""
from __future__ import annotations

import os
import re
import subprocess

from simchi.paths import ROOT

BADGES = ("Measured", "Pre-registered pass", "Pre-registered fail", "Exploratory", "Insufficient data")
PUBLIC_BADGES = tuple(b for b in BADGES if b != "Exploratory")
# tests of the simulation (reports/findings.json domain): simulated results, shown only in the Lab
SIM_DOMAIN = "simulation model"
CAUSAL = re.compile(r"\b(caus(?:e|es|ed|ing)|leads? to|led to|leading to|kill(?:s|ed|ing)?|driv(?:e|es|en|ing)|drove)\b", re.I)


def commit() -> str:
    if os.environ.get("GITHUB_SHA"):
        return os.environ["GITHUB_SHA"]
    try:
        return subprocess.run(["git", "rev-parse", "HEAD"], cwd=ROOT, capture_output=True, text=True, check=True).stdout.strip()
    except Exception:
        return "unknown"


def portal(domain: str, dataset: str, name: str, query_url: str, fetched_utc: str, sha256: str, rows_updated: str | None,
           fields: dict, module: str, sha: str) -> dict:
    return {"source": "portal", "dataset": {"id": dataset, "name": name, "domain": domain, "url": f"https://{domain}/d/{dataset}"},
            "query": query_url, "data_as_of": rows_updated, "fetched_utc": fetched_utc, "sha256": sha256,
            "fields": {f: (d if d else "the portal gives no description") for f, d in fields.items()},
            "module": module, "commit": sha}


def pinned(path: str, sha256: str, title: str, module: str, sha: str, dataset: dict | None = None, query: str | None = None,
           data_as_of: str | None = None) -> dict:
    return {"source": "pinned", "file": path, "sha256": sha256, "title": title, "dataset": dataset, "query": query,
            "data_as_of": data_as_of, "module": module, "commit": sha}


REQUIRED = {"portal": ("dataset", "query", "fetched_utc", "sha256", "fields", "module", "commit"),
            "pinned": ("file", "sha256", "title", "module", "commit")}


def problems(item: dict, public: bool = True) -> list[str]:
    """Why an item (panel, layer or finding) may not be published; [] when it may."""
    out = []
    b = item.get("badge")
    if b not in BADGES:
        out.append(f"badge {b!r} is not one of the five")
    elif public and b == "Exploratory":
        out.append("Exploratory item in a public view")
    if b == "Insufficient data":
        if not item.get("reason"):
            out.append("Insufficient data without a reason")
        return out
    r = item.get("receipt")
    if not isinstance(r, dict):
        return out + ["no receipt"]
    for k in REQUIRED.get(r.get("source"), ("source",)):
        if not r.get(k):
            out.append(f"receipt lacks {k}")
    text = " ".join(str(item.get(k, "")) for k in ("title", "text", "note"))
    if CAUSAL.search(text) and not item.get("causal_test_passed"):
        out.append(f"causal wording without a passed causal test: {CAUSAL.search(text).group(0)!r}")
    return out
