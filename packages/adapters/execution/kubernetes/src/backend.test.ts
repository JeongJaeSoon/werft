import { describe, expect, test } from "bun:test";
import {
  ExecutionConflictError,
  HighestRuntimeUnavailableError,
  hashWorkerToken,
  type LaunchIntent,
  LaunchOutcomeUnknownError,
  LaunchSpecMismatchError,
  launchNonceFingerprint,
  launchSpecFingerprint,
} from "@werft-ai/platform";
import {
  type HostResolver,
  ImageReferenceError,
  KubernetesBackend,
  WorkspaceClaimError,
} from "./backend.ts";
import { KubernetesApiError, KubernetesTimeoutError } from "./client.ts";
import type { KubernetesBackendConfig } from "./config.ts";
import {
  ANNOTATIONS,
  DockerPodError,
  isolationStampFor,
  KEEP_NODE_ANNOTATIONS,
  LABELS,
  podNameFor,
  selectorFor,
  workspaceClaimFor,
  workspaceClaimNameFor,
} from "./specs.ts";
import { FakeKubernetes } from "./testing/fake-client.ts";
import {
  TEST_PROXY_ADDRESS,
  testConfig,
  testResolver,
} from "./testing/index.ts";

const NS = "agents";
const INSTALLATION = "test";
const CLAIM_NAMING = {
  installationId: INSTALLATION,
  volumeNamePrefix: "werft-ws-",
};
const IMAGE = `registry.local:5000/worker@sha256:${"a".repeat(64)}`;
const RESOURCES = { cpus: 1, memoryBytes: 512 * 1024 * 1024, pidsLimit: 256 };

function setup() {
  const api = new FakeKubernetes();
  const backend = new KubernetesBackend(
    testConfig(NS, INSTALLATION),
    api.asClient(),
    testResolver,
  );
  return { api, backend };
}

/** A registry that accepts exactly the nonce it issued last. */
function intentFor(overrides: Partial<LaunchIntent> = {}) {
  const issued: string[] = [];
  const intent: LaunchIntent = {
    bootstrapCredentialState: async () => {
      const last = issued.at(-1);
      return {
        claimed: false,
        fingerprint:
          last === undefined
            ? null
            : launchNonceFingerprint(hashWorkerToken(last)),
      };
    },
    executionId: "exec-1",
    generation: 1,
    image: IMAGE,
    issueBootstrapNonce: async () => {
      const nonce = `wln_secret-${issued.length + 1}`;
      issued.push(nonce);
      return nonce;
    },
    launchSpec: launchSpecFingerprint(IMAGE, RESOURCES),
    operationId: "op-1",
    resources: RESOURCES,
    sessionId: "6c1f8d0e-0000-4000-8000-000000000001",
    ...overrides,
  };
  return { intent, issued };
}

const podName = podNameFor(
  { executionId: "exec-1", generation: 1 },
  INSTALLATION,
);

describe("resolveImage", () => {
  test("returns a digest reference as it is", async () => {
    const { backend } = setup();
    expect(await backend.resolveImage(IMAGE)).toBe(IMAGE);
    const local = `localhost:5001/worker@sha256:${"b".repeat(64)}`;
    expect(await backend.resolveImage(local)).toBe(local);
  });

  test.each([
    "worker:1.0",
    "registry.local:5000/worker",
    `worker:1.0@sha256:${"a".repeat(64)}`,
    "worker@sha256:short",
  ])("refuses %s, naming the digest form", async (reference) => {
    const { backend } = setup();
    const refused = backend.resolveImage(reference);
    await expect(refused).rejects.toBeInstanceOf(ImageReferenceError);
    await expect(refused).rejects.toThrow("repository@sha256:<digest>");
  });
});

describe("ensureExecution", () => {
  test.each([false, true])(
    "changing storage declaration from %s preserves the Pod and PVC",
    async (initial) => {
      const api = new FakeKubernetes();
      const backendFor = (workspaceEnforcedByStorage: boolean) =>
        new KubernetesBackend(
          { ...testConfig(NS, INSTALLATION), workspaceEnforcedByStorage },
          api.asClient(),
          testResolver,
        );
      const { intent, issued } = intentFor();
      const first = await backendFor(initial).ensureExecution(intent);
      const claims = await api.list(NS, "persistentvolumeclaims");
      const originalPod = await api.get(NS, "pods", podName);
      api.setPhase(NS, podName, "Running");
      const changed = backendFor(!initial);
      expect(await changed.ensureExecution(intent)).toEqual({
        created: false,
        providerRef: first.providerRef,
        state: "running",
      });
      expect((await api.get(NS, "pods", podName))?.spec).toEqual(
        originalPod?.spec,
      );
      expect(issued).toHaveLength(1);
      await changed.terminate(intent);
      const next = { ...intent, generation: 2 };
      expect((await changed.ensureExecution(next)).created).toBe(true);
      expect(await api.list(NS, "persistentvolumeclaims")).toEqual(claims);
      const nextPod = await api.get(NS, "pods", podNameFor(next, INSTALLATION));
      const container = (
        nextPod?.spec as {
          containers: Array<{ env: Array<{ name: string; value?: string }> }>;
        }
      ).containers[0];
      expect(
        container?.env.find(
          (entry) => entry.name === "WORKER_WORKSPACE_ENFORCED_BY_STORAGE",
        )?.value,
      ).toBe(initial ? undefined : "true");
      expect(
        api.calls.filter(
          (call) =>
            call.verb === "create" && call.kind === "persistentvolumeclaims",
        ),
      ).toHaveLength(1);
    },
  );

  test("creates the PVC, then the Pod, then the Secret it owns", async () => {
    const { api, backend } = setup();
    const { intent, issued } = intentFor();
    const result = await backend.ensureExecution(intent);

    expect(
      api.calls.filter((c) => c.verb === "create").map((c) => c.kind),
    ).toEqual(["persistentvolumeclaims", "pods", "secrets"]);
    const pod = await api.get(NS, "pods", podName);
    expect(result).toEqual({
      created: true,
      providerRef: pod?.metadata.uid as string,
      state: "pending",
    });
    const [secret] = await api.list(NS, "secrets");
    expect(secret?.metadata.ownerReferences).toEqual([
      { apiVersion: "v1", kind: "Pod", name: podName, uid: result.providerRef },
    ]);
    expect(issued).toHaveLength(1);
  });

  test("adopts its own Pod without a new nonce", async () => {
    const { api, backend } = setup();
    const { intent, issued } = intentFor();
    const first = await backend.ensureExecution(intent);
    api.setPhase(NS, podName, "Running");
    expect(await backend.ensureExecution(intent)).toEqual({
      created: false,
      providerRef: first.providerRef,
      state: "running",
    });
    expect(issued).toHaveLength(1);
  });

  test("replaces a Pending Pod whose Secret never landed, with a new nonce", async () => {
    const { api, backend } = setup();
    const { intent, issued } = intentFor();
    const first = await backend.ensureExecution(intent);
    const [secret] = await api.list(NS, "secrets");
    api.removeRaw(NS, "secrets", secret?.metadata.name as string);
    api.age(NS, "pods", podName, 120_000);

    const again = await backend.ensureExecution(intent);
    expect(again.created).toBe(true);
    expect(again.providerRef).not.toBe(first.providerRef);
    expect(issued).toHaveLength(2);
    expect(await api.list(NS, "secrets")).toHaveLength(1);
  });

  test("leaves a young Pending Pod without its Secret to the launch that may still be writing it", async () => {
    const { api, backend } = setup();
    const { intent, issued } = intentFor();
    const first = await backend.ensureExecution(intent);
    const [secret] = await api.list(NS, "secrets");
    api.removeRaw(NS, "secrets", secret?.metadata.name as string);

    await expect(backend.ensureExecution(intent)).rejects.toBeInstanceOf(
      LaunchOutcomeUnknownError,
    );
    expect((await api.get(NS, "pods", podName))?.metadata.uid).toBe(
      first.providerRef,
    );
    expect(issued).toHaveLength(1);
  });

  test("replaces a Pod holding a credential the registry no longer accepts", async () => {
    const { backend } = setup();
    const { intent, issued } = intentFor();
    const first = await backend.ensureExecution(intent);
    issued.push("rotated-elsewhere");
    const again = await backend.ensureExecution(intent);
    expect(again.created).toBe(true);
    expect(again.providerRef).not.toBe(first.providerRef);
  });

  test("refuses a Pod of another launch spec and leaves it in place", async () => {
    const { api, backend } = setup();
    const { intent } = intentFor();
    const { providerRef } = await backend.ensureExecution(intent);
    const resources = { ...RESOURCES, pidsLimit: 1 };
    await expect(
      backend.ensureExecution({
        ...intent,
        launchSpec: launchSpecFingerprint(IMAGE, resources),
        resources,
      }),
    ).rejects.toBeInstanceOf(LaunchSpecMismatchError);
    expect((await api.get(NS, "pods", podName))?.metadata.uid).toBe(
      providerRef,
    );
  });

  test("refuses another operation's Pod under the name, without deleting it", async () => {
    const { api, backend } = setup();
    await backend.ensureExecution(intentFor().intent);
    await expect(
      backend.ensureExecution(intentFor({ operationId: "op-other" }).intent),
    ).rejects.toBeInstanceOf(ExecutionConflictError);
    expect(api.calls.filter((c) => c.verb === "delete")).toEqual([]);
  });

  test("a Secret create that is refused takes the Pod back and keeps the nonce out of the error", async () => {
    const { api, backend } = setup();
    const { intent } = intentFor();
    api.failures.push({
      error: new KubernetesApiError(
        422,
        "POST",
        "secrets",
        "invalid: wln_secret-1",
      ),
      kind: "secrets",
      verb: "create",
    });
    const refused = await backend
      .ensureExecution(intent)
      .catch((e: Error) => e);
    expect(refused).toBeInstanceOf(KubernetesApiError);
    expect((refused as Error).message).not.toContain("wln_secret-1");
    expect((refused as KubernetesApiError).body).not.toContain("wln_secret-1");
    expect(await api.list(NS, "pods")).toEqual([]);
  });

  test("a Secret create with no answer is an unknown outcome, and the Pod stays for the next pass", async () => {
    const { api, backend } = setup();
    const { intent } = intentFor();
    api.timeoutNext("create", "secrets");
    await expect(backend.ensureExecution(intent)).rejects.toBeInstanceOf(
      LaunchOutcomeUnknownError,
    );
    expect(await api.list(NS, "pods")).toHaveLength(1);
  });

  test("a Pod create with no answer is an unknown outcome", async () => {
    const { api, backend } = setup();
    api.timeoutNext("create", "pods");
    await expect(
      backend.ensureExecution(intentFor().intent),
    ).rejects.toBeInstanceOf(LaunchOutcomeUnknownError);
  });

  test("refuses a tag before spending a nonce", async () => {
    const { backend } = setup();
    const { intent, issued } = intentFor({ image: "worker:latest" });
    await expect(backend.ensureExecution(intent)).rejects.toBeInstanceOf(
      ImageReferenceError,
    );
    expect(issued).toEqual([]);
  });

  test("refuses a workspace claim created with another size", async () => {
    const { api, backend } = setup();
    const { intent } = intentFor();
    await backend.ensureExecution(intent);
    const other = new KubernetesBackend(
      { ...testConfig(NS, INSTALLATION), workspaceSizeBytes: 1 },
      api.asClient(),
      testResolver,
    );
    await expect(
      other.ensureExecution({ ...intent, generation: 2 }),
    ).rejects.toBeInstanceOf(WorkspaceClaimError);
  });

  test("a replacement whose workspace vanished after the check is refused, not started empty", async () => {
    const { api, backend } = setup();
    const { intent } = intentFor();
    await backend.ensureExecution(intent);
    await backend.assertReplaceable(intent);
    api.removeRaw(
      NS,
      "persistentvolumeclaims",
      workspaceClaimNameFor(intent.sessionId, CLAIM_NAMING),
    );
    await expect(
      backend.ensureExecution({ ...intent, generation: 2 }),
    ).rejects.toBeInstanceOf(WorkspaceClaimError);
  });

  test("a replacement whose workspace was recreated under the same name after the check is refused", async () => {
    const { api, backend } = setup();
    const { intent } = intentFor();
    await backend.ensureExecution(intent);
    await backend.assertReplaceable(intent);
    api.replace(
      NS,
      "persistentvolumeclaims",
      workspaceClaimNameFor(intent.sessionId, CLAIM_NAMING),
    );
    await expect(
      backend.ensureExecution({ ...intent, generation: 2 }),
    ).rejects.toThrow("recreated since");
  });
});

describe("worker limits pinned to the launch", () => {
  const limits = { maxTurnSeconds: 900, providerMaxRetries: 2 };

  function withLimits(api: FakeKubernetes, workerLimits: typeof limits) {
    return new KubernetesBackend(
      { ...testConfig(NS, INSTALLATION), workerLimits },
      api.asClient(),
      testResolver,
    );
  }

  test("a Pod a host from before the pin built reads as stale, even with its worker's limits in its stamp", async () => {
    const api = new FakeKubernetes();
    const { intent } = intentFor();
    await withLimits(api, limits).ensureExecution(intent);
    api.setPhase(NS, podName, "Running");
    const annotations = api.objects.get(`${NS}/pods/${podName}`)?.metadata
      .annotations as Record<string, string> | undefined;
    if (annotations === undefined) throw new Error("no pod");
    const host = withLimits(api, limits);
    expect((await host.inspect(intent)).stale).toBeUndefined();

    // What a v0.3.0 host stamped this config's Pod with, its worker given
    // `limits`.
    annotations[ANNOTATIONS.isolation] = "2:83f1edc3b6cd4f37";
    // The same contract number: only what the stamp covers moved.
    expect(await host.inspect(intent)).toMatchObject({
      settingsOnly: true,
      stale: true,
    });
    annotations[ANNOTATIONS.isolation] = "1";
    const older = await host.inspect(intent);
    expect(older.stale).toBe(true);
    expect(older.settingsOnly).toBeUndefined();
  });

  test("a Pod whose stamp moved reads as settings while its network value holds, and as stale without one", async () => {
    const api = new FakeKubernetes();
    const { intent } = intentFor();
    await withLimits(api, limits).ensureExecution(intent);
    api.setPhase(NS, podName, "Running");
    const annotations = api.objects.get(`${NS}/pods/${podName}`)?.metadata
      .annotations as Record<string, string> | undefined;
    if (annotations === undefined) throw new Error("no pod");
    const host = withLimits(api, limits);
    annotations[ANNOTATIONS.isolation] = "2:83f1edc3b6cd4f37";

    const settings = await host.inspect(intent);
    expect(settings).toMatchObject({ settingsOnly: true, stale: true });
    expect(settings.networkMoved).toBeUndefined();

    // A Pod from before the network annotation: nothing tells what moved.
    delete annotations[ANNOTATIONS.isolationNetwork];
    const unknown = await host.inspect(intent);
    expect(unknown.stale).toBe(true);
    expect(unknown.settingsOnly).toBeUndefined();
    expect(unknown.networkMoved).toBeUndefined();

    // Today's stamp needs no network annotation to be current.
    annotations[ANNOTATIONS.isolation] = isolationStampFor(
      testConfig(NS, INSTALLATION),
      TEST_PROXY_ADDRESS,
    );
    expect(
      (await withLimits(api, limits).inspect(intent)).stale,
    ).toBeUndefined();
  });

  test("inspect reports the limits the Pod's worker was started with", async () => {
    const api = new FakeKubernetes();
    const pinned = { maxTurnSeconds: 300, providerMaxRetries: 1 };
    const { intent } = intentFor({
      resources: { ...RESOURCES, workerLimits: pinned },
    });
    const backend = withLimits(api, limits);
    await backend.ensureExecution(intent);
    expect((await backend.inspect(intent)).workerLimits).toEqual(pinned);
  });
});

describe("the runtime a launch runs in", () => {
  const names = { runtimeClassName: "gvisor", vmRuntimeClassName: "kata-qemu" };
  const hostFor = (
    api: FakeKubernetes,
    config: Partial<typeof names> = names,
  ) =>
    new KubernetesBackend(
      { ...testConfig(NS, INSTALLATION), ...config },
      api.asClient(),
      testResolver,
    );
  const runtimeClassOf = (api: FakeKubernetes) =>
    (
      api.objects.get(`${NS}/pods/${podName}`)?.spec as
        | { runtimeClassName?: string }
        | undefined
    )?.runtimeClassName;

  test.each([
    ["default", undefined],
    ["standard", "gvisor"],
    ["highest", "kata-qemu"],
  ] as const)("a %s launch is created under %s", async (runtime, className) => {
    const api = new FakeKubernetes();
    await hostFor(api).ensureExecution(intentFor({ runtime }).intent);
    expect(runtimeClassOf(api)).toBe(className);
  });

  test("a launch of the highest runtime, with no highest name, builds nothing and spends no nonce", async () => {
    const api = new FakeKubernetes();
    const { intent, issued } = intentFor({ runtime: "highest" });
    const host = hostFor(api, { runtimeClassName: "gvisor" });
    await expect(host.ensureExecution(intent)).rejects.toBeInstanceOf(
      HighestRuntimeUnavailableError,
    );
    expect(issued).toHaveLength(0);
    expect(api.calls.filter((call) => call.verb === "create")).toEqual([]);
    await expect(host.assertReplaceable(intent)).rejects.toBeInstanceOf(
      HighestRuntimeUnavailableError,
    );
  });

  test("a Pod is current for the runtime it was launched for, however the host reads it", async () => {
    const api = new FakeKubernetes();
    const host = hostFor(api);
    const { intent } = intentFor({ runtime: "highest" });
    await host.ensureExecution(intent);
    api.setPhase(NS, podName, "Running");
    expect((await host.inspect(intent)).stale).toBeUndefined();
    expect((await host.listManaged()).map((m) => m.current)).toEqual([true]);
    expect((await host.ensureExecution(intent)).created).toBe(false);
  });

  test("a Pod launched in another runtime than the launch asks for is replaced, not adopted, even under the same RuntimeClass name", async () => {
    const api = new FakeKubernetes();
    const same = { runtimeClassName: "gvisor", vmRuntimeClassName: "gvisor" };
    const host = hostFor(api, same);
    const standard = intentFor({ runtime: "standard" }).intent;
    const first = await host.ensureExecution(standard);
    api.setPhase(NS, podName, "Running");
    const again = await host.ensureExecution({
      ...standard,
      runtime: "highest",
    });
    expect(again.created).toBe(true);
    expect(again.providerRef).not.toBe(first.providerRef);
  });

  test("a running Pod reads as stale when the name of its runtime changes, and when the highest name is taken away", async () => {
    const api = new FakeKubernetes();
    const { intent } = intentFor({ runtime: "highest" });
    await hostFor(api).ensureExecution(intent);
    api.setPhase(NS, podName, "Running");
    expect(
      (
        await hostFor(api, {
          ...names,
          vmRuntimeClassName: "kata-clh",
        }).inspect(intent)
      ).stale,
    ).toBe(true);
    const without = hostFor(api, { runtimeClassName: "gvisor" });
    expect((await without.inspect(intent)).stale).toBe(true);
    // Replacing it would put the worker in a weaker fence: refused, and the
    // running Pod is left where it is.
    await expect(without.ensureExecution(intent)).rejects.toBeInstanceOf(
      HighestRuntimeUnavailableError,
    );
    expect(api.calls.filter((call) => call.verb === "delete")).toEqual([]);
  });

  test("the name of the standard runtime moving does not touch a Pod of the highest, nor the highest's a standard one", async () => {
    const api = new FakeKubernetes();
    await hostFor(api).ensureExecution(
      intentFor({ runtime: "highest" }).intent,
    );
    api.setPhase(NS, podName, "Running");
    const moved = hostFor(api, { ...names, runtimeClassName: "gvisor-2" });
    expect((await moved.inspect(intentFor().intent)).stale).toBeUndefined();

    const other = new FakeKubernetes();
    await hostFor(other).ensureExecution(
      intentFor({ runtime: "standard" }).intent,
    );
    other.setPhase(NS, podName, "Running");
    const vmMoved = hostFor(other, {
      ...names,
      vmRuntimeClassName: "kata-clh",
    });
    expect((await vmMoved.inspect(intentFor().intent)).stale).toBeUndefined();
  });

  test("a Pod from before the runtime was recorded is judged as a standard one", async () => {
    const api = new FakeKubernetes();
    const host = hostFor(api);
    const { intent } = intentFor();
    await host.ensureExecution(intent);
    api.setPhase(NS, podName, "Running");
    const annotations = api.objects.get(`${NS}/pods/${podName}`)?.metadata
      .annotations as Record<string, string> | undefined;
    if (annotations === undefined) throw new Error("no pod");
    delete annotations[ANNOTATIONS.runtime];
    expect((await host.inspect(intent)).stale).toBeUndefined();
    expect((await host.listManaged()).map((m) => m.current)).toEqual([true]);
    expect((await host.ensureExecution(intent)).created).toBe(false);
  });
});

describe("listManaged", () => {
  test("lists a Pod as current under this host's contract, and as not current under an older stamp", async () => {
    const { api, backend } = setup();
    const { intent } = intentFor();
    await backend.ensureExecution(intent);
    api.setPhase(NS, podName, "Running");

    expect(await backend.listManaged()).toEqual([
      {
        current: true,
        executionId: "exec-1",
        generation: 1,
        providerRef: expect.any(String),
        sessionId: intent.sessionId,
        state: "running",
      },
    ]);

    const annotations = api.objects.get(`${NS}/pods/${podName}`)?.metadata
      .annotations as Record<string, string> | undefined;
    if (annotations === undefined) throw new Error("no pod");
    annotations[ANNOTATIONS.isolation] = "2:83f1edc3b6cd4f37";
    expect((await backend.listManaged()).map((m) => m.current)).toEqual([
      false,
    ]);
  });

  test("resolves the proxy's name once for a listing, however many Pods it lists", async () => {
    const asked: string[] = [];
    const api = new FakeKubernetes();
    const backend = new KubernetesBackend(
      testConfig(NS, INSTALLATION),
      api.asClient(),
      async (host) => {
        asked.push(host);
        return [TEST_PROXY_ADDRESS];
      },
    );
    await backend.ensureExecution(intentFor().intent);
    await backend.ensureExecution(
      intentFor({
        executionId: "exec-2",
        operationId: "op-2",
        sessionId: crypto.randomUUID(),
      }).intent,
    );
    asked.length = 0;

    expect((await backend.listManaged()).map((m) => m.current)).toEqual([
      true,
      true,
    ]);
    expect(asked).toHaveLength(1);
  });

  test("a proxy name that stops resolving is judged by its last address; one never resolved lists no Pod as current", async () => {
    const api = new FakeKubernetes();
    let resolves = true;
    const backend = new KubernetesBackend(
      testConfig(NS, INSTALLATION),
      api.asClient(),
      async () => {
        if (!resolves) throw new Error("ENOTFOUND");
        return [TEST_PROXY_ADDRESS];
      },
    );
    await backend.ensureExecution(intentFor().intent);
    resolves = false;

    expect((await backend.listManaged()).map((m) => m.current)).toEqual([true]);
    // A host that has never resolved the name has no address to judge by.
    const fresh = new KubernetesBackend(
      testConfig(NS, INSTALLATION),
      api.asClient(),
      async () => {
        throw new Error("ENOTFOUND");
      },
    );
    expect((await fresh.listManaged()).map((m) => m.current)).toEqual([false]);
  });
});

describe("egress proxy hand-off", () => {
  function withResolver(resolveHost: HostResolver) {
    const api = new FakeKubernetes();
    const backend = new KubernetesBackend(
      testConfig(NS, INSTALLATION),
      api.asClient(),
      resolveHost,
    );
    return { api, backend };
  }

  async function hostAliasesOf(api: FakeKubernetes): Promise<unknown> {
    const pod = await api.get(NS, "pods", podName);
    return (pod?.spec as { hostAliases?: unknown } | undefined)?.hostAliases;
  }

  test("each launch resolves the proxy's name and hands the Pod its address, not a resolver", async () => {
    const asked: string[] = [];
    const { api, backend } = withResolver(async (host) => {
      asked.push(host);
      return [TEST_PROXY_ADDRESS];
    });
    await backend.ensureExecution(intentFor().intent);
    expect(asked).toEqual(["egress-proxy"]);
    expect(await hostAliasesOf(api)).toEqual([
      { hostnames: ["egress-proxy"], ip: TEST_PROXY_ADDRESS },
    ]);
    const pod = (await api.get(NS, "pods", podName)) as unknown as {
      spec: { dnsPolicy: string };
    };
    expect(pod.spec.dnsPolicy).toBe("None");
  });

  test("a proxy Service that moved leaves running Pods stale, and the next launch replaces them", async () => {
    let address = "10.96.0.10";
    const { api, backend } = withResolver(async () => [address]);
    const { intent } = intentFor();
    const first = await backend.ensureExecution(intent);
    api.setPhase(NS, podName, "Running");
    expect((await backend.inspect(intent)).stale).toBeUndefined();

    // The same scheduler sees the move on its next inspect, no launch needed.
    address = "10.96.0.20";
    const moved = await backend.inspect(intent);
    expect(moved).toMatchObject({ networkMoved: true, stale: true });
    expect(moved.settingsOnly).toBeUndefined();

    const again = await backend.ensureExecution(intent);
    expect(again.created).toBe(true);
    expect(again.providerRef).not.toBe(first.providerRef);
    expect(await hostAliasesOf(api)).toEqual([
      { hostnames: ["egress-proxy"], ip: "10.96.0.20" },
    ]);
  });

  test("an inspect whose lookup fails judges by the last address instead of failing", async () => {
    let fail = false;
    const { api, backend } = withResolver(async () => {
      if (fail) throw new Error("EAI_AGAIN");
      return [TEST_PROXY_ADDRESS];
    });
    const { intent } = intentFor();
    await backend.ensureExecution(intent);
    api.setPhase(NS, podName, "Running");
    fail = true;
    const observed = await backend.inspect(intent);
    expect(observed.state).toBe("running");
    expect(observed.stale).toBeUndefined();
  });

  test("an inspect with no address resolved yet fails rather than guess", async () => {
    const { api, backend } = withResolver(async () => [TEST_PROXY_ADDRESS]);
    const { intent } = intentFor();
    await backend.ensureExecution(intent);
    const fresh = new KubernetesBackend(
      testConfig(NS, INSTALLATION),
      api.asClient(),
      async () => {
        throw new Error("EAI_AGAIN");
      },
    );
    await expect(fresh.inspect(intent)).rejects.toThrow("does not resolve");
  });

  test("a replacement is refused up front when the proxy does not resolve", async () => {
    let addresses = [TEST_PROXY_ADDRESS];
    const { backend } = withResolver(async () => addresses);
    const { intent } = intentFor();
    await backend.ensureExecution(intent);
    addresses = [];
    await expect(backend.assertReplaceable(intent)).rejects.toThrow(
      "it must name a Service with one ClusterIP",
    );
  });

  test.each([
    [[], "no address"],
    [["10.244.0.7", "10.244.1.9"], "10.244.0.7, 10.244.1.9"],
  ])(
    "refuses a name that is not one ClusterIP (%p) before spending a nonce",
    async (addresses, named) => {
      const { backend } = withResolver(async () => addresses);
      const { intent, issued } = intentFor();
      await expect(backend.ensureExecution(intent)).rejects.toThrow(
        `resolves to ${named}; it must name a Service with one ClusterIP`,
      );
      expect(issued).toEqual([]);
    },
  );

  test("a name that does not resolve fails the launch before a nonce", async () => {
    const { backend } = withResolver(async () => {
      throw new Error("ENOTFOUND");
    });
    const { intent, issued } = intentFor();
    await expect(backend.ensureExecution(intent)).rejects.toThrow(
      "Egress proxy egress-proxy does not resolve",
    );
    expect(issued).toEqual([]);
  });
});

describe("inspect", () => {
  const logReads = (api: FakeKubernetes) =>
    api.calls.filter((c) => c.verb === "log");

  test("an OOM-killed worker reports its reason, exit code and log tail", async () => {
    const { api, backend } = setup();
    const { intent } = intentFor();
    await backend.ensureExecution(intent);
    api.setPhase(NS, podName, "Failed", {
      containerStatuses: [
        {
          name: "worker",
          state: { terminated: { exitCode: 137, reason: "OOMKilled" } },
        },
      ],
    });
    api.logs.set(podName, "booting\nallocating\n");
    expect(await backend.inspect(intent)).toMatchObject({
      exitCode: 137,
      logTail: "booting\nallocating\n",
      state: "terminated",
      terminationReason: "OOMKilled",
    });
    expect(logReads(api)).toEqual([
      {
        body: { container: "worker", limitBytes: 65_536, tailLines: 200 },
        kind: "pods",
        name: podName,
        verb: "log",
      },
    ]);
  });

  test("the Pod's own reason wins over its container's, and passes through", async () => {
    const { api, backend } = setup();
    const { intent } = intentFor();
    await backend.ensureExecution(intent);
    api.setPhase(NS, podName, "Failed", {
      containerStatuses: [
        {
          name: "worker",
          state: { terminated: { exitCode: 137, reason: "Error" } },
        },
      ],
      reason: "Evicted",
    });
    expect(await backend.inspect(intent)).toMatchObject({
      exitCode: 137,
      terminationReason: "Evicted",
    });
    api.setPhase(NS, podName, "Failed", { reason: "DeadlineExceeded" });
    const observed = await backend.inspect(intent);
    expect(observed.terminationReason).toBe("DeadlineExceeded");
    expect(observed.exitCode).toBeUndefined();
  });

  test("a worker whose container waits to be created is the kubelet's to retry", async () => {
    const { api, backend } = setup();
    const { intent } = intentFor();
    await backend.ensureExecution(intent);
    const waiting = (reason: string, message: string) => ({
      containerStatuses: [
        { name: "worker", state: { waiting: { message, reason } } },
      ],
    });
    for (const [reason, message] of [
      ["CreateContainerError", "failed to reserve container name"],
      ["CreateContainerError", "cannot load seccomp profile"],
      ["CreateContainerConfigError", 'secret "nonce" not found'],
      ["ContainerCreating", ""],
    ] as const) {
      api.setPhase(NS, podName, "Pending", waiting(reason, message));
      const pending = await backend.inspect(intent);
      expect(pending.state).toBe("pending");
      expect(pending.terminationReason).toBeUndefined();
    }
  });

  test("a Pending Pod the scheduler found no node for says so, in the scheduler's words", async () => {
    const { api, backend } = setup();
    const { intent } = intentFor();
    await backend.ensureExecution(intent);
    const message =
      "0/1 nodes are available: 1 Insufficient memory. preemption: 0/1 nodes are available: 1 No preemption victims found for incoming pod.";
    api.setPhase(NS, podName, "Pending", {
      conditions: [
        {
          message,
          reason: "Unschedulable",
          status: "False",
          type: "PodScheduled",
        },
      ],
    });
    const observed = await backend.inspect(intent);
    expect(observed.state).toBe("pending");
    expect(observed.unschedulable).toEqual({ message });

    // Placed and pulling its image: pending, with room.
    api.setPhase(NS, podName, "Pending", {
      conditions: [{ status: "True", type: "PodScheduled" }],
    });
    expect((await backend.inspect(intent)).unschedulable).toBeUndefined();
  });

  test("a worker that succeeded reports its reason and has no log read", async () => {
    const { api, backend } = setup();
    const { intent } = intentFor();
    await backend.ensureExecution(intent);
    api.logs.set(podName, "done\n");
    api.setPhase(NS, podName, "Succeeded", {
      containerStatuses: [
        {
          name: "worker",
          state: { terminated: { exitCode: 0, reason: "Completed" } },
        },
      ],
    });
    const observed = await backend.inspect(intent);
    expect(observed).toMatchObject({
      exitCode: 0,
      terminationReason: "Completed",
    });
    expect(observed.logTail).toBeUndefined();
    api.setPhase(NS, podName, "Running");
    expect(await backend.inspect(intent)).not.toHaveProperty(
      "terminationReason",
    );
    expect(logReads(api)).toEqual([]);
  });

  test("the exit code is the worker container's, not an injected container listed first", async () => {
    const { api, backend } = setup();
    const { intent } = intentFor();
    await backend.ensureExecution(intent);
    api.setPhase(NS, podName, "Failed", {
      containerStatuses: [
        {
          name: "istio-proxy",
          state: { terminated: { exitCode: 0, reason: "Completed" } },
        },
        {
          name: "worker",
          state: { terminated: { exitCode: 137, reason: "OOMKilled" } },
        },
      ],
    });
    expect(await backend.inspect(intent)).toMatchObject({
      exitCode: 137,
      terminationReason: "OOMKilled",
    });
  });

  test("the exit code is the worker container's, not the last container listed", async () => {
    const { api, backend } = setup();
    const { intent } = intentFor();
    await backend.ensureExecution(intent);
    api.setPhase(NS, podName, "Failed", {
      containerStatuses: [
        {
          name: "worker",
          state: { terminated: { exitCode: 137, reason: "OOMKilled" } },
        },
        {
          name: "zz-injected",
          state: { terminated: { exitCode: 0, reason: "Completed" } },
        },
      ],
    });
    expect(await backend.inspect(intent)).toMatchObject({
      exitCode: 137,
      terminationReason: "OOMKilled",
    });
  });

  test("no exit code is read from a Pod without a worker container status", async () => {
    const { api, backend } = setup();
    const { intent } = intentFor();
    await backend.ensureExecution(intent);
    api.setPhase(NS, podName, "Failed", {
      containerStatuses: [
        {
          name: "istio-proxy",
          state: { terminated: { exitCode: 0, reason: "Completed" } },
        },
      ],
    });
    const observed = await backend.inspect(intent);
    expect(observed).not.toHaveProperty("exitCode");
    expect(observed).not.toHaveProperty("terminationReason");
  });

  test("keeps the last lines, then the last 8 KiB of them", async () => {
    const { api, backend } = setup();
    const { intent } = intentFor();
    await backend.ensureExecution(intent);
    api.setPhase(NS, podName, "Failed");
    const lines = Array.from(
      { length: 300 },
      (_, i) => `line ${i} ${"x".repeat(60)}\n`,
    );
    api.logs.set(podName, lines.join(""));
    const tail = (await backend.inspect(intent)).logTail ?? "";
    expect(new TextEncoder().encode(tail).length).toBe(8 * 1024);
    expect(tail.endsWith(lines[299] as string)).toBe(true);
    expect(tail).not.toContain("line 99 ");
  });

  test("long lines that fill the read are read again fewer at a time, so the end survives", async () => {
    const { api, backend } = setup();
    const { intent } = intentFor();
    await backend.ensureExecution(intent);
    api.setPhase(NS, podName, "Failed");
    const noise = Array.from({ length: 250 }, () => `${"n".repeat(1_000)}\n`);
    api.logs.set(podName, `${noise.join("")}fatal: out of disk\n`);
    const tail = (await backend.inspect(intent)).logTail ?? "";
    expect(tail.endsWith("fatal: out of disk\n")).toBe(true);
    expect(new TextEncoder().encode(tail).length).toBe(8 * 1024);
    expect(
      logReads(api).map((c) => (c.body as { tailLines: number }).tailLines),
    ).toEqual([200, 20]);
  });

  test("a last line longer than a read keeps its start and says its end is lost", async () => {
    const { api, backend } = setup();
    const { intent } = intentFor();
    await backend.ensureExecution(intent);
    api.setPhase(NS, podName, "Failed");
    api.logs.set(podName, `start ${"x".repeat(100_000)} the end\n`);
    const tail = (await backend.inspect(intent)).logTail ?? "";
    expect(tail).toStartWith("start xxx");
    expect(tail).not.toContain("the end");
    expect(tail).toEndWith(
      "[log tail cut: the last line is longer than 65536 bytes; its end was not read]\n",
    );
    expect(new TextEncoder().encode(tail).length).toBeLessThan(8 * 1024 + 100);
    expect(
      logReads(api).map((c) => (c.body as { tailLines: number }).tailLines),
    ).toEqual([200, 20, 1]);
  });

  test("a log that cannot be read costs the tail, not the inspect", async () => {
    const { api, backend } = setup();
    const { intent } = intentFor();
    await backend.ensureExecution(intent);
    api.setPhase(NS, podName, "Failed");
    api.failures.push({
      error: new KubernetesApiError(403, "GET", "log", "forbidden"),
      kind: "pods",
      verb: "log",
    });
    const observed = await backend.inspect(intent);
    expect(observed.state).toBe("terminated");
    expect(observed.logTail).toBeUndefined();
  });

  test("reads the log of nothing but a worker of this installation", async () => {
    const { api, backend } = setup();
    const { intent } = intentFor();
    await backend.ensureExecution(intent);
    api.setPhase(NS, podName, "Failed");
    api.logs.set(podName, "token=[REDACTED]");
    const stored = api.objects.get(`${NS}/pods/${podName}`);
    (stored?.metadata.labels as Record<string, string>)[
      "app.kubernetes.io/component"
    ] = "api";
    expect((await backend.inspect(intent)).logTail).toBeUndefined();
    expect(logReads(api)).toEqual([]);
  });
});

describe("terminate", () => {
  test("deletes with the inspected Pod's UID as a precondition, and its Secret", async () => {
    const { api, backend } = setup();
    const { intent } = intentFor();
    const { providerRef } = await backend.ensureExecution(intent);
    expect(await backend.terminate(intent, { providerRef })).toEqual({
      outcome: "terminated",
      providerRef,
    });
    const deletes = api.calls.filter((c) => c.verb === "delete");
    expect(deletes[0]).toMatchObject({
      body: { gracePeriodSeconds: 1, uid: providerRef },
      kind: "pods",
    });
    expect(await api.list(NS, "secrets")).toEqual([]);
  });

  test("a Pod replaced after the inspect is reported and left running", async () => {
    const { api, backend } = setup();
    const { intent } = intentFor();
    const { providerRef } = await backend.ensureExecution(intent);
    const replacement = api.replace(NS, "pods", podName);
    expect(await backend.terminate(intent, { providerRef })).toEqual({
      foundProviderRef: replacement,
      outcome: "provider_mismatch",
    });
    expect((await api.get(NS, "pods", podName))?.metadata.uid).toBe(
      replacement,
    );
  });

  test("a Pod replaced between the read and the delete is saved by the precondition", async () => {
    const { api, backend } = setup();
    const { intent } = intentFor();
    await backend.ensureExecution(intent);
    let replacement = "";
    const get = api.get.bind(api);
    let reads = 0;
    api.get = async (namespace, kind, name) => {
      const found = await get(namespace, kind, name);
      if (kind === "pods") reads += 1;
      if (kind === "pods" && reads === 1) {
        replacement = api.replace(NS, "pods", podName);
      }
      return found;
    };
    expect(await backend.terminate(intent)).toEqual({
      foundProviderRef: replacement,
      outcome: "provider_mismatch",
    });
    expect((await get(NS, "pods", podName))?.metadata.uid).toBe(replacement);
  });

  test("another generation is reported and left alone", async () => {
    const { api, backend } = setup();
    const { intent } = intentFor();
    await backend.ensureExecution({ ...intent, generation: 2 });
    expect(await backend.terminate(intent)).toEqual({
      foundGeneration: 2,
      outcome: "generation_mismatch",
    });
    expect(await api.list(NS, "pods")).toHaveLength(1);
  });
});

describe("workspaces", () => {
  test("lists by label, and removes only an unused claim of the named session", async () => {
    const { api, backend } = setup();
    const { intent } = intentFor();
    await backend.ensureExecution(intent);
    const [workspace] = await backend.listWorkspaces();
    expect(workspace).toMatchObject({
      ageFixed: true,
      id: workspaceClaimNameFor(intent.sessionId, CLAIM_NAMING),
      sessionId: intent.sessionId,
    });
    const id = workspace?.id as string;
    expect(
      await backend.removeWorkspace(id, { sessionId: "someone-else" }),
    ).toEqual({ outcome: "not_ours" });
    expect(await backend.removeWorkspace(id)).toEqual({ outcome: "in_use" });
    await backend.terminate(intent);
    expect(await backend.removeWorkspace(id)).toEqual({ outcome: "removed" });
    expect(await backend.removeWorkspace(id)).toEqual({ outcome: "absent" });
    expect(await api.list(NS, "persistentvolumeclaims")).toEqual([]);
  });

  test.each([0, 1, 2])(
    "a deadline that passes after %i requests ends the removal there, the claim left as it is",
    async (allowed) => {
      const { api, backend } = setup();
      const { intent } = intentFor();
      await backend.ensureExecution(intent);
      await backend.terminate(intent);
      const claims = await api.list(NS, "persistentvolumeclaims");
      const id = claims[0]?.metadata.name as string;
      const before = api.calls.length;
      let asked = 0;

      await expect(
        backend.removeWorkspace(
          id,
          { sessionId: intent.sessionId },
          {
            throwIfAborted() {
              if (asked === allowed) throw new Error("past its time");
              asked += 1;
            },
          },
        ),
      ).rejects.toThrow("past its time");

      expect(api.calls.slice(before)).toHaveLength(allowed);
      expect(await api.list(NS, "persistentvolumeclaims")).toEqual(claims);
    },
  );

  test("a claim without the annotation is not listed as made under the fixed age", async () => {
    const { api, backend } = setup();
    const claim = workspaceClaimFor(
      testConfig(NS, INSTALLATION),
      intentFor().intent.sessionId,
    ) as { metadata: { annotations: Record<string, string> } };
    delete claim.metadata.annotations[ANNOTATIONS.gcAge];
    await api.asClient().create(NS, "persistentvolumeclaims", claim as never);
    expect(
      (await backend.listWorkspaces()).map(({ ageFixed }) => ageFixed),
    ).toEqual([false]);
  });

  test("an existing claim is found by the configured prefix, and only by it", async () => {
    const api = new FakeKubernetes();
    const backendFor = (volumeNamePrefix: string) =>
      new KubernetesBackend(
        { ...testConfig(NS, INSTALLATION), volumeNamePrefix },
        api.asClient(),
        testResolver,
      );
    const { intent } = intentFor();
    const names = async () =>
      (await api.list(NS, "persistentvolumeclaims"))
        .map((claim) => claim.metadata.name)
        .sort();
    const other = `other-ws-${INSTALLATION}-${intent.sessionId}`;
    const own = `werft-ws-${INSTALLATION}-${intent.sessionId}`;

    await backendFor("other-ws-").ensureExecution(intent);
    expect(await names()).toEqual([other]);

    await backendFor("werft-ws-").ensureExecution({
      ...intent,
      executionId: "exec-2",
    });
    expect(await names()).toEqual([other, own].sort());

    await backendFor("other-ws-").ensureExecution({
      ...intent,
      executionId: "exec-3",
    });
    expect(await names()).toEqual([other, own].sort());
    const pods = await api.list(NS, "pods");
    const mounted = pods.map(
      (pod) =>
        (
          pod as unknown as {
            spec: {
              volumes: Array<{ persistentVolumeClaim?: { claimName: string } }>;
            };
          }
        ).spec.volumes[0]?.persistentVolumeClaim?.claimName,
    );
    expect(mounted.sort()).toEqual([other, own, other].sort());
  });

  test("a removal names no namespace but this one or the previous one", async () => {
    const { backend } = setup();
    expect(await backend.removeWorkspace("elsewhere/werft-ws-x")).toEqual({
      outcome: "not_ours",
    });
  });

  test("a claim made just now is listed with its date; the scheduler judges its age", async () => {
    const api = new FakeKubernetes();
    const backend = new KubernetesBackend(
      testConfig(NS, INSTALLATION),
      api.asClient(),
      testResolver,
    );
    const { intent } = intentFor();
    const before = Date.now();
    await backend.ensureExecution(intent);
    const listed = await backend.listWorkspaces();
    expect(listed.map((w) => w.sessionId)).toEqual([intent.sessionId]);
    expect(listed[0]?.createdAt.getTime()).toBeGreaterThanOrEqual(
      before - 1_000,
    );
  });
});

describe("moved to another namespace", () => {
  const OLD = "werft";

  /** A session launched before the move, its worker running in OLD. */
  async function moved() {
    const api = new FakeKubernetes();
    const before = new KubernetesBackend(
      testConfig(OLD, INSTALLATION),
      api.asClient(),
      testResolver,
    );
    const old = intentFor();
    await before.ensureExecution(old.intent);
    api.setPhase(OLD, podName, "Running");
    const backend = new KubernetesBackend(
      { ...testConfig(NS, INSTALLATION), previousNamespace: OLD },
      api.asClient(),
      testResolver,
    );
    return { api, backend, old: old.intent };
  }
  const claimOf = (sessionId: string) =>
    workspaceClaimNameFor(sessionId, CLAIM_NAMING);
  const names = async (
    api: FakeKubernetes,
    namespace: string,
    kind: "pods" | "persistentvolumeclaims",
  ) => (await api.list(namespace, kind)).map((o) => o.metadata.name).sort();

  test("the running worker in the previous namespace is still seen and stopped", async () => {
    const { api, backend, old } = await moved();
    expect(await backend.listManaged()).toMatchObject([
      { executionId: old.executionId, state: "running" },
    ]);
    expect(await backend.inspect(old)).toMatchObject({
      found: true,
      state: "running",
    });
    expect((await backend.terminate(old)).outcome).toBe("terminated");
    expect(await api.list(OLD, "pods")).toEqual([]);
    expect(await api.list(OLD, "secrets")).toEqual([]);
  });

  test("a session whose workspace is there launches there; a new one launches here", async () => {
    const { api, backend, old } = await moved();
    await backend.terminate(old);
    const next = { ...old, generation: 2 };
    expect((await backend.ensureExecution(next)).created).toBe(true);
    expect(await names(api, OLD, "pods")).toEqual([
      podNameFor(next, INSTALLATION),
    ]);
    const fresh = intentFor({
      executionId: "exec-new",
      sessionId: crypto.randomUUID(),
    }).intent;
    await backend.ensureExecution(fresh);
    expect(await names(api, NS, "pods")).toEqual([
      podNameFor(fresh, INSTALLATION),
    ]);
    expect(await names(api, NS, "persistentvolumeclaims")).toEqual([
      claimOf(fresh.sessionId),
    ]);
    expect(await names(api, OLD, "persistentvolumeclaims")).toEqual([
      claimOf(old.sessionId),
    ]);
  });

  test("a workspace there is listed under its namespace and removed there", async () => {
    const { api, backend, old } = await moved();
    const id = `${OLD}/${claimOf(old.sessionId)}`;
    expect((await backend.listWorkspaces()).map((w) => w.id)).toEqual([id]);
    expect(await backend.removeWorkspace(id)).toEqual({ outcome: "in_use" });
    await backend.terminate(old);
    expect(await backend.removeWorkspace(id)).toEqual({ outcome: "removed" });
    expect(await api.list(OLD, "persistentvolumeclaims")).toEqual([]);
  });

  test("the previous namespace is read while a workspace is left there, and not once it is empty", async () => {
    const { api, backend, old } = await moved();
    await backend.terminate(old);
    await backend.listManaged();
    // A stray made there now is not seen while a workspace keeps it read...
    const stray = (generation: number) =>
      api.create(OLD, "pods", {
        metadata: {
          labels: selectorFor("worker", INSTALLATION, {
            [LABELS.executionId]: "exec-stray",
            [LABELS.generation]: String(generation),
          }),
          name: `stray-${generation}`,
        },
      });
    await stray(1);
    expect((await backend.listManaged()).length).toBe(1);
    await api.delete(OLD, "pods", "stray-1", {
      uid: (await api.get(OLD, "pods", "stray-1"))?.metadata.uid as string,
    });
    // ...and once the workspace goes too, the namespace is let go.
    await backend.removeWorkspace(`${OLD}/${claimOf(old.sessionId)}`);
    expect(await backend.listManaged()).toEqual([]);
    await stray(2);
    expect(await backend.listManaged()).toEqual([]);
    expect(await backend.listWorkspaces()).toEqual([]);
  });

  test("without a previous namespace, nothing there is seen", async () => {
    const { api, old } = await moved();
    const backend = new KubernetesBackend(
      testConfig(NS, INSTALLATION),
      api.asClient(),
      testResolver,
    );
    expect(await backend.listManaged()).toEqual([]);
    expect((await backend.inspect(old)).found).toBe(false);
    expect(await backend.listWorkspaces()).toEqual([]);
  });
});

describe("a worker started ahead of any session", () => {
  const warmName = podNameFor(
    { executionId: "exec-1", generation: 0 },
    INSTALLATION,
  );
  const SESSION = "6c1f8d0e-0000-4000-8000-000000000001";

  async function started(over: Partial<KubernetesBackendConfig> = {}) {
    const api = new FakeKubernetes();
    const backend = new KubernetesBackend(
      { ...testConfig(NS, INSTALLATION), ...over },
      api.asClient(),
      testResolver,
    );
    const { intent } = intentFor({ generation: 0 });
    const warm = { ...intent, sessionId: null, warm: true } as const;
    await backend.ensureWarm(warm);
    api.setPhase(NS, warmName, "Running");
    const pod = async () => {
      const found = await api.get(NS, "pods", warmName);
      if (found === null) throw new Error("no pod");
      return found;
    };
    return { api, backend, intent, pod, warm };
  }

  test("its workspace is its own and goes with it, and nothing on it names a session or holds its node", async () => {
    const { api, backend, pod } = await started();
    const { metadata, spec } = (await pod()) as unknown as {
      metadata: { annotations: object; labels: object };
      spec: {
        containers: Array<{ env: Array<{ name: string }> }>;
        volumes: unknown[];
      };
    };
    expect(spec.volumes).toContainEqual({
      ephemeral: {
        volumeClaimTemplate: {
          spec: workspaceClaimFor(testConfig(NS, INSTALLATION), SESSION).spec,
        },
      },
      name: "workspace",
    });
    expect(api.calls.map((call) => call.kind)).not.toContain(
      "persistentvolumeclaims",
    );
    expect(metadata.labels).not.toHaveProperty([LABELS.sessionId]);
    for (const key of Object.keys(KEEP_NODE_ANNOTATIONS)) {
      expect(metadata.annotations).not.toHaveProperty([key]);
    }
    expect(spec.containers[0]?.env.map((entry) => entry.name)).not.toContain(
      "WORKER_OBJECT_PREFIX",
    );
    expect(await backend.listManaged()).toMatchObject([
      { current: true, generation: 0, sessionId: null, state: "running" },
    ]);
  });

  test("given a session, the same Pod carries what a session's Pod does", async () => {
    const { backend, pod } = await started();
    const before = await pod();

    await backend.markWarmGiven(
      { executionId: "exec-1", generation: 0 },
      SESSION,
    );

    const after = await pod();
    expect(after.metadata.uid).toBe(before.metadata.uid);
    expect(after).toMatchObject(before);
    expect(after.metadata.labels).toMatchObject({
      [LABELS.sessionId]: SESSION,
    });
    expect(after.metadata.annotations).toMatchObject(KEEP_NODE_ANNOTATIONS);
    expect(await backend.listManaged()).toMatchObject([
      { current: true, sessionId: SESSION },
    ]);
  });

  test("rebuilt after it was given, it is the session's from its start, still on a volume of its own", async () => {
    const { api, backend, intent, pod, warm } = await started({
      previousNamespace: "werft",
    });
    await backend.terminate(warm);
    // One of its own waits in the previous namespace; this launch mounts none.
    await api.create(
      "werft",
      "persistentvolumeclaims",
      workspaceClaimFor(
        testConfig("werft", INSTALLATION),
        SESSION,
      ) as Parameters<typeof api.create>[2],
    );
    const given = { ...intent, sessionId: SESSION, warm: true };

    expect((await backend.ensureExecution(given)).created).toBe(true);

    expect((await pod()).metadata.labels).toMatchObject({
      [LABELS.sessionId]: SESSION,
    });
    expect((await pod()).metadata.annotations).toMatchObject(
      KEEP_NODE_ANNOTATIONS,
    );
    expect(await api.list(NS, "persistentvolumeclaims")).toEqual([]);
  });
});

describe("docker sessions", () => {
  const DOCKER_NS = "agents-docker";
  const docker = {
    cpus: 1,
    diskBytes: 8 * 1024 ** 3,
    gateTargets: [],
    image: `registry.local:5000/docker-slot@sha256:${"d".repeat(64)}`,
    memoryBytes: 2 * 1024 ** 3,
    namespace: DOCKER_NS,
    policyDigest: "e".repeat(64),
    startConfigMap: "werft-docker-start-0123456789abcdef",
    storageClass: null,
  };
  const dockerConfig = {
    ...testConfig(NS, INSTALLATION),
    docker,
    vmRuntimeClassName: "kata-qemu",
  };
  function dockerSetup(config: KubernetesBackendConfig = dockerConfig) {
    const api = new FakeKubernetes();
    return {
      api,
      backend: new KubernetesBackend(config, api.asClient(), testResolver),
    };
  }
  const claimOf = (sessionId: string) =>
    workspaceClaimNameFor(sessionId, CLAIM_NAMING);
  const names = async (
    api: FakeKubernetes,
    namespace: string,
    kind: "pods" | "persistentvolumeclaims",
  ) => (await api.list(namespace, kind)).map((o) => o.metadata.name).sort();

  test("a docker launch runs in the docker namespace with its workspace there, and is seen, current and stopped there", async () => {
    const { api, backend } = dockerSetup();
    const { intent } = intentFor({ docker: true });
    expect((await backend.ensureExecution(intent)).created).toBe(true);
    expect(await names(api, DOCKER_NS, "pods")).toEqual([podName]);
    expect(await names(api, DOCKER_NS, "persistentvolumeclaims")).toEqual([
      claimOf(intent.sessionId),
    ]);
    expect(await names(api, NS, "pods")).toEqual([]);
    expect(await names(api, NS, "persistentvolumeclaims")).toEqual([]);
    api.setPhase(DOCKER_NS, podName, "Running");
    expect(await backend.listManaged()).toMatchObject([
      { current: true, executionId: intent.executionId, state: "running" },
    ]);
    const seen = await backend.inspect(intent);
    expect(seen).toMatchObject({ found: true, state: "running" });
    expect("stale" in seen).toBe(false);
    // Ensured again, the same Pod binds.
    expect((await backend.ensureExecution(intent)).created).toBe(false);
    expect((await backend.terminate(intent)).outcome).toBe("terminated");
    expect(await api.list(DOCKER_NS, "pods")).toEqual([]);
  });

  test("a launch without docker stays in the worker namespace and reads nothing of docker", async () => {
    const { api, backend } = dockerSetup();
    const { intent } = intentFor();
    await backend.ensureExecution(intent);
    expect(await names(api, NS, "pods")).toEqual([podName]);
    expect(await names(api, DOCKER_NS, "pods")).toEqual([]);
    expect(await names(api, DOCKER_NS, "persistentvolumeclaims")).toEqual([]);
  });

  test("an installation without docker refuses a docker launch before it makes anything", async () => {
    const { api, backend } = dockerSetup({
      ...testConfig(NS, INSTALLATION),
      vmRuntimeClassName: "kata-qemu",
    });
    const { intent, issued } = intentFor({ docker: true });
    await expect(backend.ensureExecution(intent)).rejects.toThrow(
      DockerPodError,
    );
    await expect(backend.assertReplaceable(intent)).rejects.toThrow(
      DockerPodError,
    );
    expect(issued).toEqual([]);
    expect(await api.list(NS, "persistentvolumeclaims")).toEqual([]);
    expect(await api.list(NS, "pods")).toEqual([]);
  });

  test("a session that moves between docker and not gets a new claim on the other side, keeps the old one, and goes back to it", async () => {
    const { api, backend } = dockerSetup();
    const first = intentFor().intent;
    await backend.ensureExecution(first);
    await backend.terminate(first);
    const claim = claimOf(first.sessionId);
    const second = { ...first, docker: true, generation: 2 };
    await backend.ensureExecution(second);
    await backend.terminate(second);
    // Never removed by a launch: what the old one holds past the last
    // checkpoint is not known to be anywhere else.
    expect(await names(api, NS, "persistentvolumeclaims")).toEqual([claim]);
    expect(await names(api, DOCKER_NS, "persistentvolumeclaims")).toEqual([
      claim,
    ]);
    const third = { ...first, generation: 3 };
    await backend.ensureExecution(third);
    expect(await names(api, NS, "pods")).toEqual([
      podNameFor(third, INSTALLATION),
    ]);
    expect(await names(api, NS, "persistentvolumeclaims")).toEqual([claim]);
    expect(await names(api, DOCKER_NS, "persistentvolumeclaims")).toEqual([
      claim,
    ]);
  });

  test("the workspace reclaim sees a moved session's claims on both sides and removes each once the session leaves them", async () => {
    const { api, backend } = dockerSetup();
    const first = intentFor().intent;
    await backend.ensureExecution(first);
    await backend.terminate(first);
    const second = { ...first, docker: true, generation: 2 };
    await backend.ensureExecution(second);
    const claim = claimOf(first.sessionId);
    const listed = await backend.listWorkspaces();
    expect(listed.map(({ id, sessionId }) => ({ id, sessionId }))).toEqual([
      { id: claim, sessionId: first.sessionId },
      { id: `${DOCKER_NS}/${claim}`, sessionId: first.sessionId },
    ]);
    // As the reclaim asks once the session is stopped: by id and owner.
    const owner = { sessionId: first.sessionId };
    expect(
      await backend.removeWorkspace(`${DOCKER_NS}/${claim}`, owner),
    ).toEqual({ outcome: "in_use" });
    await backend.terminate(second);
    for (const { id } of listed) {
      expect(await backend.removeWorkspace(id, owner)).toEqual({
        outcome: "removed",
      });
    }
    expect(await api.list(NS, "persistentvolumeclaims")).toEqual([]);
    expect(await api.list(DOCKER_NS, "persistentvolumeclaims")).toEqual([]);
  });

  test("a workspace in the docker namespace is listed under it and removed there", async () => {
    const { backend } = dockerSetup();
    const { intent } = intentFor({ docker: true });
    await backend.ensureExecution(intent);
    const id = `${DOCKER_NS}/${claimOf(intent.sessionId)}`;
    expect((await backend.listWorkspaces()).map((w) => w.id)).toEqual([id]);
    expect(await backend.removeWorkspace(id)).toEqual({ outcome: "in_use" });
    await backend.terminate(intent);
    expect(await backend.removeWorkspace(id)).toEqual({ outcome: "removed" });
    expect(await backend.removeWorkspace(`elsewhere/${claimOf("x")}`)).toEqual({
      outcome: "not_ours",
    });
  });

  test("the docker gate's check Pods are no session's worker: not listed, not a sibling generation, not keeping the previous namespace read", async () => {
    const { api, backend } = dockerSetup({
      ...dockerConfig,
      previousNamespace: "werft",
    });
    const gatePod = (namespace: string) =>
      api.create(namespace, "pods", {
        metadata: {
          labels: {
            ...selectorFor("worker", INSTALLATION, {
              [LABELS.executionId]: "exec-1",
              [LABELS.generation]: "7",
            }),
            [LABELS.gate]: "docker",
          },
          name: `gate-${namespace}`,
        },
      });
    for (const namespace of [DOCKER_NS, NS, "werft"]) await gatePod(namespace);
    expect(await backend.listManaged()).toEqual([]);
    expect(
      await backend.terminate({ executionId: "exec-1", generation: 1 }),
    ).toEqual({ outcome: "absent" });
    // The previous namespace was let go: a worker made there now is unseen.
    await api.create("werft", "pods", {
      metadata: {
        labels: selectorFor("worker", INSTALLATION, {
          [LABELS.executionId]: "exec-2",
          [LABELS.generation]: "1",
        }),
        name: "late",
      },
    });
    expect(await backend.listManaged()).toEqual([]);
  });

  const RENAMED = {
    ...dockerConfig,
    docker: { ...docker, namespace: "agents-docker-2" },
    previousDockerNamespace: DOCKER_NS,
  };

  test("once the docker namespace is renamed, a session with a disk in the old one starts in the new one, on a disk of its own there", async () => {
    const { api, backend: before } = dockerSetup();
    const { intent } = intentFor({ docker: true });
    await before.ensureExecution(intent);
    await before.terminate(intent);
    const after = new KubernetesBackend(RENAMED, api.asClient(), testResolver);
    const next = { ...intent, generation: 2 };
    await after.assertReplaceable(next);
    expect((await after.ensureExecution(next)).created).toBe(true);
    const claim = claimOf(intent.sessionId);
    expect(await names(api, "agents-docker-2", "pods")).toEqual([
      podNameFor(next, INSTALLATION),
    ]);
    expect(
      await names(api, "agents-docker-2", "persistentvolumeclaims"),
    ).toEqual([claim]);
    expect(await names(api, DOCKER_NS, "pods")).toEqual([]);
    // The old one is the reclaim's to remove, not a launch's.
    expect((await after.listWorkspaces()).map((w) => w.id)).toEqual([
      `agents-docker-2/${claim}`,
      `${DOCKER_NS}/${claim}`,
    ]);
  });

  test("a launch whose Pod is still in the old docker namespace ends it there before it runs in the new one", async () => {
    const { api, backend: before } = dockerSetup();
    const { intent } = intentFor({ docker: true });
    await before.ensureExecution(intent);
    const after = new KubernetesBackend(RENAMED, api.asClient(), testResolver);
    await expect(
      after.ensureExecution({ ...intent, operationId: "op-other" }),
    ).rejects.toThrow(ExecutionConflictError);
    expect(await names(api, DOCKER_NS, "pods")).toEqual([podName]);

    expect((await after.ensureExecution(intent)).created).toBe(true);

    expect(await names(api, DOCKER_NS, "pods")).toEqual([]);
    expect(await names(api, "agents-docker-2", "pods")).toEqual([podName]);
  });

  test("a replacement checked on one side and launched on the other is not held to the claim it left, now or when it comes back", async () => {
    const { api, backend } = dockerSetup();
    const first = intentFor().intent;
    await backend.ensureExecution(first);
    await backend.terminate(first);
    await backend.assertReplaceable({ ...first, generation: 2 });
    const second = { ...first, docker: true, generation: 2 };
    expect((await backend.ensureExecution(second)).created).toBe(true);
    await backend.terminate(second);
    // Reclaimed while the session was on the other side.
    await backend.removeWorkspace(claimOf(first.sessionId));
    const third = { ...first, generation: 3 };
    expect((await backend.ensureExecution(third)).created).toBe(true);
    expect(await names(api, NS, "pods")).toEqual([
      podNameFor(third, INSTALLATION),
    ]);
  });

  test("a docker namespace that cannot be read is told of, and the other workers and workspaces are still listed; a worker namespace's fails the listing", async () => {
    const { api, backend: writes } = dockerSetup();
    const { intent } = intentFor();
    await writes.ensureExecution(intent);
    const unreadable = new Set([DOCKER_NS]);
    const list = api.list.bind(api);
    api.list = async (namespace, kind, selector) => {
      if (unreadable.has(namespace)) {
        throw new KubernetesApiError(403, "GET", namespace, "Forbidden");
      }
      return list(namespace, kind, selector);
    };
    const told: string[] = [];
    const backend = new KubernetesBackend(
      dockerConfig,
      api.asClient(),
      testResolver,
      (namespace) => told.push(namespace),
    );

    expect(await backend.listManaged()).toMatchObject([
      { executionId: intent.executionId },
    ]);
    expect(await backend.listWorkspaces()).toMatchObject([
      { sessionId: intent.sessionId },
    ]);
    expect(told).toEqual([DOCKER_NS, DOCKER_NS]);

    unreadable.add(NS);
    await expect(backend.listManaged()).rejects.toThrow("Forbidden");
    await expect(backend.listWorkspaces()).rejects.toThrow("Forbidden");
  });

  const UNREADABLE = [
    ["refused", new KubernetesApiError(403, "GET", "pods", "Forbidden")],
    ["timed out", new KubernetesTimeoutError("GET", "pods", 1_000)],
  ] as const;
  const PLACES = [
    ["the docker namespace", dockerConfig],
    [
      "the one docker sessions left",
      {
        ...testConfig(NS, INSTALLATION),
        previousDockerNamespace: DOCKER_NS,
        vmRuntimeClassName: "kata-qemu",
      },
    ],
  ] as const;
  for (const [how, error] of UNREADABLE) {
    for (const [place, config] of PLACES) {
      test(`reading ${place} ${how}: a launch without docker is still seen, stopped and found gone; any other is never taken for gone`, async () => {
        const { api, backend: writes } = dockerSetup();
        const { intent } = intentFor();
        await writes.ensureExecution(intent);
        api.setPhase(NS, podName, "Running");
        const get = api.get.bind(api);
        api.get = async (namespace, kind, name) => {
          if (namespace === DOCKER_NS) throw error;
          return get(namespace, kind, name);
        };
        const list = api.list.bind(api);
        api.list = async (namespace, kind, selector) => {
          if (namespace === DOCKER_NS) throw error;
          return list(namespace, kind, selector);
        };
        const backend = new KubernetesBackend(
          config,
          api.asClient(),
          testResolver,
        );
        const ref = {
          executionId: intent.executionId,
          generation: intent.generation,
        };
        const plain = { ...ref, docker: false };

        expect((await backend.inspect(plain)).state).toBe("running");
        expect((await backend.terminate(plain)).outcome).toBe("terminated");
        expect((await backend.inspect(plain)).found).toBe(false);
        expect(await backend.terminate(plain)).toEqual({ outcome: "absent" });

        for (const other of [{ ...ref, docker: true }, ref]) {
          await expect(backend.inspect(other)).rejects.toBe(error);
          await expect(backend.terminate(other)).rejects.toBe(error);
        }
      });
    }
  }

  test("with docker turned off, a worker left in the old docker namespace is still seen and stopped", async () => {
    const { api, backend: before } = dockerSetup();
    const { intent } = intentFor({ docker: true });
    await before.ensureExecution(intent);
    api.setPhase(DOCKER_NS, podName, "Running");
    const after = new KubernetesBackend(
      {
        ...testConfig(NS, INSTALLATION),
        previousDockerNamespace: DOCKER_NS,
        vmRuntimeClassName: "kata-qemu",
      },
      api.asClient(),
      testResolver,
    );
    expect(await after.listManaged()).toMatchObject([
      { current: false, executionId: intent.executionId },
    ]);
    expect((await after.inspect(intent)).found).toBe(true);
    expect((await after.terminate(intent)).outcome).toBe("terminated");
    const id = `${DOCKER_NS}/${claimOf(intent.sessionId)}`;
    expect((await after.listWorkspaces()).map((w) => w.id)).toEqual([id]);
    expect(await after.removeWorkspace(id)).toEqual({ outcome: "removed" });
  });
});
