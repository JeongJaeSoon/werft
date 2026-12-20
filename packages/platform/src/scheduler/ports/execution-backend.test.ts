import { describe, expect, test } from "bun:test";
import {
  assertRuntimeInstalled,
  HighestRuntimeUnavailableError,
  installedIsolation,
  launchRuntimeOf,
  launchSpecFingerprint,
  parseExecutionResources,
} from "./execution-backend.ts";

const IMAGE = `worker@sha256:${"a".repeat(64)}`;
const RESOURCES = { cpus: 1, memoryBytes: 512 * 1024 * 1024, pidsLimit: 256 };
const LIMITS = { maxTurnSeconds: 600, providerMaxRetries: 2 };

describe("launchSpecFingerprint", () => {
  test("a launch reserved before the worker limits were pinned keeps the spec its label carries", () => {
    // launch-spec/v1 of these values, as hosts before the pin labelled it.
    expect(launchSpecFingerprint(IMAGE, RESOURCES)).toBe(
      new Bun.CryptoHasher("sha256")
        .update(
          JSON.stringify([
            "launch-spec/v1",
            IMAGE,
            RESOURCES.cpus,
            RESOURCES.memoryBytes,
            RESOURCES.pidsLimit,
          ]),
        )
        .digest("hex"),
    );
  });

  test("the pinned limits are part of the spec", () => {
    const pinned = launchSpecFingerprint(IMAGE, {
      ...RESOURCES,
      workerLimits: LIMITS,
    });
    expect(pinned).not.toBe(launchSpecFingerprint(IMAGE, RESOURCES));
    expect(
      launchSpecFingerprint(IMAGE, {
        ...RESOURCES,
        workerLimits: { ...LIMITS, maxTurnSeconds: 1200 },
      }),
    ).not.toBe(pinned);
    expect(
      launchSpecFingerprint(IMAGE, {
        ...RESOURCES,
        workerLimits: { ...LIMITS, providerMaxRetries: 3 },
      }),
    ).not.toBe(pinned);
  });

  const digestOf = (shape: unknown[]) =>
    new Bun.CryptoHasher("sha256").update(JSON.stringify(shape)).digest("hex");

  test("a launch with pinned limits and no runtime keeps its v2 spec", () => {
    expect(
      launchSpecFingerprint(IMAGE, { ...RESOURCES, workerLimits: LIMITS }),
    ).toBe(
      digestOf([
        "launch-spec/v2",
        IMAGE,
        RESOURCES.cpus,
        RESOURCES.memoryBytes,
        RESOURCES.pidsLimit,
        LIMITS.maxTurnSeconds,
        LIMITS.providerMaxRetries,
      ]),
    );
  });

  test("only a launch that carries its runtime is v3, and the runtime is in it", () => {
    const withLimits = { ...RESOURCES, workerLimits: LIMITS };
    expect(launchSpecFingerprint(IMAGE, withLimits, "standard")).toBe(
      digestOf([
        "launch-spec/v3",
        IMAGE,
        RESOURCES.cpus,
        RESOURCES.memoryBytes,
        RESOURCES.pidsLimit,
        LIMITS.maxTurnSeconds,
        LIMITS.providerMaxRetries,
        "standard",
      ]),
    );
    expect(launchSpecFingerprint(IMAGE, RESOURCES, "highest")).toBe(
      digestOf([
        "launch-spec/v3",
        IMAGE,
        RESOURCES.cpus,
        RESOURCES.memoryBytes,
        RESOURCES.pidsLimit,
        null,
        null,
        "highest",
      ]),
    );
    const specs = (["default", "standard", "highest"] as const).map((runtime) =>
      launchSpecFingerprint(IMAGE, withLimits, runtime),
    );
    expect(
      new Set([...specs, launchSpecFingerprint(IMAGE, withLimits)]).size,
    ).toBe(4);
  });
});

describe("launchRuntimeOf", () => {
  test.each([
    [{}, "standard"],
    [{ runtime: null }, "standard"],
    [{ runtime: "default" }, "default"],
    [{ runtime: "highest" }, "highest"],
  ] as const)("%j runs %s", (launch, runtime) => {
    expect(launchRuntimeOf(launch)).toBe(runtime);
  });
});

describe("assertRuntimeInstalled", () => {
  const ref = { executionId: "exec-1", generation: 2 };

  test("refuses only the highest runtime, and only where the installation has none", () => {
    expect(() =>
      assertRuntimeInstalled(
        { ...ref, runtime: "highest" },
        { highest: false },
      ),
    ).toThrow(HighestRuntimeUnavailableError);
    expect(() =>
      assertRuntimeInstalled({ ...ref, runtime: "highest" }, { highest: true }),
    ).not.toThrow();
    for (const runtime of [undefined, "default", "standard"] as const) {
      expect(() =>
        assertRuntimeInstalled(
          runtime === undefined ? ref : { ...ref, runtime },
          { highest: false },
        ),
      ).not.toThrow();
    }
  });

  test("says which launch and why", () => {
    const refused = new HighestRuntimeUnavailableError(ref);
    expect(refused.reason).toBe("highest_unavailable");
    expect(refused.message).toContain("exec-1");
    expect(refused.message).toContain("highest_unavailable");
  });
});

describe("installedIsolation", () => {
  test("the installation's levels are the two RuntimeClass names that are set", () => {
    const read = (standard?: string, vm?: string) =>
      installedIsolation({
        EXECUTION_K8S_WORKER_RUNTIME_CLASS: standard,
        EXECUTION_K8S_WORKER_VM_RUNTIME_CLASS: vm,
      });
    expect(read()).toEqual({ highest: false, standard: false });
    expect(read("", " ")).toEqual({ highest: false, standard: false });
    expect(read("gvisor")).toEqual({ highest: false, standard: true });
    expect(read(undefined, "kata-qemu")).toEqual({
      highest: true,
      standard: false,
    });
    expect(read("gvisor", "kata-qemu")).toEqual({
      highest: true,
      standard: true,
    });
  });

  test("on the Docker backend standard is prepared and highest never is; another backend, or none named, reads the two names", () => {
    expect(installedIsolation({ EXECUTION_BACKEND: "local_docker" })).toEqual({
      highest: false,
      standard: true,
    });
    expect(
      installedIsolation({
        EXECUTION_BACKEND: "local_docker",
        EXECUTION_K8S_WORKER_VM_RUNTIME_CLASS: "kata-qemu",
      }),
    ).toEqual({ highest: false, standard: true });
    // The scheduler refuses a padded or longer value outright, so the api
    // must not read one as Docker either: one extra at every place in the
    // name (before it, after it, between any two letters), or on both ends.
    const docker = "local_docker";
    const withExtra = [" ", "\t", "\n", "x"].flatMap((extra) => [
      ...Array.from(
        { length: docker.length + 1 },
        (_, at) => `${docker.slice(0, at)}${extra}${docker.slice(at)}`,
      ),
      `${extra}${docker}${extra}`,
    ]);
    expect(new Set(withExtra).size).toBe(4 * (docker.length + 2));
    for (const backend of [
      "kubernetes",
      "",
      "Local_Docker",
      "LOCAL_DOCKER",
      ...withExtra,
      undefined,
    ]) {
      expect(installedIsolation({ EXECUTION_BACKEND: backend })).toEqual({
        highest: false,
        standard: false,
      });
    }
    expect(
      installedIsolation({
        EXECUTION_BACKEND: "kubernetes",
        EXECUTION_K8S_WORKER_VM_RUNTIME_CLASS: "kata-qemu",
      }),
    ).toEqual({ highest: true, standard: false });
  });
});

describe("parseExecutionResources", () => {
  test("reads a row with pinned limits, and one from before them", () => {
    expect(
      parseExecutionResources({ ...RESOURCES, workerLimits: LIMITS }),
    ).toEqual({ ...RESOURCES, workerLimits: LIMITS });
    expect(parseExecutionResources(RESOURCES)).toEqual(RESOURCES);
  });

  test("refuses limits no worker would start with", () => {
    for (const workerLimits of [
      null,
      "600",
      { maxTurnSeconds: 0, providerMaxRetries: 2 },
      { maxTurnSeconds: 1.5, providerMaxRetries: 2 },
      { maxTurnSeconds: 600, providerMaxRetries: -1 },
      { maxTurnSeconds: 600 },
      { maxTurnSeconds: 604_801, providerMaxRetries: 2 },
      { maxTurnSeconds: Number.MAX_SAFE_INTEGER, providerMaxRetries: 2 },
      { maxTurnSeconds: 600, providerMaxRetries: 11 },
    ]) {
      expect(() =>
        parseExecutionResources({ ...RESOURCES, workerLimits }),
      ).toThrow("workerLimits");
    }
  });

  test("takes the bounds the installation setting takes", () => {
    const widest = { maxTurnSeconds: 604_800, providerMaxRetries: 10 };
    expect(
      parseExecutionResources({ ...RESOURCES, workerLimits: widest }),
    ).toEqual({ ...RESOURCES, workerLimits: widest });
  });
});
