import { afterAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// The docker slot's start script in the dind image the chart pins (CI pulls
// it from its mirror by the same digest), against a made-up virtio guest. Only
// mount and dind are replaced, as they need the VM's root: every other command
// the script calls has to be in the image. The docker-disk init container's
// command is run in the worker image by image-smoke.sh.

const root = join(import.meta.dir, "..");
const enabled = process.env.DOCKER_BACKEND_TEST === "1";
const IMAGE = process.env.DOCKER_SLOT_TEST_IMAGE ?? "";
const PIN = readFileSync(
  join(root, "deploy/helm/werft/templates/_helpers.tpl"),
  "utf8",
).match(/docker:[^"\s]*-dind@(sha256:[a-f0-9]{64})/)?.[1];

const guest = mkdtempSync(join(tmpdir(), "docker-slot-image-"));
afterAll(() => rmSync(guest, { force: true, recursive: true }));

describe.if(enabled)("docker slot start script in the pinned image", () => {
  test("is given the image the chart pins", () => {
    expect(PIN).toBeDefined();
    expect(IMAGE.endsWith(`@${PIN}`)).toBe(true);
  });

  test("runs every command up to dockerd with only mount and dind replaced", () => {
    const file = (path: string, text = "", mode = 0o644) => {
      mkdirSync(dirname(join(guest, path)), { recursive: true });
      writeFileSync(join(guest, path), text);
      chmodSync(join(guest, path), mode);
    };
    file("proc/sys/kernel/random/boot_id", "4c1f-boot\n");
    file("dev/null");
    file("dev/vda");
    mkdirSync(join(guest, "sys/devices/virtio2/block/vda"), {
      recursive: true,
    });
    mkdirSync(join(guest, "sys/block"));
    symlinkSync("../devices/virtio2/block/vda", join(guest, "sys/block/vda"));
    mkdirSync(join(guest, "sys/bus/virtio/devices/virtio0"), {
      recursive: true,
    });
    file("sys/class/net/eth0/mtu", "1480\n");
    file("disk/docker.img");
    for (const name of ["mount", "dind"]) {
      file(`bin/${name}`, `#!/bin/sh\necho "${name} $*" >>/g/calls\n`, 0o755);
    }
    copyFileSync(
      join(root, "deploy/helm/werft/files/docker-start.sh"),
      join(guest, "docker-start.sh"),
    );
    const env = {
      WERFT_DOCKER_DATA_DIR: "/g/data",
      WERFT_DOCKER_DEV_DIR: "/g/dev",
      WERFT_DOCKER_DISK_DIR: "/g/disk",
      WERFT_DOCKER_PROC_DIR: "/g/proc",
      WERFT_DOCKER_SOCKET_DIR: "/g/sock",
      WERFT_DOCKER_SOCKET_GID: "1000",
      WERFT_DOCKER_SYS_DIR: "/g/sys",
    };
    const result = Bun.spawnSync([
      "docker",
      "run",
      "--rm",
      // The pull's progress would fill stderr, which must stay the script's.
      "--quiet",
      "--network",
      "none",
      "--volume",
      `${guest}:/g`,
      ...Object.entries(env).flatMap(([k, v]) => ["--env", `${k}=${v}`]),
      "--entrypoint",
      "/bin/sh",
      IMAGE,
      "-c",
      'PATH="/g/bin:$PATH" exec /bin/sh /g/docker-start.sh',
    ]);
    expect({
      code: result.exitCode,
      err: result.stderr.toString(),
    }).toEqual({ code: 0, err: "" });
    expect(result.stdout.toString()).toMatch(
      /^werft-docker-gate: boot_id=4c1f-boot kernel=\S+\nwerft-docker-gate: devices_clear\n$/,
    );
    expect(
      readFileSync(join(guest, "calls"), "utf8").trim().split("\n"),
    ).toEqual([
      "mount -t xfs -o loop /g/disk/docker.img /g/data",
      "dind dockerd --host=unix:///g/sock/docker.sock --group=1000 --data-root=/g/data --mtu=1480 --default-network-opt=bridge=com.docker.network.driver.mtu=1480",
    ]);
  });

  test("its dockerd takes every flag the script gives it", () => {
    // The call the run above wrote down.
    const flags = readFileSync(join(guest, "calls"), "utf8")
      .trim()
      .split("\n")
      .find((call) => call.startsWith("dind dockerd "))
      ?.split(" ")
      .slice(2);
    expect(flags).toContain("--mtu=1480");
    const result = Bun.spawnSync([
      "docker",
      "run",
      "--rm",
      "--quiet",
      "--network",
      "none",
      "--entrypoint",
      "dockerd",
      IMAGE,
      "--validate",
      ...(flags ?? []),
    ]);
    expect({
      code: result.exitCode,
      out: `${result.stdout}${result.stderr}`.trim(),
    }).toEqual({ code: 0, out: "configuration OK" });
  });
});
