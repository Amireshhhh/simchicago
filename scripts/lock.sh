#!/usr/bin/env bash
# Regenerate requirements.lock (Python 3.12, hashes) from pyproject.toml. Commit the result; CI installs exactly it.
set -euo pipefail
cd "$(dirname "$0")/.."
uv pip compile pyproject.toml --extra test --python-version 3.12 --generate-hashes -o requirements.lock
