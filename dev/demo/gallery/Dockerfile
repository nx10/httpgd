# Editor screenshot gallery: the demo image (R, Node, Playwright's Chromium,
# fonts) plus an X server and the editors, at pinned versions. unigd and
# httpgd are built from source at run time, as for the demo. Build and run
# it with shoot-docker.sh, which builds the demo image first.
# Built for linux/amd64 (the editors are x64 builds), also on arm64 hosts.
ARG BASE=httpgd-demo
FROM ${BASE}

ARG VSCODE_VERSION=1.148.0
ARG VSCODE_R_VERSION=3.4.0
ARG VSCODE_R_SYNTAX_VERSION=0.1.5
ARG POSITRON_VERSION=2026.11.1-4
ARG RSTUDIO_VERSION=2026.11.1+204
ARG UV_VERSION=0.13.9
ARG PYTHON_VERSION=3.13
ARG JUPYTERLAB_VERSION=4.6.6

# The user the editors run as (RStudio refuses root, the others warn).
ENV DEFAULT_USER=user

RUN apt-get update \
  && apt-get install -y --no-install-recommends xvfb openbox x11-utils \
  && rm -rf /var/lib/apt/lists/*

# One script per editor, each in its own layer.
COPY install/rstudio.sh /opt/gallery/install/
RUN sh /opt/gallery/install/rstudio.sh
COPY install/vscode.sh /opt/gallery/install/
RUN sh /opt/gallery/install/vscode.sh
COPY install/positron.sh /opt/gallery/install/
RUN sh /opt/gallery/install/positron.sh
COPY install/jupyter.sh /opt/gallery/install/
RUN sh /opt/gallery/install/jupyter.sh

COPY entrypoint.sh /usr/local/bin/gallery-shoot
RUN chmod +x /usr/local/bin/gallery-shoot
USER user
ENV HOME=/home/user USER=user
WORKDIR /home/user
ENTRYPOINT ["/usr/local/bin/gallery-shoot"]
