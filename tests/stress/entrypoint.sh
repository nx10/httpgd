#!/bin/sh
# Container entry point: builds unigd and httpgd from /src with a sanitizer
# and runs the stress test, writing to /out/<sanitizer>.
#
#   stress-run none|asan|tsan|ubsan [run.mjs arguments]
set -eu
san=${1:-asan}
[ $# -gt 0 ] && shift
lib=/opt/lib-$san
stress-build "$san" /src/unigd /src/httpgd "$lib" > "/out/build-$san.log" 2>&1 || {
  tail -50 "/out/build-$san.log"
  exit 1
}
set -- --out "/out/$san" "$@"
[ "$san" != none ] && set -- --sanitizer "$san" "$@"
R_LIBS="$lib" exec node "${STRESS_DIR:-/src/httpgd/tests/stress}/run.mjs" "$@"
