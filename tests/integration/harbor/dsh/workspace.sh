set -eu
transfer=${TRANSFER_DIR:-/tmp}
case "$1" in
  init)
    git init -q
    git add --force --all
    git -c user.name=Harbor -c user.email=harbor@localhost commit -qm baseline --allow-empty
    cp -R .git "$HOME/baseline.git"
    ;;
  export)
    export GIT_DIR="$HOME/baseline.git" GIT_WORK_TREE="$PWD"
    git add --force --all
    mkdir -p "$transfer/reports"
    while IFS= read -r report; do
      if test -f "$report" && ! test -L "$report"; then
        cp "./$report" "$transfer/reports/$report"
      fi
    done < "$(dirname "$0")/reports"
    git diff --cached --binary --full-index --no-renames --no-ext-diff HEAD > "$transfer/workspace.patch"
    ;;
  *) exit 2 ;;
esac
