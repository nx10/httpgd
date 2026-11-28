#!/bin/sh
# Container entry point: installs unigd and httpgd from /src, then records
# into /out. Arguments go to record.mjs.
#
# /src/httpgd (this repository) is required. /src/unigd is optional; without
# it unigd is installed from GitHub (nx10/unigd).
set -eu
export HOME=/tmp/home
lib=/tmp/rlib
work=/tmp/work
mkdir -p "$HOME" "$lib" "$work"

# Copies, so read-only mounts work and no host build files are reused.
copy() {
  mkdir -p "$work/$2"
  tar -C "$1" --exclude=./.git --exclude=./dev --exclude=./client \
    --exclude='*.o' --exclude='*.so' --exclude='*.dll' -cf - . | tar -C "$work/$2" -xf -
}
{
  if [ -d /src/unigd ]; then
    copy /src/unigd unigd
    R CMD INSTALL --no-docs --no-test-load -l "$lib" "$work/unigd"
  else
    Rscript -e 'remotes::install_github("nx10/unigd", lib = "/tmp/rlib", upgrade = "never")'
  fi
  copy /src/httpgd httpgd
  R_LIBS="$lib" R CMD INSTALL --no-docs --no-test-load -l "$lib" "$work/httpgd"
} > /tmp/build.log 2>&1 || {
  tail -50 /tmp/build.log
  exit 1
}

# The scripts run from the mounted source, next to the image's node_modules.
run=/tmp/demo
mkdir -p "$run"
cp -r /src/httpgd/dev/demo/*.mjs /src/httpgd/dev/demo/*.R /src/httpgd/dev/demo/stage "$run/"
ln -sfn /opt/demo/node_modules "$run/node_modules"
R_LIBS="$lib" exec node "$run/record.mjs" --out /out "$@"
