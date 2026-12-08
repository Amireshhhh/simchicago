#!/usr/bin/env bash
# One-command install with the exact versions CI uses (requirements.lock, Python 3.12; npm ci from package-lock.json).
# Usage: scripts/install.sh            (creates .venv with Python 3.12 via uv if available, else uses python3.12)
set -euo pipefail
cd "$(dirname "$0")/.."
if command -v uv >/dev/null 2>&1; then
  uv venv -q -p 3.12 .venv
  uv pip install -q --python .venv/bin/python --require-hashes -r requirements.lock
  uv pip install -q --python .venv/bin/python --no-deps -e .
else
  python3.12 -m venv .venv
  .venv/bin/python -m pip install -q --require-hashes -r requirements.lock
  .venv/bin/python -m pip install -q --no-deps -e .
fi
(cd viewer && npm ci --ignore-scripts)
echo "installed: activate with 'source .venv/bin/activate'; test with 'python -m pytest' and 'cd viewer && npm test'"
