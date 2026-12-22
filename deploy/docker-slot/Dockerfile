# syntax=docker/dockerfile:1.7
# The docker slot of a docker session Pod: dind with Werft's start script,
# the one image the docker namespace runs privileged. Built from the
# repository root (`docker build -f deploy/docker-slot/Dockerfile .`).
# e2fsprogs and busybox's truncate, mount and readlink come with the base.
ARG DIND_IMAGE=docker:29.10.2-dind@sha256:2e5afaf0dca61bfd7da2939d4d446772b9fdcd2f9da0d18a4613d4a454dfb30c
FROM ${DIND_IMAGE}
COPY --chmod=0755 deploy/docker-slot/start.sh /usr/local/bin/werft-docker-start
ENTRYPOINT ["werft-docker-start"]
