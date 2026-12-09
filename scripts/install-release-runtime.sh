#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

python - <<'PY'
import platform
import sys

if sys.prefix == sys.base_prefix:
    raise SystemExit("Run this installer inside a fresh virtual environment.")
if platform.python_implementation() != "CPython" or sys.version_info[:2] not in {(3, 11), (3, 12)}:
    raise SystemExit("Release runtime installation requires CPython 3.11 or 3.12.")
if platform.system() != "Linux" or platform.machine() != "x86_64":
    raise SystemExit("Release runtime installation requires Linux x86_64.")
PY

python -m pip install \
  --require-hashes \
  --no-deps \
  --only-binary=:all: \
  -r "$ROOT_DIR/backend/requirements-build.txt"

python -m pip install \
  --require-hashes \
  --no-deps \
  --no-build-isolation \
  --only-binary=:all: \
  --no-binary=http-ece \
  -r "$ROOT_DIR/backend/requirements-runtime.txt"

python -m pip check
