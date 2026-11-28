#!/bin/sh
# Builds unigd and httpgd into a library, instrumented with a sanitizer.
#
#   build.sh none|asan|tsan|ubsan <unigd source> <httpgd source> <library>
set -eu

san=$1
unigd_src=$2
httpgd_src=$3
lib=$4

case "$san" in
  none) fsan="" ;;
  asan) fsan="-fsanitize=address,undefined" ;;
  tsan) fsan="-fsanitize=thread" ;;
  ubsan) fsan="-fsanitize=undefined" ;;
  *) echo "unknown sanitizer: $san" >&2; exit 2 ;;
esac

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
makevars="$work/Makevars"
: > "$makevars"
if [ -n "$fsan" ]; then
  flags="$fsan -fno-omit-frame-pointer -g -O1"
  for v in CFLAGS CXXFLAGS CXX11FLAGS CXX14FLAGS CXX17FLAGS CXX20FLAGS CXX23FLAGS; do
    echo "$v = $flags" >> "$makevars"
  done
  echo "LDFLAGS = $fsan" >> "$makevars"
fi

# A copy, so read-only sources work and no stale objects are reused.
copy() {
  rm -rf "$work/$2"
  cp -r "$1" "$work/$2"
  rm -f "$work/$2"/src/*.o "$work/$2"/src/*.so "$work/$2"/src/*.dll
}

rinstall() { # <makevars> <library> <source> [R_LIBS]
  R_MAKEVARS_USER="$1" R_LIBS="${4:-}" \
    R CMD INSTALL --no-docs --no-multiarch --no-test-load -l "$2" "$3"
}

mkdir -p "$lib" "$work/plain" "$work/httpgd-lib"
copy "$unigd_src" unigd
rinstall "$makevars" "$lib" "$work/unigd"
# Installing httpgd loads unigd (an import). An instrumented unigd can only
# be loaded with the sanitizer runtime preloaded, so httpgd is installed
# against an uninstrumented unigd and moved over.
if [ -n "$fsan" ]; then
  copy "$unigd_src" unigd
  : > "$work/Makevars.plain"
  rinstall "$work/Makevars.plain" "$work/plain" "$work/unigd"
fi
copy "$httpgd_src" httpgd
rinstall "$makevars" "$work/httpgd-lib" "$work/httpgd" "$work/plain:$lib"
rm -rf "$lib/httpgd"
mv "$work/httpgd-lib/httpgd" "$lib/httpgd"
