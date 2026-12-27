#!/bin/sh
# The docker slot's command, run by sh on the pinned dind image, root and
# privileged inside the session's own VM. The chart mounts it read-only from
# an immutable ConfigMap named for its hash; the docker namespace's rules
# admit no other command, script or mount over it.
#
# Its first output line, printed before anything else runs, is what the
# check compares with the node (K1); only that line counts, as a session can
# write to this log once dockerd is up. Then it refuses, with exit 78, a slot
# that sees a host device or no sign of a VM (K3); its second line says why, or
# that it saw all of them and goes on. The check reads that line too, so
# nothing may be written between the two. Then it reads the Pod's MTU for the
# networks dockerd makes, and loop-mounts the docker disk where dockerd keeps
# its data: the XFS image file the Pod's docker-disk init container made on the
# volume (overlay2 cannot sit on the volume's own file system, and this image
# has no mkfs).
#
# The WERFT_DOCKER_*_DIR paths exist for the script's own test; the rules
# refuse them on a Pod.
set -eu

dev=${WERFT_DOCKER_DEV_DIR:-/dev}
sys=${WERFT_DOCKER_SYS_DIR:-/sys}
proc=${WERFT_DOCKER_PROC_DIR:-/proc}
disk=${WERFT_DOCKER_DISK_DIR:-/disk}
data=${WERFT_DOCKER_DATA_DIR:-/var/lib/docker}
socket=${WERFT_DOCKER_SOCKET_DIR:-/run/docker-sock}/docker.sock

gate() {
  echo "werft-docker-gate: $*"
}

refuse() {
  gate "$*"
  exit 78
}

: "${WERFT_DOCKER_SOCKET_GID:?}"

gate "boot_id=$(cat "$proc/sys/kernel/random/boot_id") kernel=$(uname -r)"

# Devices a VM guest never has of the node's: the hypervisor's, passed-through
# hardware and the node's disks.
for pattern in kvm vhost-net vhost-vsock vfio 'nvidia*' dri 'nvme*' 'sd*' \
  'xvd*' 'hd*' mapper; do
  for found in "$dev"/$pattern; do
    if [ -e "$found" ]; then refuse "host_devices_visible ${found#"$dev"/}"; fi
  done
done

# Every disk the guest sees is a virtio or pmem device; its own loop, ram,
# zram, dm and nbd devices are no disk of the node's.
for block in "$sys"/block/*; do
  [ -e "$block" ] || continue
  name=${block##*/}
  case $name in
    loop* | ram* | zram* | dm-* | nbd*) continue ;;
  esac
  case $(readlink -f "$block") in
    */virtio* | */pmem* | */ndbus*) ;;
    *) refuse "host_devices_visible $name" ;;
  esac
done

if [ -z "$(ls -A "$sys/bus/virtio/devices" 2>/dev/null)" ]; then
  refuse "no_virtio_devices"
fi

gate "devices_clear"

# The networks dockerd makes take the Pod's MTU, so none is larger than the
# Pod network under it (dockerd's own default is 1500).
if ! mtu=$(cat "$sys/class/net/eth0/mtu" 2>/dev/null); then
  gate "no_pod_mtu unreadable"
  exit 1
fi
case $mtu in
  '' | *[!0-9]*)
    gate "no_pod_mtu not_a_number"
    exit 1
    ;;
esac

image=$disk/docker.img
if [ ! -f "$image" ]; then
  gate "no_disk_image"
  exit 1
fi
mkdir -p "$data"
mount -t xfs -o loop "$image" "$data"

# dind sets up cgroup nesting; the socket's group is the worker's, so the
# worker slot reaches the daemon without root.
exec dind dockerd \
  --host="unix://$socket" \
  --group="$WERFT_DOCKER_SOCKET_GID" \
  --data-root="$data" \
  --mtu="$mtu" \
  --default-network-opt="bridge=com.docker.network.driver.mtu=$mtu"
