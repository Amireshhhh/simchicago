"""Failure alerts: a webhook (POST {"text": ...}; Slack, Discord-compatible, ntfy and most chat hooks accept it) and/or a
GitHub issue labelled collection-alert (one open issue; a comment is added only when the problem list changes)."""
from __future__ import annotations

import json
import os
import urllib.request

LABEL = "collection-alert"
TITLE = "CTA collection needs attention"


def _req(url, method="GET", body=None, token=None):
    h = {"Accept": "application/vnd.github+json", "User-Agent": "simchi-collect", "Content-Type": "application/json"}
    if token:
        h["Authorization"] = f"Bearer {token}"
    data = json.dumps(body).encode() if body is not None else None
    with urllib.request.urlopen(urllib.request.Request(url, data=data, method=method, headers=h), timeout=60) as r:
        t = r.read()
        return json.loads(t) if t else None


def text(problems: list[str]) -> str:
    return "\n".join(f"- {p}" for p in problems)


def webhook(url: str, problems: list[str], req=_req) -> None:
    req(url, "POST", {"text": f"{TITLE}:\n{text(problems)}"})


def issue(repo: str, token: str, problems: list[str], req=_req) -> str:
    api = f"https://api.github.com/repos/{repo}"
    body = text(problems)
    open_ = req(f"{api}/issues?state=open&labels={LABEL}&per_page=10", token=token) or []
    if not open_:
        r = req(f"{api}/issues", "POST", {"title": TITLE, "body": body, "labels": [LABEL]}, token=token)
        return f"opened #{r['number']}"
    n = open_[0]["number"]
    comments = req(f"{api}/issues/{n}/comments?per_page=100", token=token) or []
    last = comments[-1]["body"] if comments else open_[0].get("body", "")
    if last.strip() == body.strip():
        return f"unchanged #{n}"
    req(f"{api}/issues/{n}/comments", "POST", {"body": body}, token=token)
    return f"commented #{n}"


def send(problems: list[str], env=os.environ, req=_req) -> list[str]:
    """Alert through every configured channel: ALERT_WEBHOOK_URL, and ALERT_ISSUES=on with GITHUB_REPOSITORY and a token."""
    done = []
    if not problems:
        return done
    if env.get("ALERT_WEBHOOK_URL"):
        webhook(env["ALERT_WEBHOOK_URL"], problems, req)
        done.append("webhook")
    tok = env.get("GH_TOKEN") or env.get("GITHUB_TOKEN")
    if env.get("ALERT_ISSUES", "off") == "on" and env.get("GITHUB_REPOSITORY") and tok:
        done.append(issue(env["GITHUB_REPOSITORY"], tok, problems, req))
    return done
