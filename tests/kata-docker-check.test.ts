import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The Kata check is run by hand and must stay manual, read-only and without
// privileged. It only looks at the shape of the files; the check itself runs on
// a GitHub runner.

const root = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const workflowText = read(".github/workflows/kata-docker-check.yml");
const workflow = Bun.YAML.parse(workflowText) as {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  jobs: Record<
    string,
    {
      permissions?: unknown;
      steps: { uses?: string; run?: string; with?: Record<string, unknown> }[];
    }
  >;
};
const podText = read("deploy/kata-check/pod.yaml");
const pod = Bun.YAML.parse(podText) as {
  spec: Record<string, unknown> & {
    containers: Container[];
    initContainers?: Container[];
    volumes?: unknown[];
  };
};

type Container = {
  name: string;
  image: string;
  securityContext?: Record<string, unknown>;
};

const containers = [...pod.spec.containers, ...(pod.spec.initContainers ?? [])];
const IMAGE_LINE = /^\s*image:\s*(\S+)/gm;
const imagesOf = (text: string) =>
  [...text.matchAll(IMAGE_LINE)].map((m) => m[1] ?? "");

describe("kata-docker-check workflow", () => {
  test("starts from workflow_dispatch only", () => {
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
  });

  test("reads the repository and nothing else", () => {
    expect(workflow.permissions).toEqual({ contents: "read" });
    for (const job of Object.values(workflow.jobs)) {
      expect(job.permissions).toBeUndefined();
    }
  });

  test("uses no secret or token and keeps no checkout credentials", () => {
    expect(workflowText).not.toContain("secrets.");
    expect(workflowText.toLowerCase()).not.toContain("github.token");
    const checkout = Object.values(workflow.jobs)
      .flatMap((job) => job.steps)
      .find((step) => step.uses?.startsWith("actions/checkout@"));
    expect(checkout?.with?.["persist-credentials"]).toBe(false);
  });

  test("passes the input through env, never into shell text", () => {
    for (const step of Object.values(workflow.jobs).flatMap((j) => j.steps)) {
      expect(step.run ?? "").not.toContain("inputs.");
    }
  });

  test("installs kata-deploy with the default shim set to the one shim it enables", () => {
    // kata-deploy 4.5.0 defaults to qemu-runtime-rs and refuses to install
    // when the default is not among the enabled shims.
    const runSh = read("deploy/kata-check/run.sh");
    expect(runSh).toContain('--set "shims.${HYPERVISOR}.enabled=true"');
    expect(runSh).toContain('--set "defaultShim.amd64=${HYPERVISOR}"');
  });

  test("is listed among the non-required gates", () => {
    expect(read("docs/ci/checks.md")).toContain("| `kata-docker-check.yml` |");
  });
});

describe("kata-docker-check pod", () => {
  test("has no privileged container and no host namespace", () => {
    for (const c of containers) {
      expect(c.securityContext?.privileged).not.toBe(true);
    }
    for (const key of ["hostNetwork", "hostPID", "hostIPC"]) {
      expect(pod.spec[key]).toBeUndefined();
    }
  });

  test("keeps the worker slot at the worker's current rights", () => {
    const worker = containers.find((c) => c.name === "worker");
    expect(worker?.securityContext).toEqual({
      runAsNonRoot: true,
      runAsUser: 1000,
      runAsGroup: 1000,
      privileged: false,
      allowPrivilegeEscalation: false,
      readOnlyRootFilesystem: true,
      capabilities: { drop: ["ALL"] },
      seccompProfile: { type: "RuntimeDefault" },
    });
  });

  test("every container and initContainer runs non-root, read-only, with nothing added beyond setuid and setgid", () => {
    expect(containers.length).toBeGreaterThanOrEqual(2);
    for (const c of containers) {
      const sc = c.securityContext as Record<string, any> | undefined;
      expect(sc?.runAsNonRoot).toBe(true);
      expect(sc?.runAsUser).not.toBe(0);
      expect(sc?.runAsUser).toBeGreaterThan(0);
      expect(sc?.privileged).not.toBe(true);
      expect(sc?.readOnlyRootFilesystem).toBe(true);
      expect(sc?.capabilities?.drop).toContain("ALL");
      for (const cap of sc?.capabilities?.add ?? []) {
        expect(["SETUID", "SETGID"]).toContain(cap);
      }
    }
  });

  test("runs under the Kata runtime class and mounts no service account token", () => {
    expect(pod.spec.runtimeClassName).toBe("kata-__HYPERVISOR__");
    expect(pod.spec.automountServiceAccountToken).toBe(false);
  });

  test("mounts no host path", () => {
    const volumes = (pod.spec.volumes ?? []) as Record<string, unknown>[];
    expect(volumes.length).toBeGreaterThan(0);
    for (const volume of volumes) {
      expect(volume.hostPath).toBeUndefined();
    }
  });

  test("pins every image by digest", () => {
    const images = [
      ...containers.map((c) => c.image),
      ...imagesOf(read("deploy/kata-check/compose.yaml")),
    ];
    expect(images.length).toBeGreaterThanOrEqual(4);
    for (const image of images) {
      expect(image).toMatch(/@sha256:[0-9a-f]{64}$/);
    }
  });
});
