#!/bin/sh
# Container entry point: installs unigd and httpgd from /src (as the demo
# does), starts an X server and a window manager, then takes the
# screenshots into /out. Arguments go to shoot.mjs.
#
# /src/httpgd (this repository) is required. /src/unigd is optional; without
# it unigd is installed from GitHub (nx10/unigd).
set -eu
work=/tmp/work
mkdir -p "$work"

# Copies, so read-only mounts work and no host build files are reused. The
# site library is writable for the user (group staff), and every editor's R
# finds it.
copy() {
  mkdir -p "$work/$2"
  tar -C "$1" --exclude=./.git --exclude=./dev --exclude=./client \
    --exclude='*.o' --exclude='*.so' --exclude='*.dll' -cf - . | tar -C "$work/$2" -xf -
}
{
  if [ -d /src/unigd ]; then
    copy /src/unigd unigd
    R CMD INSTALL --no-docs --no-test-load "$work/unigd"
  else
    Rscript -e 'remotes::install_github("nx10/unigd", upgrade = "never")'
  fi
  copy /src/httpgd httpgd
  R CMD INSTALL --no-docs --no-test-load "$work/httpgd"
} > /tmp/build.log 2>&1 || {
  tail -50 /tmp/build.log
  exit 1
}

# Large enough for a 1280x800 window at device scale 2.
export DISPLAY=:99
Xvfb "$DISPLAY" -screen 0 2600x1700x24 -nolisten tcp > /tmp/xvfb.log 2>&1 &
i=0
until xdpyinfo > /dev/null 2>&1; do
  i=$((i + 1))
  [ "$i" -gt 100 ] && { cat /tmp/xvfb.log; exit 1; }
  sleep 0.1
done
openbox > /tmp/openbox.log 2>&1 &

# The scripts run from the mounted source, next to the image's node_modules.
run=/tmp/run
mkdir -p "$run"
cp /src/httpgd/dev/demo/args.mjs "$run/"
cp -r /src/httpgd/dev/demo/gallery "$run/gallery"
ln -sfn /opt/demo/node_modules "$run/node_modules"
exec node "$run/gallery/shoot.mjs" --out /out "$@"
