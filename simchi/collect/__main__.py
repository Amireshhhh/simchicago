"""CLI of simchi.collect (see the package docstring)."""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import traceback
from datetime import datetime, timedelta, timezone

from . import alert, jobs, watch
from .storage import open_storage


def _store(a):
    url = a.storage or os.environ.get("COLLECT_STORAGE")
    if not url:
        raise SystemExit("set --storage or COLLECT_STORAGE (a directory, file:///dir or s3://bucket/prefix)")
    return open_storage(url)


def _guarded(name, fn, env=os.environ):
    try:
        r = fn()
        print(json.dumps({"job": name, "ok": True, "result": r}, default=str), flush=True)
        return True
    except Exception as e:
        traceback.print_exc()
        sent = alert.send([f"{name}: {type(e).__name__}: {e}"], env)
        print(json.dumps({"job": name, "ok": False, "alerted": sent}), flush=True)
        return False


def daemon(store, poll_every_s: int = 300, archive_at=(7, 37), clock=lambda: datetime.now(timezone.utc), sleep=time.sleep,
           max_loops: int | None = None, env=os.environ, poll_fn=None, archive_fn=None):
    """Poll every poll_every_s seconds (never sooner after the previous start) and archive once a day at archive_at UTC."""
    if env.get("COLLECT_ENABLE") != "1":
        raise SystemExit("COLLECT_ENABLE is not 1: refusing to poll (live.yml may be polling with the same CTA keys; see docs/HOSTING.md)")
    poll_fn = poll_fn or (lambda: jobs.poll(store))
    archive_fn = archive_fn or (lambda: jobs.archive(store, raw=env.get("ARCHIVE_RAW", "off") == "on"))
    last_archive_day, loops = None, 0
    while max_loops is None or loops < max_loops:
        start = clock()
        _guarded("poll", poll_fn, env)
        now = clock()
        if (now.hour, now.minute) >= archive_at and last_archive_day != now.date():
            last_archive_day = now.date()
            _guarded("archive", archive_fn, env)
        loops += 1
        wait = (start + timedelta(seconds=poll_every_s) - clock()).total_seconds()
        if wait > 0:
            sleep(wait)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="python -m simchi.collect")
    sub = ap.add_subparsers(dest="cmd", required=True)
    for n in ("poll", "archive", "daemon"):
        p = sub.add_parser(n)
        p.add_argument("--storage")
    sub.choices["poll"].add_argument("--polls", type=int, default=5)
    sub.choices["poll"].add_argument("--interval", type=float, default=60)
    sub.choices["archive"].add_argument("--days", type=int, default=13)
    b = sub.add_parser("backup")
    b.add_argument("--from", dest="src", required=True)
    b.add_argument("--to", dest="dst", required=True)
    b.add_argument("--prefix", default="")
    ls = sub.add_parser("ls", help="list stored object names under a prefix")
    ls.add_argument("--storage")
    ls.add_argument("--prefix", default="")
    w = sub.add_parser("watch")
    w.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY"))
    a = ap.parse_args(argv)
    if a.cmd == "poll":
        return 0 if _guarded("poll", lambda: jobs.poll(_store(a), a.polls, a.interval)) else 1
    if a.cmd == "archive":
        st = _store(a)
        return 0 if _guarded("archive", lambda: jobs.archive(st, days=a.days, raw=os.environ.get("ARCHIVE_RAW", "off") == "on")) else 1
    if a.cmd == "daemon":
        daemon(_store(a))
        return 0
    if a.cmd == "backup":
        r = jobs.backup(open_storage(a.src), open_storage(a.dst), a.prefix)
        print(json.dumps({k: (len(v) if isinstance(v, list) else v) for k, v in r.items()}))
        if r["checksum_mismatch"]:
            alert.send([f"backup: sha256 mismatch after copy: {', '.join(r['checksum_mismatch'][:20])}"])
            return 1
        return 0
    if a.cmd == "ls":
        print("\n".join(_store(a).list(a.prefix)))
        return 0
    if a.cmd == "watch":
        if not a.repo:
            raise SystemExit("--repo or GITHUB_REPOSITORY required")
        tok = os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN")
        problems = watch.check(*watch.fetch(a.repo, tok), now=watch.now_utc())
        print("\n".join(problems) or "collection healthy")
        sent = alert.send(problems)
        if problems:
            print("alerted:", sent or "no channel configured (set ALERT_WEBHOOK_URL and/or ALERT_ISSUES=on)")
        return 1 if watch.actionable(problems) else 0
    return 2


if __name__ == "__main__":
    sys.exit(main())
