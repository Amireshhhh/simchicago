"""simchi.collect: append-only storage, poll/archive/backup jobs, health checks, alerts, daemon schedule, workflows."""
import gzip
import hashlib
import io
import json
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pytest

from simchi.collect import alert, jobs, watch
from simchi.collect import __main__ as cli
from simchi.collect.storage import LocalStorage, S3Storage, open_storage

ROOT = Path(__file__).resolve().parents[1]
WF = ROOT / ".github" / "workflows"


def _f(tmp, name, data=b"x"):
    p = tmp / name
    p.write_bytes(data)
    return p


def test_local_storage_never_replaces(tmp_path):
    s = LocalStorage(tmp_path / "store")
    assert s.put_new("a/b.csv.gz", _f(tmp_path, "one", b"1"))
    assert not s.put_new("a/b.csv.gz", _f(tmp_path, "two", b"2"))
    assert (tmp_path / "store/a/b.csv.gz").read_bytes() == b"1"
    assert s.list() == ["a/b.csv.gz"] and s.list("a/") == ["a/b.csv.gz"] and s.list("z") == []
    assert s.get("a/b.csv.gz", tmp_path / "out/c").read_bytes() == b"1"
    for bad in ["../x", "a/../../x", "", "/"]:
        with pytest.raises(ValueError):
            s.put_new(bad, _f(tmp_path, "three"))


def test_open_storage_forms(tmp_path):
    assert isinstance(open_storage(str(tmp_path)), LocalStorage)
    assert open_storage(f"file://{tmp_path}").root == tmp_path


class FakeS3:
    class Err(Exception):
        def __init__(self, code):
            self.response = {"Error": {"Code": code}}

    def __init__(self):
        self.o = {}

    def head_object(self, Bucket, Key):
        if (Bucket, Key) not in self.o:
            raise self.Err("404")

    def put_object(self, Bucket, Key, Body, IfNoneMatch=None, ChecksumSHA256=None):
        if IfNoneMatch == "*" and (Bucket, Key) in self.o:
            raise self.Err("PreconditionFailed")
        import base64
        assert base64.b64decode(ChecksumSHA256) == hashlib.sha256(Body).digest()
        self.o[(Bucket, Key)] = Body

    def list_objects_v2(self, Bucket, Prefix, ContinuationToken=None):
        keys = sorted(k for b, k in self.o if b == Bucket and k.startswith(Prefix))
        start = int(ContinuationToken or 0)
        page = keys[start:start + 2]
        r = {"Contents": [{"Key": k} for k in page], "IsTruncated": start + 2 < len(keys)}
        if r["IsTruncated"]:
            r["NextContinuationToken"] = str(start + 2)
        return r

    def download_file(self, Bucket, Key, Filename):
        Path(Filename).write_bytes(self.o[(Bucket, Key)])


def test_s3_storage_append_only_and_paginated(tmp_path):
    c = FakeS3()
    s = S3Storage("b", "pre/fix", client=c)
    for i in range(5):
        assert s.put_new(f"runs/{i}.gz", _f(tmp_path, f"f{i}", bytes([i])))
    assert not s.put_new("runs/0.gz", _f(tmp_path, "g", b"new"))
    assert c.o[("b", "pre/fix/runs/0.gz")] == bytes([0])
    assert s.list("runs/") == [f"runs/{i}.gz" for i in range(5)]
    assert s.get("runs/3.gz", tmp_path / "d").read_bytes() == bytes([3])
    # the conditional write refuses even when exists() raced
    s.exists = lambda n: False
    assert not s.put_new("runs/1.gz", _f(tmp_path, "h", b"new"))


def test_poll_stores_one_run(tmp_path):
    def runner(argv):
        out = Path(argv[argv.index("--out") + 1])
        with gzip.open(out / "history.csv.gz", "wt") as fh:
            fh.write("poll_utc\n")
        (out / "requests.json").write_text("{}")
        assert argv[:4] == ["--polls", "5", "--interval", "60"]
    s = LocalStorage(tmp_path)
    now = datetime(2026, 12, 8, 1, 2, 3, tzinfo=timezone.utc)
    assert jobs.poll(s, now=now, runner=runner) == ["runs/2026-12-08/010203Z/history.csv.gz", "runs/2026-12-08/010203Z/requests.json"]
    with pytest.raises(RuntimeError):
        jobs.poll(s, now=now + timedelta(minutes=5), runner=lambda argv: None)


def test_archive_builds_missing_dates_only_and_never_replaces(tmp_path):
    s = LocalStorage(tmp_path / "s")
    hist = _f(tmp_path, "h.csv.gz", gzip.compress(b"poll_utc\n1\n"))
    for d in ["2026-12-04", "2026-12-05", "2026-12-06"]:
        s.put_new(f"runs/{d}/000000Z/history.csv.gz", hist)
    s.put_new("history-2026/stats2-2026-12-05.csv.gz", _f(tmp_path, "old", b"old"))
    s.put_new("history-2026/train_station_headways2-2026-12-05.csv.gz", _f(tmp_path, "old2", b"old"))
    built = []

    def builder(argv):
        d, out, art = argv[argv.index("--date") + 1], Path(argv[argv.index("--out") + 1]), Path(argv[argv.index("--artifacts") + 1])
        built.append((d, len(list(art.glob("*/history.csv.gz")))))
        for n in ["vehicles", "stats2", "traversals", "train_station_headways2"]:
            (out / f"{n}-{d}.csv.gz").write_bytes(gzip.compress(b"h\nrow\n"))
    feeds = []
    r = jobs.archive(s, today=date(2026, 12, 7), days=3, builder=builder, fetch_feed=lambda p: feeds.append(p))
    assert [b[0] for b in built] == ["2026-12-04", "2026-12-06"] and len(feeds) == 1
    assert dict(built)["2026-12-04"] == 2                 # runs of D-1..D+1 that exist (12-04, 12-05)
    assert s.get("history-2026/stats2-2026-12-05.csv.gz", tmp_path / "chk").read_bytes() == b"old"
    assert not any("vehicles-" in n for n in s.list("history-"))          # raw only with raw=True
    assert [x[0] for x in r["archived"]] == ["2026-12-04", "2026-12-06"]


def test_backup_copies_missing_only(tmp_path):
    a, b = LocalStorage(tmp_path / "a"), LocalStorage(tmp_path / "b")
    a.put_new("x/1", _f(tmp_path, "1", b"one"))
    a.put_new("x/2", _f(tmp_path, "2", b"two"))
    b.put_new("x/2", _f(tmp_path, "3", b"different"))
    r = jobs.backup(a, b)
    assert r["copied"] == ["x/1"] and r["already_present"] == 1 and r["checksum_mismatch"] == []
    assert b.get("x/2", tmp_path / "o").read_bytes() == b"different"           # never replaced


def _run(t, concl="success", status="completed"):
    return {"run_started_at": t, "conclusion": concl, "status": status, "html_url": "u"}


def test_watch_check():
    now = datetime(2026, 12, 8, 12, 0, tzinfo=timezone.utc)
    live = [_run("2026-12-08T11:30:00Z"), _run("2026-12-08T11:50:00Z", "failure")]
    names = [f"stats2-2026-11-{d:02d}.csv.gz" for d in range(13, 31) if d != 20] + ["stats2-2026-12-01.csv.gz", "stats2-2026-12-03.csv.gz",
                                                                                  "traversals-2026-12-02.csv.gz"]
    p = watch.check(live, [_run("2026-12-08T07:37:00Z"), _run("2026-12-08T08:00:00Z", "cancelled")], names, now)
    # no live problem (success 30 min ago), the cancelled archive run is ignored; dates up to now - 2 days must exist
    assert [x.split(" missing")[0] for x in p] == ["coverage: stats2-2026-11-20", "coverage: stats2-2026-12-02", "coverage: stats2-2026-12-04",
                                                   "coverage: stats2-2026-12-05", "coverage: stats2-2026-12-06"]
    assert p[0].endswith("(18 days old) LOST: its run artifacts expired at 14 days") and "URGENT" not in p[1]
    assert "2026-12-07" not in " ".join(p)                                             # inside the 2-day lag
    p = watch.check([_run("2026-12-08T09:00:00Z")], [_run("2026-12-08T07:37:00Z", "failure")], [], now)
    assert p[0].startswith("live: no successful live.yml run in the last 2 h (last success: 2026-12-08 09:00 UTC)")
    assert p[1].startswith("archive: latest archive.yml run failed")



def test_watch_marks_expired_dates_lost_and_fails_only_on_fixable_problems(monkeypatch, capsys):
    now = datetime(2026, 12, 30, 12, 0, tzinfo=timezone.utc)
    names = [f"stats2-2026-12-0{d}.csv.gz" for d in range(1, 9)]              # archived up to 12-08, as on 2026-12-30
    p = watch.check([_run("2026-12-30T11:55:00Z")], [_run("2026-12-30T07:37:00Z")], names, now)
    by = {x.split(" missing")[0][len("coverage: stats2-"):]: x for x in p}
    assert sorted(by) == [f"2026-12-{d:02d}" for d in range(9, 29)]
    assert by["2026-12-15"].endswith("(15 days old) LOST: its run artifacts expired at 14 days")
    assert by["2026-12-16"].endswith("(14 days old) URGENT: run artifacts expire at 14 days")
    assert "URGENT" not in by["2026-12-21"] and "LOST" not in by["2026-12-21"]
    assert watch.actionable(p) == [by[f"2026-12-{d:02d}"] for d in range(16, 29)]
    # the CLI exits 1 while something can be fixed, 0 when only lost dates remain
    fetched = {"v": ([_run("2026-12-30T11:55:00Z")], [_run("2026-12-30T07:37:00Z")], names)}
    monkeypatch.setattr(watch, "fetch", lambda repo, tok: fetched["v"])
    monkeypatch.setattr(watch, "now_utc", lambda: now)
    monkeypatch.setattr(alert, "send", lambda problems: [])
    assert cli.main(["watch", "--repo", "o/r"]) == 1
    fetched["v"] = (fetched["v"][0], fetched["v"][1], names + [f"stats2-2026-12-{d:02d}.csv.gz" for d in range(16, 29)])
    assert cli.main(["watch", "--repo", "o/r"]) == 0
    assert "LOST" in capsys.readouterr().out

def test_alert_issue_opens_once_then_comments_only_on_change():
    calls, state = [], {"issues": [], "comments": []}

    def req(url, method="GET", body=None, token=None):
        calls.append((method, url, body))
        if method == "GET" and "/issues?" in url:
            return state["issues"]
        if method == "GET" and url.endswith("comments?per_page=100"):
            return state["comments"]
        if method == "POST" and url.endswith("/issues"):
            state["issues"] = [{"number": 9, "body": body["body"]}]
            return {"number": 9}
        if method == "POST" and url.endswith("/comments"):
            state["comments"].append({"body": body["body"]})
    assert alert.issue("o/r", "t", ["a"], req) == "opened #9"
    assert alert.issue("o/r", "t", ["a"], req) == "unchanged #9"
    assert alert.issue("o/r", "t", ["a", "b"], req) == "commented #9"
    assert alert.issue("o/r", "t", ["a", "b"], req) == "unchanged #9"
    sent = []
    assert alert.send(["p"], {"ALERT_WEBHOOK_URL": "https://hook"}, lambda *a, **k: sent.append(a)) == ["webhook"]
    assert sent[0][0] == "https://hook" and "p" in sent[0][2]["text"]
    assert alert.send(["p"], {}, req) == [] and alert.send([], {"ALERT_WEBHOOK_URL": "h"}, req) == []


def test_daemon_refuses_without_enable_and_keeps_schedule(tmp_path):
    with pytest.raises(SystemExit):
        cli.daemon(LocalStorage(tmp_path), env={})
    t = [datetime(2026, 12, 8, 7, 30, tzinfo=timezone.utc)]
    polls, archives, sleeps = [], [], []

    def clock():
        return t[0]

    def sleep(s):
        sleeps.append(s)
        t[0] += timedelta(seconds=s)

    def poll():
        polls.append(t[0])
        t[0] += timedelta(seconds=250)            # a run takes 250 s
        if len(polls) == 3:
            raise RuntimeError("CTA down")
    cli.daemon(LocalStorage(tmp_path), clock=clock, sleep=sleep, max_loops=5, env={"COLLECT_ENABLE": "1"},
               poll_fn=poll, archive_fn=lambda: archives.append(t[0]))
    assert [(b - a).total_seconds() for a, b in zip(polls, polls[1:])] == [300] * 4    # starts 5 min apart, failure included
    assert len(archives) == 1 and (archives[0].hour, archives[0].minute) >= (7, 37)


def test_collection_workflows_unchanged():
    """live.yml and archive.yml must keep running unchanged until the owner moves hosting. live.yml: bytes as on main
    at bb47ea0. archive.yml: changed once, on the owner's request of 2026-12-30 to fix the failing runs, so that it
    saves again (it also reads live.yml runs whose publish step failed after their artifact was kept, and the W3 job
    retries Overpass); still append-only (test_workflows.py)."""
    h = lambda n: hashlib.sha256((WF / n).read_bytes()).hexdigest()
    assert h("live.yml") == "255c3ca49c49f332eb96ea50a9c3bf419556c94182532581487dde460773aa3e"
    assert h("archive.yml") == "0be52519845fab6905f3c6d1b09cb32025076c0b75d20e241ae05c35afde4e5f"


def test_watch_and_backup_workflows_cannot_change_collected_data():
    for n in ("collect-watch.yml", "backup.yml"):
        y = (WF / n).read_text()
        for bad in ("contents: write", "gh release upload", "gh release delete", "--clobber", "delete-artifact", "gh api -X DELETE",
                    "CTA_BUS_KEY", "CTA_TRAIN_KEY", "actions: write"):
            assert bad not in y, (n, bad)
    b = (WF / "backup.yml").read_text()
    assert "if: vars.BACKUP_URL != ''" in b and "-ge 500" in b and "archive.yml is running" in b


def test_storage_module_has_no_delete():
    src = (ROOT / "simchi/collect/storage.py").read_text() + (ROOT / "simchi/collect/jobs.py").read_text()
    for bad in ("delete_object", "rmtree", "os.remove", ".unlink(", "IfNoneMatch=None"):
        assert bad not in src.replace("tmp.unlink()", ""), bad
