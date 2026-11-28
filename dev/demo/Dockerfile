# Canonical environment for recording the README demo: fixed R, Chromium,
# ffmpeg and fonts. unigd and httpgd are built from source at run time, so
# the image only changes with this file. Run it with record-docker.sh.
FROM rocker/r-ver:4.6.2

ARG NODE_VERSION=22.23.2

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    pkg-config libcairo2-dev libpng-dev libtiff-dev libfreetype-dev libfontconfig1-dev \
    ca-certificates curl xz-utils ffmpeg fonts-inter fonts-jetbrains-mono \
  && rm -rf /var/lib/apt/lists/*

RUN arch=$(dpkg --print-architecture | sed 's/amd64/x64/') \
  && curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${arch}.tar.xz" \
    | tar -xJ -C /usr/local --strip-components=1 --exclude='*.md' --exclude=LICENSE

RUN install2.r --error --skipinstalled cpp11 AsioHeaders systemfonts ggplot2 remotes

# Playwright and its Chromium, pinned by package-lock.json.
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
WORKDIR /opt/demo
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund \
  && npx playwright install --with-deps chromium \
  && rm -rf /var/lib/apt/lists/*

# Inter for the viewer and for plot text (R's "sans"), JetBrains Mono for
# the terminal pane.
COPY fonts.conf /etc/fonts/local.conf
RUN fc-cache -f

COPY entrypoint.sh /usr/local/bin/demo-record
RUN chmod +x /usr/local/bin/demo-record
ENTRYPOINT ["/usr/local/bin/demo-record"]
