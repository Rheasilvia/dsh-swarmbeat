set -eu
patch="${TRANSFER_DIR:-/tmp}/workspace.patch"
out=${GRADE_DIR:-/logs/verifier}
reject() {
  printf '{"%s":false}\n' "$1" > "$out/checks.json"
  printf '0\n' > "$out/reward.txt"
  exit 0
}
test -f "$patch" || reject transfer
git update-index --refresh
if test -s "$patch"; then
  git apply --index --binary "$patch" 2>/dev/null || reject transfer
fi
git diff --cached --quiet -- . ':!verdict.json' || reject scope
exec node "$(dirname "$0")/grade.ts"
