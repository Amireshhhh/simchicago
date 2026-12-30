"""The workflows must match the request budget in docs/CTA_TERMS.md and must not race."""

import re
from pathlib import Path

from simchi.transit import live

WF = Path(__file__).resolve().parent.parent / ".github" / "workflows"


def test_live_schedule_and_polling_match_the_budget():
    y = (WF / "live.yml").read_text()
    cron = re.search(r'cron:\s*"([^"]+)"', y).group(1)
    assert cron.split()[1] == "*" and cron.split()[0].isdigit()      # hourly restarter: <= 24 runs/day
    assert "--polls 5 --interval 60" in y
    # the run-to-run chain waits until 5 minutes after the run started and never forks
    assert "wait=$(( 300 - elapsed ))" in y and "not chaining" in y and "vars.LIVE_CHAIN != 'off'" in y
    runs = 288 + 24
    assert live.REQUEST_CAP == {"bus": 100, "train": 45}
    # worst case at the cap stays under 50% of the documented limits (100,000 bus; 50,000 train)
    assert runs * live.REQUEST_CAP["bus"] <= 0.5 * 100_000
    assert runs * live.REQUEST_CAP["train"] <= 0.5 * 50_000
    assert 5 * 13 <= live.REQUEST_CAP["bus"] and 5 * 8 <= live.REQUEST_CAP["train"]          # a normal run fits under the cap
    assert runs * 5 * 13 <= 0.5 * 100_000 and runs * 5 * 8 <= 0.5 * 50_000


def test_builds_and_polls_do_not_cancel_each_other():
    """Each workflow queues only behind itself; only the deploy jobs share a group."""
    groups = {}
    for name in ("live.yml", "pages.yml"):
        y = (WF / name).read_text()
        top = re.search(r"^concurrency:\s*\n\s*group: ([\w-]+)\s*\n\s*cancel-in-progress: false", y, re.M)
        assert top, name
        groups[name] = top.group(1)
        assert re.search(r"  deploy:\n(?:    .*\n)*?    concurrency:\n      group: pages-deploy\n      cancel-in-progress: false", y), name
    assert groups["live.yml"] != groups["pages.yml"]


def test_keys_only_from_secrets_and_never_echoed():
    y = (WF / "live.yml").read_text()
    assert "secrets.CTA_BUS_KEY" in y and "secrets.CTA_TRAIN_KEY" in y
    for line in y.splitlines():
        if "echo" in line and ("CTA_BUS_KEY" in line or "CTA_TRAIN_KEY" in line):
            assert "::add-mask::" in line, line
    assert "retention-days: 14" in y


def test_pages_workflow_never_sees_cta_keys():
    y = (WF / "pages.yml").read_text()
    assert "CTA_BUS_KEY" not in y and "CTA_TRAIN_KEY" not in y and "{{ secrets." not in y


def test_archive_workflow_is_append_only_and_makes_no_cta_requests():
    text = (WF / "archive.yml").read_text()
    code = "\n".join(line.split("#")[0] for line in text.splitlines())          # commands, without comments
    assert "CTA_BUS_KEY" not in text and "CTA_TRAIN_KEY" not in text and "ctabustracker" not in text and "lapi.transitchicago" not in text
    assert "--clobber" not in code and "gh release upload" in code
    assert 'tag="history-$y"' in text
    assert "contents: write" in text


def test_raw_positions_are_published_only_with_the_owners_switch():
    code = "\n".join(line.split("#")[0] for line in (WF / "archive.yml").read_text().splitlines())
    calls = [line.strip() for line in code.splitlines() if line.strip().startswith(("upload_new", 'if [ "${ARCHIVE_RAW'))]
    assert any("stats2-" in c and "traversals-" in c and "train_station_headways2-" in c and "vehicles-" not in c for c in calls)
    raw = [c for c in calls if "vehicles-" in c]
    assert raw and all(c.startswith('if [ "${ARCHIVE_RAW:-off}" = "on" ]') for c in raw)
    # the only direct upload is inside the helper, which skips names that already exist
    direct = [line for line in code.splitlines() if "gh release upload" in line]
    assert len(direct) == 1 and "grep -qx" in direct[0]


def test_archive_never_uploads_a_partial_day_and_throttles():
    text = (WF / "archive.yml").read_text()
    i_skip = text.index('if [ "$incomplete" -eq 1 ]; then echo "SKIPPED')
    i_upload = text.index('upload_new "$tag"')
    assert i_skip < i_upload and "incomplete=1" in text and "gh api rate_limit" in text



def test_archive_reads_failed_live_runs_too(tmp_path):
    """A live.yml run saves its vehicles artifact before the publish step; a run whose publish failed still
    holds that day's polls. The archive lists success and failure runs, each id once (12-09 to 12-30 every run
    failed at the publish step and a success-only list archived nothing)."""
    import os
    import re
    import subprocess
    text = (WF / "archive.yml").read_text()
    block = re.search(r"\n\s*(ids=\$\( \{.*?\| sort -un\))", text, re.S).group(1)
    fake = tmp_path / "gh"
    fake.write_text('#!/bin/sh\ncase "$*" in *"-s success"*) printf "10\\n12\\n";; *"-s failure"*) printf "11\\n12\\n";; esac\n')
    fake.chmod(0o755)
    out = subprocess.run(["bash", "-c", f'{block}\necho $ids'], capture_output=True, text=True, check=True,
                         env={**os.environ, "PATH": f"{tmp_path}:{os.environ['PATH']}", "GITHUB_REPOSITORY": "o/r", "prev": "a", "next": "b"})
    assert out.stdout.split() == ["10", "11", "12"]
    assert "for id in $ids; do" in text

def _size_check_script():
    import yaml
    wf = yaml.safe_load((WF / "terminal-data.yml").read_text())
    return next(s["run"] for s in wf["jobs"]["build"]["steps"] if s.get("name", "").startswith("Size check"))


def test_size_check_ignores_the_clone_git_store_but_catches_big_data(tmp_path):
    import os
    import subprocess
    script = _size_check_script()
    env = {**os.environ, "MAX_FILE_MB": "95", "RUNNER_TEMP": str(tmp_path / "rt")}
    (tmp_path / "rt" / "out" / "terminal").mkdir(parents=True)
    (tmp_path / "pub" / "basemap" / "20261207").mkdir(parents=True)
    pack = tmp_path / "pub" / ".git" / "objects" / "pack" / "pack-x.pack"
    pack.parent.mkdir(parents=True)
    with open(pack, "wb") as f:   # sparse 100 MB file: what the terminal-data clone held on 2026-12-08
        f.truncate(100 * 2**20)
    ok = subprocess.run(["bash", "-c", script], cwd=tmp_path, env=env, capture_output=True, text=True)
    assert ok.returncode == 0, ok.stdout + ok.stderr
    big = tmp_path / "pub" / "basemap" / "20261207" / "chi.pmtiles"
    with open(big, "wb") as f:
        f.truncate(100 * 2**20)
    bad = subprocess.run(["bash", "-c", script], cwd=tmp_path, env=env, capture_output=True, text=True)
    assert bad.returncode == 1 and "chi.pmtiles" in bad.stdout and "pack-x.pack" not in bad.stdout
