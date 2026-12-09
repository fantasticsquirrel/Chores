#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
UV_VERSION="0.11.16"
EXCLUDE_NEWER="2026-12-09T00:00:00Z"
MODE="generate"

if [[ "${1:-}" == "--check" && "$#" -eq 1 ]]; then
  MODE="check"
elif [[ "$#" -ne 0 ]]; then
  printf 'Usage: %s [--check]\n' "$0" >&2
  exit 2
fi

uv_version_output="$(uv --version 2>/dev/null || true)"
if [[ "$uv_version_output" != "uv $UV_VERSION" && "$uv_version_output" != "uv $UV_VERSION ("* ]]; then
  printf 'Expected uv %s, found %s.\n' "$UV_VERSION" "${uv_version_output:-no uv executable}" >&2
  exit 1
fi

tmp_dir="$(mktemp -d)"
cleanup() {
  rm -rf "$tmp_dir"
}
trap cleanup EXIT

compile_args=(
  --no-config
  --python 3.11
  --python-platform x86_64-unknown-linux-gnu
  --default-index https://pypi.org/simple
  --generate-hashes
  --no-header
  --no-annotate
  --exclude-newer "$EXCLUDE_NEWER"
)

# --no-build is intentionally omitted: http-ece is selected from a source-only release.
uv pip compile "${compile_args[@]}" \
  --output-file "$tmp_dir/requirements-runtime.txt" \
  "$ROOT_DIR/backend/pyproject.toml"

printf 'setuptools\nwheel\n' >"$tmp_dir/requirements-build.in"
uv pip compile "${compile_args[@]}" \
  --output-file "$tmp_dir/requirements-build.txt" \
  "$tmp_dir/requirements-build.in"

if [[ "$MODE" == "check" ]]; then
  status=0
  diff -u "$ROOT_DIR/backend/requirements-runtime.txt" "$tmp_dir/requirements-runtime.txt" || status=1
  diff -u "$ROOT_DIR/backend/requirements-build.txt" "$tmp_dir/requirements-build.txt" || status=1
  exit "$status"
fi

cp "$tmp_dir/requirements-runtime.txt" "$ROOT_DIR/backend/requirements-runtime.txt"
cp "$tmp_dir/requirements-build.txt" "$ROOT_DIR/backend/requirements-build.txt"
