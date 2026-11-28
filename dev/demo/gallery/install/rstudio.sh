#!/bin/sh
# RStudio Server with rocker's script, which also creates $DEFAULT_USER (the
# user the gallery runs as). rserver runs as that user, without root; its
# logs go to files instead of syslog, which the container does not have.
set -eu
: "${RSTUDIO_VERSION:?}" "${DEFAULT_USER:?}"
/rocker_scripts/install_rstudio.sh "$RSTUDIO_VERSION"
printf '[*]\nlog-level=warn\nlogger-type=file\nlog-dir=/tmp/rstudio-logs\n' > /etc/rstudio/logging.conf
install2.r --error --skipinstalled rstudioapi
rm -rf /tmp/downloaded_packages
