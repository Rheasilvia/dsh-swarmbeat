#!/usr/bin/env bash
set -euo pipefail

if [[ $# -eq 0 || $(($# % 2)) -ne 0 ]]; then
  echo "Usage: run-parallel.sh <name> <command> [<name> <command> ...]" >&2
  exit 2
fi

log_dir="$(mktemp -d)"
trap 'rm -rf "$log_dir"' EXIT

declare -a names=()
declare -a pids=()
declare -a logs=()
idx=0

while [[ $# -gt 0 ]]; do
  name="$1"
  cmd="$2"
  shift 2
  log="${log_dir}/${idx}.log"
  names+=("$name")
  logs+=("$log")
  bash -euo pipefail -c "$cmd" >"$log" 2>&1 &
  pids+=("$!")
  idx=$((idx + 1))
done

failed=0
for i in "${!pids[@]}"; do
  rc=0
  wait "${pids[$i]}" || rc=$?
  if [[ "$rc" -eq 0 ]]; then
    echo "::group::${names[$i]} (passed)"
    cat "${logs[$i]}"
    echo "::endgroup::"
  else
    echo "::error::${names[$i]} failed (exit ${rc})"
    cat "${logs[$i]}"
    failed=1
  fi
done

exit "$failed"
