#!/bin/sh
# Takes the editor screenshots in the gallery container:
#
#   dev/demo/gallery/shoot-docker.sh [shoot.mjs options]
#
# Output goes to dev/demo/gallery/out, or to $OUT if set. Set UNIGD to a
# unigd source checkout to build against it; by default ../unigd next to
# this repository is used if it exists, else unigd from GitHub. The
# container uses no host ports. Images and container are linux/amd64, also
# on arm64 hosts (emulated there): the editors are x64 builds.
set -eu
# Absolute host path for docker; Git Bash maps some paths (its /tmp) to
# places docker can not see, pwd -W gives the Windows path.
abs() { (cd "$1" && { pwd -W 2>/dev/null || pwd; }); }
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../../.." && pwd)
if [ -n "${UNIGD:-}" ] && [ ! -d "$UNIGD" ]; then
  echo "UNIGD=$UNIGD is not a directory" >&2
  exit 2
fi
unigd=${UNIGD:-$repo/../unigd}
out=${OUT:-$here/out}

platform=linux/amd64
# A tag of its own, so an arm64 host keeps its native demo image.
docker build --platform "$platform" -t httpgd-demo:amd64 "$(abs "$here/..")"
docker build --platform "$platform" --build-arg BASE=httpgd-demo:amd64 -t httpgd-gallery "$(abs "$here")"
mkdir -p "$out"
# The container runs as its own user (uid 1000).
[ "$(uname -s)" = Linux ] && chmod a+rwx "$out"
set -- -v "$(abs "$repo"):/src/httpgd:ro" -v "$(abs "$out"):/out" httpgd-gallery "$@"
[ -d "$unigd" ] && set -- -v "$(abs "$unigd"):/src/unigd:ro" "$@"
# Git Bash on Windows would rewrite the container paths.
MSYS_NO_PATHCONV=1 exec docker run --platform "$platform" --rm --init --shm-size=2g "$@"
