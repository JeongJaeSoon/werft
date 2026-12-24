# N12: a download in a docker build's RUN, through the proxy (run.sh passes
# BASE, PACKAGES and http_proxy).
ARG BASE
FROM ${BASE}
ARG PACKAGES
RUN wget -q -T 60 -O /tmp/packages "$PACKAGES" \
  && echo "build_download_size=$(wc -c </tmp/packages)" \
  && [ "$(wc -c </tmp/packages)" -gt 1000000 ]
