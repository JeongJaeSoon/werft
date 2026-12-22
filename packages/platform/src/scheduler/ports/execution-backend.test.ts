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
    const none = {
      highest: false,
      standard: false,
      lowest: "reduced" as const,
      runtimeClassNames: {},
    };
    expect(read()).toEqual(none);
    expect(read("", " ")).toEqual(none);
    expect(read("gvisor")).toEqual({
      highest: false,
      standard: true,
      lowest: "reduced",
      runtimeClassNames: { standard: "gvisor" },
    });
    expect(read(undefined, "kata-qemu")).toEqual({
      highest: true,
      standard: false,
      lowest: "reduced",
      runtimeClassNames: { highest: "kata-qemu" },
    });
    expect(read("gvisor", "kata-qemu")).toEqual({
      highest: true,
      standard: true,
      lowest: "reduced",
      runtimeClassNames: { standard: "gvisor", highest: "kata-qemu" },
    });
  });

  test("the lowest level is read as written, reduced when unset, and anything else stops the start", () => {
    const lowest = (value?: string) =>
      installedIsolation({ EXECUTION_WORKER_LOWEST_ISOLATION: value }).lowest;
    expect(lowest()).toBe("reduced");
    expect(lowest("")).toBe("reduced");
    expect(lowest(" standard ")).toBe("standard");
    expect(lowest("highest")).toBe("highest");
    for (const bad of ["maximum", "Highest", "default"]) {
      expect(() => lowest(bad)).toThrow(
        `EXECUTION_WORKER_LOWEST_ISOLATION must be one of`,
      );
    }
  });

  test("the backend's name changes nothing: Docker prepared no runtime, and names it sets are read as on any backend", () => {
    for (const backend of ["local_docker", "kubernetes", "", undefined]) {
      expect(installedIsolation({ EXECUTION_BACKEND: backend })).toMatchObject({
        highest: false,
        standard: false,
      });
      expect(
        installedIsolation({
          EXECUTION_BACKEND: backend,
          EXECUTION_K8S_WORKER_RUNTIME_CLASS: "gvisor",
          EXECUTION_K8S_WORKER_VM_RUNTIME_CLASS: "kata-qemu",
        }),
      ).toMatchObject({ highest: true, standard: true });
    }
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
