#!/bin/sh
# VS Code (desktop, .deb) and the R extension (REditorSupport vscode-R) from
# its GitHub release. The extension's R session bridge, the bundled sess
# package, is installed into the site library: otherwise the first R
# terminal asks for consent to install it.
set -eu
: "${VSCODE_VERSION:?}" "${VSCODE_R_VERSION:?}" "${VSCODE_R_SYNTAX_VERSION:?}"
tmp=$(mktemp -d)
curl -fsSL --retry 5 --retry-all-errors -o "$tmp/code.deb" "https://update.code.visualstudio.com/${VSCODE_VERSION}/linux-deb-x64/stable"
# Without Microsoft's apt repository: the version stays pinned.
echo 'code code/add-microsoft-repo boolean false' | debconf-set-selections
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "$tmp/code.deb"
rm -rf /var/lib/apt/lists/* /etc/apt/sources.list.d/vscode.*

curl -fsSL --retry 5 --retry-all-errors -o "$tmp/r.vsix" "https://github.com/REditorSupport/vscode-R/releases/download/v${VSCODE_R_VERSION}/r-${VSCODE_R_VERSION}.vsix"
# Its dependency first, pinned too; otherwise the marketplace's latest.
curl -fsSL --retry 5 --retry-all-errors -o "$tmp/r-syntax.vsix" "https://github.com/REditorSupport/vscode-R-syntax/releases/download/v${VSCODE_R_SYNTAX_VERSION}/r-syntax-${VSCODE_R_SYNTAX_VERSION}.vsix"
# The code CLI asks about WSL on Docker Desktop's kernel.
for vsix in r-syntax r; do
  DONT_PROMPT_WSL_INSTALL=1 code --no-sandbox --user-data-dir "$tmp/user" \
    --extensions-dir /opt/vscode-ext --install-extension "$tmp/$vsix.vsix"
done
chmod -R a+rX /opt/vscode-ext

install2.r --error --skipinstalled processx later jsonlite rstudioapi
R CMD INSTALL --no-docs /opt/vscode-ext/reditorsupport.r-"${VSCODE_R_VERSION}"/dist/resources/sess
rm -rf "$tmp" /tmp/downloaded_packages
