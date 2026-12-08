"""requirements.lock pins (with hashes) every dependency declared in pyproject.toml, and CI installs from it."""
import re
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def _name(spec: str) -> str:
    return re.split(r"[<>=!~\[; ]", spec, maxsplit=1)[0].lower().replace("_", "-")


def _locked() -> dict:
    out = {}
    for line in (ROOT / "requirements.lock").read_text().splitlines():
        m = re.match(r"^([A-Za-z0-9_.\-]+)(\[[^\]]*\])?==([^\s\\]+)", line)
        if m:
            out[m.group(1).lower().replace("_", "-")] = m.group(3)
    return out


def test_every_declared_dependency_is_pinned_exactly():
    proj = tomllib.loads((ROOT / "pyproject.toml").read_text())["project"]
    declared = [*proj["dependencies"], *proj.get("optional-dependencies", {}).get("test", [])]
    locked = _locked()
    missing = [d for d in declared if _name(d) not in locked]
    assert not missing, f"not in requirements.lock: {missing} (run scripts/lock.sh)"


def test_every_pin_carries_a_hash():
    text = (ROOT / "requirements.lock").read_text()
    blocks = re.split(r"\n(?=[A-Za-z0-9_.\-]+(?:\[[^\]]*\])?==)", text)
    pins = [b for b in blocks if re.match(r"[A-Za-z0-9_.\-]+(?:\[[^\]]*\])?==", b)]
    assert pins and all("--hash=sha256:" in b for b in pins)


def test_pages_ci_installs_from_the_lock_and_uses_npm_ci():
    wf = (ROOT / ".github/workflows/pages.yml").read_text()
    assert "--require-hashes -r requirements.lock" in wf
    assert "npm ci" in wf and "npm install" not in wf


def test_branch_ci_uses_the_same_locks():
    wf = (ROOT / ".github/workflows/ci.yml").read_text()
    assert "--require-hashes -r requirements.lock" in wf and "npm ci" in wf and "npm install" not in wf
    assert "branches-ignore: [main]" in wf and "secrets." not in wf and "contents: read" in wf


def test_terminal_data_workflow_is_append_only_and_never_main():
    wf = (ROOT / ".github/workflows/terminal-data.yml").read_text()
    assert "--require-hashes -r requirements.lock" in wf
    assert "git push origin terminal-data" in wf
    for bad in ("--force", " -f ", "push origin main", "branches: [main]", "reset --hard", "filter-branch"):
        assert bad not in wf, bad
    assert "secrets.SOCRATA_APP_TOKEN" in wf and wf.count("SOCRATA_APP_TOKEN: ${{") == 1   # build step only
    assert 'if [ -d "$d" ]; then' in wf      # a basemap date directory, once written, is kept
