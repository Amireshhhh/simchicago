"""Findings feed: weekly cards. Each card states the number, the comparison and the limit, carries a receipt and
a badge, and uses descriptive wording unless a pre-registered causal test passed (receipts.CAUSAL)."""
from __future__ import annotations

import hashlib
import json

from simchi.paths import REPORTS

from . import receipts as R
from .stats import fmt_pct


def week_label(today) -> str:
    y, w, _ = today.isocalendar()
    return f"{y}-W{w:02d}"


def from_boards(boards: list[dict], week: str) -> list[dict]:
    cards = []
    for b in boards:
        for p in b["panels"]:
            k = p.get("kpi")
            if not k or p["badge"] != "Measured" or k.get("value") is None:
                continue
            ch = k.get("change")
            cards.append({"id": f"{p['id']}@{week}", "week": week, "city": p["city"], "topic": b["board"], "badge": "Measured",
                          "title": p["title"], "number": k["value"], "format": k.get("format", "int"), "label": k["label"],
                          "comparison": (f"{fmt_pct(ch)} on the 12 months before" if ch is not None and k.get("format") != "pct" else None),
                          "limit": p.get("note") or "descriptive; no cause is tested", "receipt": p["receipt"], "panel": p["id"]})
    return cards


def from_tests(week: str, sha: str) -> list[dict]:
    p = REPORTS / "findings.json"
    f = json.loads(p.read_text())
    rec = R.pinned("reports/findings.json", hashlib.sha256(p.read_bytes()).hexdigest(), "Findings board (python -m simchi.findings)", "simchi.findings", sha)
    cards = []
    for t in f["tested"]:
        if t.get("domain") == R.SIM_DOMAIN:
            continue                     # simulated: Lab only
        cards.append({"id": f"test.{t['id']}@{week}", "week": week, "city": "chi", "topic": t.get("domain", "tests"),
                      "badge": "Pre-registered pass" if t["status"] == "pass" else "Pre-registered fail",
                      "title": t["title"], "number": t.get("number"), "format": "text", "label": t.get("headline"),
                      "comparison": t.get("interval") and f"95% interval {t['interval']}",
                      "limit": t.get("design", ""), "prereg": t.get("prereg"), "receipt": {**rec, "code": t.get("code")}})
    for m in f["measured"]:
        cards.append({"id": f"measured.{m['id']}@{week}", "week": week, "city": "chi", "topic": m.get("domain", "measured"), "badge": "Measured",
                      "title": m["title"], "number": m.get("number"), "format": "text", "label": m.get("headline"), "comparison": None,
                      "limit": m.get("note", ""), "receipt": rec})
    return cards
