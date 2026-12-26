import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { slotDevicesOf } from "../packages/adapters/execution/kubernetes/src/docker-check.ts";
import { DOCKER_DISK_COMMAND } from "../packages/adapters/execution/kubernetes/src/specs.ts";

// The docker slot's start script, run against a made-up /dev, /sys and /proc
// with only the commands that need root or the VM replaced by ones that write
// down how they were called. Everything else runs for real, so no stand-in
// hides a command the pinned image lacks.

const SCRIPT = join(
  import.meta.dir,
  "..",
  "deploy/helm/werft/files/docker-start.sh",
);
const STUBS = ["uname", "mount", "dind"];
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { force: true, recursive: true });
});

/** A guest with one virtio disk and one virtio device, and nothing of the node's. */
function guest() {
  const root = mkdtempSync(join(tmpdir(), "docker-slot-"));
  roots.push(root);
  const at = (path: string) => join(root, path);
  const file = (path: string, text = "") => {
    mkdirSync(dirname(at(path)), { recursive: true });
    writeFileSync(at(path), text);
  };
  const block = (name: string, device: string) => {
    mkdirSync(at(`sys/devices/${device}/block/${name}`), { recursive: true });
    mkdirSync(at("sys/block"), { recursive: true });
    symlinkSync(`../devices/${device}/block/${name}`, at(`sys/block/${name}`));
  };
  file("proc/sys/kernel/random/boot_id", "4c1f-boot\n");
  file("dev/null");
  file("dev/vda");
  block("vda", "pci0000:00/0000:00:02.0/virtio2");
  mkdirSync(at("sys/bus/virtio/devices/virtio0"), { recursive: true });
  file("sys/class/net/eth0/mtu", "1480\n");
  // The image file the docker-disk init container makes.
  file("disk/docker.img");
  for (const name of STUBS) {
    file(
      `bin/${name}`,
      `#!/bin/sh\necho "${name} $*" >>"${at("calls")}"\n${name === "uname" ? 'echo "6.12.8-kata"' : ""}\n`,
    );
    chmodSync(at(`bin/${name}`), 0o755);
  }
  const run = (env: Record<string, string | undefined> = {}) => {
    const merged: Record<string, string | undefined> = {
      PATH: `${at("bin")}:${process.env.PATH}`,
      WERFT_DOCKER_DATA_DIR: at("data"),
      WERFT_DOCKER_DEV_DIR: at("dev"),
      WERFT_DOCKER_DISK_DIR: at("disk"),
      WERFT_DOCKER_PROC_DIR: at("proc"),
      WERFT_DOCKER_SOCKET_DIR: at("sock"),
      WERFT_DOCKER_SOCKET_GID: "1000",
      WERFT_DOCKER_SYS_DIR: at("sys"),
      ...env,
    };
    const result = Bun.spawnSync(["sh", SCRIPT], {
      env: Object.fromEntries(
        Object.entries(merged).filter(([, value]) => value !== undefined),
      ) as Record<string, string>,
    });
    let calls: string[] = [];
    try {
      calls = readFileSync(at("calls"), "utf8").trim().split("\n");
    } catch {}
    return {
      calls: calls.filter((call) => !call.startsWith("uname")),
      code: result.exitCode,
      out: result.stdout.toString(),
    };
  };
  return { at, block, file, root, run };
}

describe("docker slot start script", () => {
  test("in a VM guest it prints the boot id first, then that it saw every device, loop-mounts the XFS disk image and hands over to dockerd at the Pod's MTU", () => {
    const g = guest();
    g.block("loop0", "virtual/block");
    g.block("pmem0", "LNXSYSTM:00/ndbus0/region0/namespace0.0");
    const { calls, code, out } = g.run();
    expect(code).toBe(0);
    expect(out).toBe(
      "werft-docker-gate: boot_id=4c1f-boot kernel=6.12.8-kata\nwerft-docker-gate: devices_clear\n",
    );
    expect(slotDevicesOf(out, true)).toBe("clear");
    const image = g.at("disk/docker.img");
    expect(calls).toEqual([
      `mount -t xfs -o loop ${image} ${g.at("data")}`,
      `dind dockerd --host=unix://${g.at("sock")}/docker.sock --group=1000 --data-root=${g.at("data")} --mtu=1480 --default-network-opt=bridge=com.docker.network.driver.mtu=1480`,
    ]);
  });

  test.each([
    ["unreadable", undefined],
    ["not_a_number", "auto\n"],
    ["not_a_number", "\n"],
  ])(
    "without a Pod MTU it can read as a number (%s) it says so and starts nothing",
    (reason, text) => {
      const g = guest();
      if (text === undefined) rmSync(g.at("sys/class/net/eth0/mtu"));
      else g.file("sys/class/net/eth0/mtu", text);
      const { calls, code, out } = g.run();
      expect(code).toBe(1);
      expect(out).toContain(`werft-docker-gate: no_pod_mtu ${reason}`);
      expect(calls).toEqual([]);
    },
  );

  test.each([
    "kvm",
    "vhost-net",
    "vhost-vsock",
    "vfio/vfio",
    "nvidia0",
    "dri/card0",
    "nvme0n1",
    "sda",
    "xvda",
    "hda",
    "mapper/control",
  ])(
    "a host device (/dev/%s) ends it with 78 before any disk is made",
    (device) => {
      const g = guest();
      g.file(`dev/${device}`);
      const { calls, code, out } = g.run();
      expect(code).toBe(78);
      expect(out).toContain(
        `werft-docker-gate: host_devices_visible ${device.split("/")[0]}`,
      );
      expect(slotDevicesOf(out, false)).toBe("host_devices_visible");
      expect(calls).toEqual([]);
    },
  );

  test("a disk that is no virtio or pmem device ends it with 78", () => {
    const g = guest();
    g.block("vdb", "pci0000:00/0000:00:1f.2/ata1/host0/target0:0:0/0:0:0:0");
    const { calls, code, out } = g.run();
    expect(code).toBe(78);
    expect(slotDevicesOf(out, false)).toBe("host_devices_visible");
    expect(out).toContain("werft-docker-gate: host_devices_visible vdb");
    expect(calls).toEqual([]);
  });

  test("no virtio device at all ends it with 78", () => {
    const g = guest();
    rmSync(g.at("sys/bus/virtio/devices/virtio0"), { recursive: true });
    const { calls, code, out } = g.run();
    expect(code).toBe(78);
    expect(slotDevicesOf(out, false)).toBe("no_virtio_devices");
    expect(out).toContain("werft-docker-gate: no_virtio_devices");
    expect(calls).toEqual([]);
  });

  test("without the disk image file it says so and mounts nothing", () => {
    const g = guest();
    rmSync(g.at("disk/docker.img"));
    const { calls, code, out } = g.run();
    expect(code).toBe(1);
    expect(out).toContain("werft-docker-gate: no_disk_image");
    expect(calls).toEqual([]);
  });

  test("without the socket's group it starts nothing", () => {
    const { calls, code } = guest().run({
      WERFT_DOCKER_SOCKET_GID: undefined,
    });
    expect(code).not.toBe(0);
    expect(calls).toEqual([]);
  });
});

test("the worker image's smoke runs the docker-disk init container's command as the scheduler gives it", () => {
  const smoke = readFileSync(
    join(import.meta.dir, "..", ".github/scripts/image-smoke.sh"),
    "utf8",
  );
  const [shell, flag, script] = DOCKER_DISK_COMMAND;
  expect([shell, flag]).toEqual(["/bin/sh", "-c"]);
  expect(smoke).toContain(
    `--entrypoint /bin/sh "$image" -c \\\n      '${script}'`,
  );
});
