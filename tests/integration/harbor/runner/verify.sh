set -eu
transfer=${TRANSFER_DIR:-/tmp}
tests=$(dirname "$0")
patch="$transfer/workspace.patch"
reject() {
  output=${GRADE_DIR:-/logs/verifier}
  printf '{"%s":false}\n' "$1" > "$output/checks.json"
  printf '0\n' > "$output/reward.txt"
  exit 0
}
test -f "$patch"
git update-index --refresh
if test -s "$patch"; then
  git apply --index --binary "$patch"
fi
if git ls-files --stage | grep -qv '^100'; then
  reject regular_files
fi
while IFS= read -r path; do
  git --literal-pathspecs diff --quiet --cached -- "$path" || reject forbidden_paths
done < "$tests/forbidden"
exec sh "$tests/check.sh"
