set -eu
if [ ! -f /.dockerenv ]; then
  echo 'Run the Harbor driver inside the task container' >&2
  exit 1
fi
export DSH_PERMISSION_MODE=danger-full-access
exec dsh custom --patch /tmp/driver.yml
