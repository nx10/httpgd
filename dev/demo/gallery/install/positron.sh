#!/bin/sh
# Positron (.deb). Its R support (ark) is bundled.
set -eu
: "${POSITRON_VERSION:?}"
tmp=$(mktemp -d)
curl -fsSL --retry 5 --retry-all-errors -o "$tmp/positron.deb" "https://cdn.posit.co/positron/releases/deb/x86_64/Positron-${POSITRON_VERSION}-x64.deb"
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "$tmp/positron.deb"
rm -rf /var/lib/apt/lists/* "$tmp"
