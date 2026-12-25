# kind's node image with crun as containerd's runtime. runc cannot mount /sys
# for a `hostUsers: false` Pod inside a GitHub runner's kind node; crun
# bind-mounts it instead.
#
# ci-kind-node.yml pushes this once per tag, so any change here takes a new tag
# there (tests/ci-kind-node.test.ts). The base is the mirror's kind-node.
FROM ghcr.io/jeongjaesoon/werft-ci/kind-node@sha256:a1ed56cfb0e7b93589bdf97c8cd566405a265939e3620fc4f5de89adff580ae5

ADD --checksum=sha256:5774caf8c8829ddd80581b8cb43b49ead741bc07d647c80b857d66674764bae7 --chmod=755 \
  https://github.com/containers/crun/releases/download/1.32/crun-1.32-linux-amd64 /usr/local/bin/crun

# crun reaches systemd over the D-Bus system socket, which the node image does
# not serve (runc uses systemd's own). Without it no Pod sandbox starts:
# "cannot open sd-bus".
RUN apt-get update \
  && apt-get install -y --no-install-recommends dbus \
  && rm -rf /var/lib/apt/lists/*

RUN sed -i '/runtimes\.runc\.options\]/a\    BinaryName = "/usr/local/bin/crun"' /etc/containerd/config.toml \
  && containerd --config /etc/containerd/config.toml config dump | grep -q '/usr/local/bin/crun'
