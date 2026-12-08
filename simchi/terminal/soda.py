"""The one Socrata adapter. Moving from SODA 2.x to SODA3 is a change to `endpoint` and `_request` only.

- Typed filter validation: a Number filter must be a finite number, a Calendar date filter an ISO date,
  a Checkbox filter true/false; field names must be plain identifiers. Invalid filters raise FilterError and
  are never sent.
- The app token is read from SOCRATA_APP_TOKEN and sent only as the X-App-Token header; it never appears in a
  URL, a receipt or a file.
- Each fetch returns the rows with the receipt facts: the query URL (without token), fetch time and sha256 of
  the response bytes.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import re
import sys
import time
import urllib.parse
import urllib.request
from dataclasses import dataclass
from datetime import date, datetime, timezone

IDENT = re.compile(r"^[a-z_][a-z0-9_]*$")
DATASET = re.compile(r"^[a-z0-9]{4}-[a-z0-9]{4}$")
DOMAINS = {"chi": "data.cityofchicago.org", "nyc": "data.cityofnewyork.us", "la": "data.lacity.org"}
OPS = {"Number": {"=", "!=", ">", "<", ">=", "<=", "null", "notnull"},
       "Text": {"=", "!=", "contains", "starts", "null", "notnull"},
       "Calendar date": {"=", ">", "<", ">=", "<=", "null", "notnull"},
       "Checkbox": {"=", "null", "notnull"}}


class FilterError(ValueError):
    pass


@dataclass(frozen=True)
class Filter:
    field: str
    type: str
    op: str
    value: object = None


def quote(s) -> str:
    return "'" + str(s).replace("'", "''") + "'"


def literal(f: Filter) -> str:
    if f.type == "Number":
        try:
            v = float(f.value) if not isinstance(f.value, bool) else math.nan
        except (TypeError, ValueError):
            raise FilterError(f"{f.field}: {f.value!r} is not a number") from None
        if not math.isfinite(v):
            raise FilterError(f"{f.field}: {f.value!r} is not a finite number")
        return repr(int(v)) if v.is_integer() else repr(v)
    if f.type == "Calendar date":
        try:
            d = datetime.fromisoformat(str(f.value)) if "T" in str(f.value) else datetime.combine(date.fromisoformat(str(f.value)), datetime.min.time())
        except ValueError:
            raise FilterError(f"{f.field}: {f.value!r} is not an ISO date") from None
        return quote(d.strftime("%Y-%m-%dT%H:%M:%S"))
    if f.type == "Checkbox":
        if f.value not in (True, False, "true", "false"):
            raise FilterError(f"{f.field}: {f.value!r} is not true or false")
        return "true" if f.value in (True, "true") else "false"
    if f.type == "Text":
        return quote(f.value)
    raise FilterError(f"{f.field}: type {f.type!r} cannot be filtered")


def where(filters) -> str:
    parts = []
    for f in filters:
        if not IDENT.match(f.field):
            raise FilterError(f"bad field name {f.field!r}")
        if f.op not in OPS.get(f.type, set()):
            raise FilterError(f"{f.field}: operator {f.op!r} not allowed for {f.type}")
        if f.op == "null":
            parts.append(f"{f.field} IS NULL")
        elif f.op == "notnull":
            parts.append(f"{f.field} IS NOT NULL")
        elif f.op == "contains":
            parts.append(f"upper({f.field}) like {quote('%' + str(f.value).upper() + '%')}")
        elif f.op == "starts":
            parts.append(f"upper({f.field}) like {quote(str(f.value).upper() + '%')}")
        else:
            parts.append(f"{f.field} {f.op} {literal(f)}")
    return " AND ".join(parts)


def endpoint(domain: str, dataset: str) -> str:
    if domain not in DOMAINS.values():
        raise ValueError(f"unknown portal {domain}")
    if not DATASET.match(dataset):
        raise ValueError(f"bad dataset id {dataset!r}")
    return f"https://{domain}/resource/{dataset}.json"


def query_url(domain: str, dataset: str, params: dict) -> str:
    q = {k if k.startswith("$") else "$" + k: v for k, v in params.items() if v not in (None, "")}
    return endpoint(domain, dataset) + "?" + urllib.parse.urlencode(q, quote_via=urllib.parse.quote)


def _request(url: str, timeout: float = 120) -> bytes:
    hdr = {"Accept": "application/json", "User-Agent": "simchi-terminal"}
    tok = os.environ.get("SOCRATA_APP_TOKEN")
    if tok:
        hdr["X-App-Token"] = tok
    with urllib.request.urlopen(urllib.request.Request(url, headers=hdr), timeout=timeout) as r:
        return r.read()


def get(url: str, request=None, retries: int = 5, sleep=None) -> bytes:
    """One GET with the same retry rule as fetch (network errors, HTTP 429 and 5xx; backoff 2, 4, 8, 16, 32 s:
    the portals answer 503 under load for tens of seconds)."""
    request = request or _request
    for k in range(retries + 1):
        t0 = time.monotonic()
        try:
            body = request(url)
            if time.monotonic() - t0 > 15:   # the build log names slow queries
                print(f"soda slow {time.monotonic() - t0:.0f}s {url[:200]}", file=sys.stderr)
            return body
        except Exception as e:
            code = getattr(e, "code", None)
            print(f"soda attempt {k + 1}/{retries + 1} failed after {time.monotonic() - t0:.0f}s: {type(e).__name__}: {e} {url[:200]}", file=sys.stderr)
            if k == retries or (code is not None and code < 500 and code != 429):
                raise
            (sleep or time.sleep)(2 ** (k + 1))


def now_utc() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def fetch(domain: str, dataset: str, params: dict, request=None, retries: int = 5) -> dict:
    """{'rows': [...], 'url', 'fetched_utc', 'sha256'}; retries with backoff on network errors and HTTP 429/5xx."""
    url = query_url(domain, dataset, params)
    body = get(url, request, retries)
    return {"rows": json.loads(body), "url": url, "fetched_utc": now_utc(), "sha256": hashlib.sha256(body).hexdigest()}


def fetch_all(domain: str, dataset: str, params: dict, page: int = 50000, max_rows: int = 2_000_000, request=None) -> dict:
    """Pages with $limit/$offset (params must carry an $order for stable paging). One combined receipt."""
    if "$order" not in params and "order" not in params:
        raise ValueError("paging needs an $order")
    rows, hashes, url0, t0 = [], [], None, None
    off = 0
    while off < max_rows:
        r = fetch(domain, dataset, {**params, "$limit": page, "$offset": off}, request=request)
        url0, t0 = url0 or r["url"], t0 or r["fetched_utc"]
        rows += r["rows"]
        hashes.append(r["sha256"])
        if len(r["rows"]) < page:
            break
        off += page
    combined = hashlib.sha256("".join(hashes).encode()).hexdigest()
    return {"rows": rows, "url": url0, "fetched_utc": t0, "sha256": combined, "pages": len(hashes)}


def metadata(domain: str, dataset: str, request=None) -> dict:
    """rowsUpdatedAt (ISO) and column descriptions from /api/views/<id>.json."""
    if not DATASET.match(dataset):
        raise ValueError(f"bad dataset id {dataset!r}")
    body = (request or _request)(f"https://{domain}/api/views/{dataset}.json")
    v = json.loads(body)
    ts = v.get("rowsUpdatedAt")
    return {"name": v.get("name"), "rows_updated": datetime.fromtimestamp(ts, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ") if ts else None,
            "columns": {c.get("fieldName"): (c.get("description") or "").strip() for c in v.get("columns", [])}}
