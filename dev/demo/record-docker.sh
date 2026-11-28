#!/bin/sh
# Re-records the README demo in the canonical container:
#
#   dev/demo/record-docker.sh [record.mjs options]
#
# Output goes to dev/demo/out (demo.gif, frames, logs). Set UNIGD to a unigd
# source checkout to build against it; by default ../unigd next to this
# repository is used if it exists, else unigd from GitHub.
set -eu
# Absolute host path for docker; Git Bash maps some paths (its /tmp) to
# places docker can not see, pwd -W gives the Windows path.
abs() { (cd "$1" && { pwd -W 2>/dev/null || pwd; }); }
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
if [ -n "${UNIGD:-}" ] && [ ! -d "$UNIGD" ]; then
  echo "UNIGD=$UNIGD is not a directory" >&2
  exit 2
fi
unigd=${UNIGD:-$repo/../unigd}

docker build -t httpgd-demo "$here"
mkdir -p "$here/out"
set -- -v "$(abs "$repo"):/src/httpgd:ro" -v "$(abs "$here/out"):/out" httpgd-demo "$@"
[ -d "$unigd" ] && set -- -v "$(abs "$unigd"):/src/unigd:ro" "$@"
# Output files belong to the caller on Linux hosts.
[ "$(uname -s)" = Linux ] && set -- --user "$(id -u):$(id -g)" "$@"
# Git Bash on Windows would rewrite the container paths.
MSYS_NO_PATHCONV=1 exec docker run --rm --init --shm-size=1g "$@"
