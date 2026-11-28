#!/bin/sh
# JupyterLab in a uv-managed Python environment, and the R kernel (IRkernel).
set -eu
: "${UV_VERSION:?}" "${PYTHON_VERSION:?}" "${JUPYTERLAB_VERSION:?}"
curl -fsSL --retry 5 --retry-all-errors "https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-x86_64-unknown-linux-gnu.tar.gz" \
  | tar -xz -C /usr/local/bin --strip-components=1
export UV_PYTHON_INSTALL_DIR=/opt/uv-python UV_CACHE_DIR=/tmp/uv-cache
uv venv --python "$PYTHON_VERSION" /opt/jupyter
VIRTUAL_ENV=/opt/jupyter uv pip install "jupyterlab==${JUPYTERLAB_VERSION}"
rm -rf /tmp/uv-cache

install2.r --error --skipinstalled IRkernel
PATH=/opt/jupyter/bin:$PATH Rscript -e 'IRkernel::installspec(user = FALSE, prefix = "/opt/jupyter")'
rm -rf /tmp/downloaded_packages
