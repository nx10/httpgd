# Linux image for the stress test with sanitizers. unigd and httpgd are
# built at run time (build.sh), so one image serves every sanitizer
# (none, asan, tsan, ubsan); output goes to <output dir>/<sanitizer>:
#
#   docker build -t httpgd-stress tests/stress
#   docker run --rm --init --cap-add=SYS_PTRACE --security-opt seccomp=unconfined \
#     -v <unigd source>:/src/unigd:ro -v <httpgd source>:/src/httpgd:ro \
#     -v <output dir>:/out httpgd-stress asan --duration 900
#
# SYS_PTRACE lets gdb print backtraces of a hung R; TSan may need the
# seccomp option to re-execute itself without ASLR. Set STRESS_DIR to run
# the scripts from another directory than /src/httpgd/tests/stress.
FROM rocker/r-ver:4.6.2

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    nodejs gdb pkg-config \
    libcairo2-dev libpng-dev libtiff-dev libfreetype-dev libfontconfig1-dev \
  && rm -rf /var/lib/apt/lists/*

RUN install2.r --error --skipinstalled cpp11 AsioHeaders systemfonts ggplot2

COPY build.sh /usr/local/bin/stress-build
COPY entrypoint.sh /usr/local/bin/stress-run
RUN chmod +x /usr/local/bin/stress-build /usr/local/bin/stress-run

ENTRYPOINT ["/usr/local/bin/stress-run"]
