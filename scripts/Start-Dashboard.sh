#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 1 ]]; then
  printf 'Usage: bash scripts/Start-Dashboard.sh CASE_DIR [dashboard options]\n' >&2
  exit 2
fi

case_dir=$(cd -- "$1" && pwd)
shift
repo_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
build_dir=$(cd -- "$repo_dir/.." && pwd)/kkudrok_GUI-build
cd -- "$repo_dir"

if [[ ! -d frontend/node_modules ]]; then
  printf 'Run pnpm --dir frontend install --frozen-lockfile from the repository root before starting the dashboard.\n' >&2
  exit 1
fi

pnpm --dir frontend build
cargo build --locked --manifest-path backend/ioc-worker/Cargo.toml
cargo build --locked --manifest-path backend/dashboard-api/Cargo.toml

exec "$build_dir/rust/debug/rrudrok-dashboard" \
  --case-dir "$case_dir" \
  --gui-dir "$build_dir/dist" \
  "$@"
