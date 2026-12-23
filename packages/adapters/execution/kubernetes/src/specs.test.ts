import { describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import type { WorkerRuntime } from "@werft-ai/contracts";
import { NO_PROXY_VALUE } from "@werft-ai/contracts/execution";
import {
  HighestRuntimeUnavailableError,
  isolationNetworkOf,
  isolationStampOf,
  type LaunchIntent,
  WORKER_LIMITS_PINNED,
} from "@werft-ai/platform";
import type { Pod } from "./client.ts";
import {
  ANNOTATIONS,
  checkoutDirOf,
  cpuQuantity,
  DOCKER_DISK_COMMAND,
  DockerPodError,
  ENV,
  isolationStampFor,
  nonceSecretFor,
  nonceSecretNameOf,
  podDockerOf,
  podFor,
  podNameFor,
  podRuntimeFor,
  podRuntimeOf,
  workerLimitsOfPod,
  workspaceClaimFor,
  workspaceClaimNameFor,
} from "./specs.ts";
import { testConfig } from "./testing/index.ts";

const config = {
  ...testConfig("agents", "prod"),
  workerLimits: { maxTurnSeconds: 900, providerMaxRetries: 3 },
};
const NONCE = "wln_never-in-the-pod";
const intent: LaunchIntent = {
  bootstrapCredentialState: async () => ({ claimed: true }),
  executionId: "exec-1",
  generation: 3,
  image: `worker@sha256:${"c".repeat(64)}`,
  issueBootstrapNonce: async () => NONCE,
  launchSpec: "f".repeat(64),
  operationId: "op-1",
  resources: { cpus: 1.5, memoryBytes: 1024 * 1024 * 1024, pidsLimit: 512 },
  sessionId: "6c1f8d0e-0000-4000-8000-000000000001",
};

type PodShape = {
  metadata: {
    annotations: Record<string, string>;
    labels: Record<string, string>;
    name: string;
  };
  spec: {
    automountServiceAccountToken: boolean;
    containers: Array<{
      env: Array<{
        name: string;
        value?: string;
        valueFrom?: { secretKeyRef?: { key: string; name: string } };
      }>;
      resources: unknown;
      securityContext: unknown;
      volumeMounts: unknown[];
      args?: string[];
    }>;
    restartPolicy: string;
    securityContext: unknown;
    volumes: unknown;
    enableServiceLinks: boolean;
    terminationGracePeriodSeconds: number;
    dnsConfig: unknown;
    dnsPolicy: string;
    hostAliases: unknown;
    affinity?: unknown;
  };
};

const PROXY_ADDRESS = "10.96.12.34";
const pod = podFor(
  config,
  intent,
  "secret-name",
  "fingerprint",
  PROXY_ADDRESS,
) as PodShape;
const [container] = pod.spec.containers;
if (container === undefined) throw new Error("no container");

describe("worker Pod", () => {
  test("adds the declaration only when true and preserves resource identity", () => {
    const makePod = (workspaceEnforcedByStorage?: boolean) =>
      podFor(
        {
          ...config,
          ...(workspaceEnforcedByStorage === undefined
            ? {}
            : { workspaceEnforcedByStorage }),
        },
        intent,
        "secret-name",
        "fingerprint",
        PROXY_ADDRESS,
      ) as PodShape;
    expect(JSON.stringify(makePod(false))).toBe(JSON.stringify(pod));
    expect(JSON.stringify(makePod())).toBe(JSON.stringify(pod));
    for (const workspaceEnforcedByStorage of [false, true]) {
      const declared = { ...config, workspaceEnforcedByStorage };
      expect(workspaceClaimFor(declared, intent.sessionId)).toEqual(
        workspaceClaimFor(config, intent.sessionId),
      );
      expect(isolationStampFor(declared, PROXY_ADDRESS)).toBe(
        isolationStampFor(config, PROXY_ADDRESS),
      );
    }
    const enabled = makePod(true);
    expect(enabled.spec.containers[0]?.env).toContainEqual({
      name: "WORKER_WORKSPACE_ENFORCED_BY_STORAGE",
      value: "true",
    });
    for (const c of enabled.spec.containers) {
      c.env = c.env.filter(
        (entry) => entry.name !== ENV.workspaceEnforcedByStorage,
      );
    }
    expect(enabled).toEqual(pod);
  });

  test("runs non-root on a read-only rootfs with nothing to escalate to", () => {
    expect(container.securityContext).toEqual({
      allowPrivilegeEscalation: false,
      capabilities: { drop: ["ALL"] },
      privileged: false,
      readOnlyRootFilesystem: true,
      runAsNonRoot: true,
      seccompProfile: { type: "RuntimeDefault" },
    });
    expect(pod.spec.securityContext).toEqual({
      fsGroup: 1000,
      runAsGroup: 1000,
      runAsNonRoot: true,
      runAsUser: 1000,
      seccompProfile: { type: "RuntimeDefault" },
    });
    expect(pod.spec.restartPolicy).toBe("Never");
    expect(pod.spec.automountServiceAccountToken).toBe(false);
    expect(pod.spec.enableServiceLinks).toBe(false);
    expect(pod.spec.terminationGracePeriodSeconds).toBe(
      config.stopTimeoutSeconds,
    );
  });

  test("the idle time its launch carries reaches the worker, none without one, and the stamp leaves it out", () => {
    const podOf = (idleTimeoutSeconds?: number) =>
      podFor(
        config,
        idleTimeoutSeconds === undefined
          ? intent
          : { ...intent, idleTimeoutSeconds },
        "secret-name",
        "fingerprint",
        PROXY_ADDRESS,
      ) as PodShape;
    const idleOf = (shape: PodShape) =>
      shape.spec.containers[0]?.env.filter((e) => e.name === ENV.idleTimeout);
    expect(idleOf(podOf(600))).toEqual([
      { name: "WORKER_IDLE_TIMEOUT_SEC", value: "600" },
    ]);
    expect(idleOf(podOf())).toEqual([]);
    expect(podOf(600).metadata.annotations).toEqual(
      podOf(900).metadata.annotations,
    );
    expect(podOf(600).metadata.labels).toEqual(podOf(900).metadata.labels);
  });

  test("asks no DNS server and finds the proxy in its hosts file", () => {
    expect(pod.spec.dnsPolicy).toBe("None");
    expect(pod.spec.dnsConfig).toEqual({ nameservers: ["127.0.0.1"] });
    expect(pod.spec.hostAliases).toEqual([
      { hostnames: ["egress-proxy"], ip: PROXY_ADDRESS },
    ]);
    // The env still names the proxy, as the Docker backend's does.
    expect(container.env.find((e) => e.name === "HTTPS_PROXY")?.value).toBe(
      "http://egress-proxy:3128",
    );
  });

  test("a proxy address change is another isolation stamp", () => {
    expect(isolationStampFor(config, "10.96.0.1")).not.toBe(
      isolationStampFor(config, PROXY_ADDRESS),
    );
    expect(isolationStampFor(config, PROXY_ADDRESS)).toStartWith("2:");
  });

  // Every running Pod carries one of these; a different value marks them all
  // stale at once.
  test("the isolation stamp of this config is pinned", () => {
    expect(isolationStampFor(config, PROXY_ADDRESS)).toBe("2:f8db087b6e473ab1");
  });

  test("names the RuntimeClass only when set, and a set one is another isolation stamp", () => {
    expect("runtimeClassName" in pod.spec).toBe(false);
    const sandboxed = { ...config, runtimeClassName: "gvisor" };
    const placed = podFor(
      sandboxed,
      intent,
      "secret-name",
      "fingerprint",
      PROXY_ADDRESS,
    ) as PodShape & { spec: { runtimeClassName?: string } };
    expect(placed.spec.runtimeClassName).toBe("gvisor");
    expect(isolationStampFor(sandboxed, PROXY_ADDRESS)).not.toBe(
      isolationStampFor(config, PROXY_ADDRESS),
    );
    expect(
      isolationStampFor({ ...config, runtimeClassName: "kata" }, PROXY_ADDRESS),
    ).not.toBe(isolationStampFor(sandboxed, PROXY_ADDRESS));
  });

  describe("the runtime a launch runs in", () => {
    const both = {
      ...config,
      runtimeClassName: "gvisor",
      vmRuntimeClassName: "kata-qemu",
    };
    const classOf = (
      cfg: typeof both | typeof config,
      runtime?: WorkerRuntime,
    ) => {
      const placed = podFor(
        cfg,
        runtime === undefined ? intent : { ...intent, runtime },
        "secret-name",
        "fingerprint",
        PROXY_ADDRESS,
      ) as PodShape & { spec: { runtimeClassName?: string } };
      return placed.spec.runtimeClassName;
    };

    test("default names no RuntimeClass, standard the standard one, highest the highest one", () => {
      expect(classOf(both, "default")).toBeUndefined();
      expect(classOf(both, "standard")).toBe("gvisor");
      expect(classOf(both, "highest")).toBe("kata-qemu");
    });

    test("a Pod of every runtime, the highest one too, stays out of a service mesh", () => {
      for (const runtime of ["default", "standard", "highest"] as const) {
        const placed = podFor(
          both,
          { ...intent, runtime },
          "secret-name",
          "fingerprint",
          PROXY_ADDRESS,
        ) as PodShape;
        expect(placed.metadata.labels["sidecar.istio.io/inject"]).toBe("false");
        expect(placed.metadata.labels["istio.io/dataplane-mode"]).toBe("none");
      }
    });

    test("a launch without a runtime runs standard", () => {
      expect(classOf(both)).toBe("gvisor");
      expect(classOf(config)).toBeUndefined();
    });

    test("standard without a standard name runs on the node's runtime, with the highest name never taken in its place", () => {
      const onlyHighest = { ...config, vmRuntimeClassName: "kata-qemu" };
      expect(classOf(onlyHighest, "standard")).toBeUndefined();
      expect(classOf(onlyHighest, "default")).toBeUndefined();
    });

    test("highest without a highest name builds no Pod and says highest_unavailable", () => {
      const onlyStandard = { ...config, runtimeClassName: "gvisor" };
      for (const cfg of [config, onlyStandard]) {
        const refused = () => classOf(cfg, "highest");
        expect(refused).toThrow(HighestRuntimeUnavailableError);
        expect(refused).toThrow("highest_unavailable");
      }
    });

    test("the Pod records the runtime it was launched for", () => {
      const recorded = (runtime: WorkerRuntime) =>
        (
          podFor(
            both,
            { ...intent, runtime },
            "secret-name",
            "fingerprint",
            PROXY_ADDRESS,
          ) as PodShape
        ).metadata.annotations[ANNOTATIONS.runtime];
      expect(recorded("default")).toBe("default");
      expect(recorded("standard")).toBe("standard");
      expect(recorded("highest")).toBe("highest");
    });

    test("a Pod without the record, or with one this host does not know, ran standard", () => {
      const withRecord = (value?: string) =>
        podRuntimeOf({
          metadata: {
            name: "p",
            ...(value === undefined
              ? {}
              : { annotations: { [ANNOTATIONS.runtime]: value } }),
          },
        } as unknown as Pod);
      expect(withRecord()).toBe("standard");
      expect(withRecord("highest")).toBe("highest");
      expect(withRecord("default")).toBe("default");
      expect(withRecord("microvm")).toBe("standard");
    });

    // What a standard launch's stamp was before the runtime was chosen per
    // launch: the same fields, with the standard name last but for the user
    // namespace. A running Pod carries it, so it may not move.
    const stampBefore = (cfg: typeof both, runtimeClassName: string | null) =>
      isolationStampOf(2, [
        cfg.egressProxyUrl,
        PROXY_ADDRESS,
        cfg.egressCredentialPort,
        cfg.homeDir,
        NO_PROXY_VALUE,
        cfg.tmpfsSizeBytes,
        cfg.user,
        cfg.workspaceDir,
        checkoutDirOf(cfg),
        cfg.objectStore.bucket,
        cfg.objectStore.region,
        cfg.workspaceSizeBytes,
        cfg.workerServiceAccount,
        cfg.stopTimeoutSeconds,
        WORKER_LIMITS_PINNED,
        cfg.ephemeralStorageBytes,
        ...(runtimeClassName === null ? [] : [runtimeClassName]),
      ]);

    test("a standard launch's stamp is the one it had before, with a standard name and without", () => {
      expect(isolationStampFor(config, PROXY_ADDRESS, "standard")).toBe(
        stampBefore(both, null),
      );
      expect(isolationStampFor(both, PROXY_ADDRESS, "standard")).toBe(
        stampBefore(both, "gvisor"),
      );
      // Left out, the launch is standard.
      expect(isolationStampFor(both, PROXY_ADDRESS)).toBe(
        isolationStampFor(both, PROXY_ADDRESS, "standard"),
      );
    });

    test("another runtime, or another name for it, is another stamp", () => {
      const stamps = (["default", "standard", "highest"] as const).map(
        (runtime) => isolationStampFor(both, PROXY_ADDRESS, runtime),
      );
      const standardStamp = isolationStampFor(both, PROXY_ADDRESS, "standard");
      const highestStamp = isolationStampFor(both, PROXY_ADDRESS, "highest");
      expect(new Set(stamps).size).toBe(3);
      expect(stamps[0]).toBe(stampBefore(both, null));
      expect(highestStamp).toBe(stampBefore(both, "kata-qemu"));
      expect(
        isolationStampFor(
          { ...both, vmRuntimeClassName: "kata-clh" },
          PROXY_ADDRESS,
          "highest",
        ),
      ).not.toBe(highestStamp);
      // The highest name is not in the stamp of a launch that does not run in it.
      expect(
        isolationStampFor(
          { ...both, vmRuntimeClassName: "kata-clh" },
          PROXY_ADDRESS,
          "standard",
        ),
      ).toBe(standardStamp);
    });

    test("the Pod carries the stamp of its own runtime", () => {
      for (const runtime of ["default", "standard", "highest"] as const) {
        const placed = podFor(
          both,
          { ...intent, runtime },
          "secret-name",
          "fingerprint",
          PROXY_ADDRESS,
        ) as PodShape;
        expect(placed.metadata.annotations[ANNOTATIONS.isolation]).toBe(
          isolationStampFor(both, PROXY_ADDRESS, runtime),
        );
      }
    });
  });

  test("names hostUsers: false only when the user namespace is on, and then it is another isolation stamp", () => {
    expect("hostUsers" in pod.spec).toBe(false);
    const off = { ...config, userNamespace: false };
    expect(
      JSON.stringify(
        podFor(off, intent, "secret-name", "fingerprint", PROXY_ADDRESS),
      ),
    ).toBe(JSON.stringify(pod));
    expect(isolationStampFor(off, PROXY_ADDRESS)).toBe(
      isolationStampFor(config, PROXY_ADDRESS),
    );
    const isolated = { ...config, userNamespace: true };
    const placed = podFor(
      isolated,
      intent,
      "secret-name",
      "fingerprint",
      PROXY_ADDRESS,
    ) as PodShape & { spec: { hostUsers?: boolean } };
    expect(placed.spec.hostUsers).toBe(false);
    expect(isolationStampFor(isolated, PROXY_ADDRESS)).not.toBe(
      isolationStampFor(config, PROXY_ADDRESS),
    );
  });

  test("a Pod that checked out at the mount's root reads as another stamp", () => {
    // This config's stamp before the checkout moved below the mount.
    expect(isolationStampFor(config, PROXY_ADDRESS)).not.toBe(
      "2:cd68dc934a0853d0",
    );
  });

  test("takes its limits from the intent and its disk from the config, requests equal to limits", () => {
    const limits = {
      cpu: "1500m",
      "ephemeral-storage": String(config.ephemeralStorageBytes),
      memory: String(1024 * 1024 * 1024),
    };
    expect(container.resources).toEqual({ limits, requests: limits });
  });

  test("a memory request under the launch's memory makes the Pod Burstable and changes nothing else; one above it is held to it", () => {
    const at = (memoryRequestBytes: number) =>
      podFor(
        { ...config, memoryRequestBytes },
        intent,
        "secret-name",
        "fingerprint",
        PROXY_ADDRESS,
      ) as PodShape;
    const requested = at(256 * 1024 * 1024);
    const [burst] = requested.spec.containers;
    const limits = (container.resources as { limits: Record<string, string> })
      .limits;
    expect(burst?.resources).toEqual({
      limits,
      requests: { ...limits, memory: String(256 * 1024 * 1024) },
    });
    expect(
      JSON.stringify({
        ...requested,
        spec: {
          ...requested.spec,
          containers: [{ ...burst, resources: container.resources }],
        },
      }),
    ).toBe(JSON.stringify(pod));
    const [over] = at(2 * 1024 * 1024 * 1024).spec.containers;
    expect(over?.resources).toEqual(container.resources);
    // Not part of the boundary: turning it on replaces no running Pod.
    expect(
      isolationStampFor(
        { ...config, memoryRequestBytes: 256 * 1024 * 1024 },
        PROXY_ADDRESS,
      ),
    ).toBe(isolationStampFor(config, PROXY_ADDRESS));
  });

  test("names no priority class unless the classes are set, then the person's for a person's launch or an unknown one and the background one for any other", () => {
    expect("priorityClassName" in pod.spec).toBe(false);
    expect(
      JSON.stringify(
        podFor(
          config,
          { ...intent, forPerson: false },
          "secret-name",
          "fingerprint",
          PROXY_ADDRESS,
        ),
      ),
    ).toBe(JSON.stringify(pod));
    const ranked = {
      ...config,
      priorityClasses: {
        background: "werft-worker-background",
        person: "werft-worker-person",
      },
    };
    const classOf = (forPerson?: boolean) =>
      (
        podFor(
          ranked,
          forPerson === undefined ? intent : { ...intent, forPerson },
          "secret-name",
          "fingerprint",
          PROXY_ADDRESS,
        ) as { spec: { priorityClassName?: string } }
      ).spec.priorityClassName;
    expect([classOf(true), classOf(undefined), classOf(false)]).toEqual([
      "werft-worker-person",
      "werft-worker-person",
      "werft-worker-background",
    ]);
    expect(isolationStampFor(ranked, PROXY_ADDRESS)).toBe(
      isolationStampFor(config, PROXY_ADDRESS),
    );
  });

  test("the isolation stamp leaves the worker limits to the launch", () => {
    const moved = {
      ...config,
      workerLimits: { maxTurnSeconds: 1800, providerMaxRetries: 3 },
    };
    expect(isolationStampFor(moved, PROXY_ADDRESS)).toBe(
      isolationStampFor(config, PROXY_ADDRESS),
    );
  });

  test("starts the worker with the limits its launch was reserved with, and reads them back", () => {
    const limits = { maxTurnSeconds: 300, providerMaxRetries: 0 };
    const podOf = (
      backendConfig: Parameters<typeof podFor>[0],
      launch: LaunchIntent,
    ) =>
      podFor(
        backendConfig,
        launch,
        "secret-name",
        "fingerprint",
        PROXY_ADDRESS,
      ) as PodShape;
    const pinned = podOf(config, {
      ...intent,
      resources: { ...intent.resources, workerLimits: limits },
    });
    const env = pinned.spec.containers[0]?.env ?? [];
    expect(env.find((e) => e.name === ENV.maxTurnSeconds)?.value).toBe("300");
    expect(env.find((e) => e.name === ENV.providerMaxRetries)?.value).toBe("0");
    expect(workerLimitsOfPod(pinned as never)).toEqual(limits);
    // Reserved before the limits were pinned: the host's.
    expect(workerLimitsOfPod(pod as never)).toEqual(config.workerLimits);
    const { workerLimits: _, ...none } = config;
    expect(workerLimitsOfPod(podOf(none, intent) as never)).toBeNull();
  });

  test("the network annotation is a sha256 prefix of the proxy's URL, address and credential port, and the proxy URL's userinfo is not in it", () => {
    const user = randomBytes(6).toString("hex");
    const password = randomBytes(6).toString("hex");
    const expected = createHash("sha256")
      .update(
        JSON.stringify([
          "http://egress-proxy:3128/",
          PROXY_ADDRESS,
          config.egressCredentialPort,
        ]),
      )
      .digest("hex")
      .slice(0, 16);
    expect(isolationNetworkOf(config, PROXY_ADDRESS)).toBe(expected);
    const withUserinfo = {
      ...config,
      egressProxyUrl: `http://${user}:${password}@egress-proxy:3128`,
    };
    expect(isolationNetworkOf(withUserinfo, PROXY_ADDRESS)).toBe(expected);
  });

  test.each([
    ["the proxy's address", () => isolationNetworkOf(config, "10.96.0.1")],
    [
      "the proxy's URL",
      () =>
        isolationNetworkOf(
          { ...config, egressProxyUrl: "http://egress-proxy-2:3128" },
          PROXY_ADDRESS,
        ),
    ],
    [
      "the credential port",
      () =>
        isolationNetworkOf(
          { ...config, egressCredentialPort: config.egressCredentialPort + 1 },
          PROXY_ADDRESS,
        ),
    ],
  ])("a moved %s is another network value", (_, moved) => {
    expect(moved()).not.toBe(isolationNetworkOf(config, PROXY_ADDRESS));
  });

  test.each([
    [
      "the bucket",
      { objectStore: { ...config.objectStore, bucket: "other-bucket" } },
    ],
    [
      "the region",
      { objectStore: { ...config.objectStore, region: "us-east-1" } },
    ],
    [
      "the workspace capacity",
      { workspaceSizeBytes: config.workspaceSizeBytes * 2 },
    ],
    [
      "the disk limit",
      { ephemeralStorageBytes: config.ephemeralStorageBytes * 2 },
    ],
    ["the tmpfs size", { tmpfsSizeBytes: config.tmpfsSizeBytes * 2 }],
  ])("a moved %s is another stamp and the same network value", (_, moved) => {
    const other = { ...config, ...moved };
    expect(isolationStampFor(other, PROXY_ADDRESS)).not.toBe(
      isolationStampFor(config, PROXY_ADDRESS),
    );
    expect(isolationNetworkOf(other, PROXY_ADDRESS)).toBe(
      isolationNetworkOf(config, PROXY_ADDRESS),
    );
  });

  test("a changed disk limit is another isolation stamp", () => {
    expect(
      isolationStampFor(
        { ...config, ephemeralStorageBytes: config.ephemeralStorageBytes * 2 },
        PROXY_ADDRESS,
      ),
    ).not.toBe(isolationStampFor(config, PROXY_ADDRESS));
  });

  test("carries the contract labels and the launch's identity", () => {
    expect(pod.metadata.name).toBe("ap-worker-prod-exec-1-g3");
    expect(pod.metadata.labels).toEqual({
      "werft.generation": "3",
      "werft.installation": "prod",
      "werft.session-execution-id": "exec-1",
      "werft.session-id": intent.sessionId,
      "app.kubernetes.io/component": "worker",
      "app.kubernetes.io/part-of": "werft",
      "istio.io/dataplane-mode": "none",
      "sidecar.istio.io/inject": "false",
    });
    expect(pod.metadata.annotations).toEqual({
      "werft.bootstrap-fingerprint": "fingerprint",
      "werft.isolation": isolationStampFor(config, PROXY_ADDRESS),
      "werft.isolation-network": isolationNetworkOf(config, PROXY_ADDRESS),
      "werft.launch-spec": "f".repeat(64),
      "werft.operation-id": "op-1",
      "werft.runtime": "standard",
      "cluster-autoscaler.kubernetes.io/safe-to-evict": "false",
      "karpenter.sh/do-not-disrupt": "true",
    });
  });

  test("stays out of a service mesh without changing the isolation stamp", () => {
    expect(pod.metadata.labels["sidecar.istio.io/inject"]).toBe("false");
    expect(pod.metadata.labels["istio.io/dataplane-mode"]).toBe("none");
    expect(pod.metadata.annotations["werft.isolation"]).toBe(
      "2:f8db087b6e473ab1",
    );
  });

  test("keeps Cluster Autoscaler and Karpenter off its node and gathers with this installation's workers", () => {
    expect(
      pod.metadata.annotations[
        "cluster-autoscaler.kubernetes.io/safe-to-evict"
      ],
    ).toBe("false");
    expect(pod.metadata.annotations["karpenter.sh/do-not-disrupt"]).toBe(
      "true",
    );
    expect(pod.spec.affinity).toEqual({
      podAffinity: {
        preferredDuringSchedulingIgnoredDuringExecution: [
          {
            podAffinityTerm: {
              labelSelector: {
                matchLabels: {
                  "app.kubernetes.io/component": "worker",
                  "app.kubernetes.io/part-of": "werft",
                  "werft.installation": "prod",
                },
              },
              topologyKey: "kubernetes.io/hostname",
            },
            weight: 100,
          },
        ],
      },
    });
  });

  test("mounts the session's claim and memory-backed /tmp and HOME", () => {
    expect(pod.spec.volumes).toEqual([
      {
        name: "workspace",
        persistentVolumeClaim: {
          claimName: `werft-ws-prod-${intent.sessionId}`,
        },
      },
      {
        emptyDir: { medium: "Memory", sizeLimit: String(16 * 1024 * 1024) },
        name: "tmp",
      },
      {
        emptyDir: { medium: "Memory", sizeLimit: String(16 * 1024 * 1024) },
        name: "home",
      },
    ]);
  });

  test("mounts the claim at workspaceDir and has the worker check out below it", () => {
    expect(container.volumeMounts).toContainEqual({
      mountPath: "/workspace",
      name: "workspace",
    });
    expect(container.env).toContainEqual({
      name: "WORKER_WORKSPACE_DIR",
      value: "/workspace/repo",
    });
  });

  test("reads the nonce from its Secret and never holds it", () => {
    expect(JSON.stringify(pod)).not.toContain(NONCE);
    expect(container.env[0]).toEqual({
      name: "WORKER_BOOTSTRAP_NONCE",
      valueFrom: { secretKeyRef: { key: "nonce", name: "secret-name" } },
    });
    expect(nonceSecretNameOf(pod)).toBe("secret-name");
  });

  test("refuses a CPU limit that rounds to none and limits that are not positive", () => {
    expect(() => cpuQuantity(0.0004)).toThrow("rounds to no CPU limit");
    expect(() =>
      podFor(
        config,
        { ...intent, resources: { ...intent.resources, memoryBytes: 0 } },
        "s",
        "f",
        PROXY_ADDRESS,
      ),
    ).toThrow("memoryBytes");
  });

  test("refuses ids that cannot be part of a Kubernetes name", () => {
    expect(() =>
      podNameFor({ executionId: "Exec_1", generation: 1 }, "prod"),
    ).toThrow("cannot be used in a Kubernetes name");
  });
});

describe("docker session Pod", () => {
  const settings = {
    cpus: 2,
    diskBytes: 8 * 1024 ** 3,
    image: `docker-slot@sha256:${"d".repeat(64)}`,
    memoryBytes: 2 * 1024 ** 3,
    namespace: "agents-docker",
    policyDigest: "e".repeat(64),
    startConfigMap: "werft-docker-start-0123456789abcdef",
    storageClass: "fast" as string | null,
  };
  const dockerConfig = {
    ...config,
    docker: settings,
    namespace: settings.namespace,
    vmRuntimeClassName: "kata-qemu",
  };
  const dockerIntent: LaunchIntent = { ...intent, docker: true };
  type DockerPodShape = Omit<PodShape, "spec"> & {
    spec: Omit<PodShape["spec"], "containers" | "volumes"> & {
      containers: Array<
        PodShape["spec"]["containers"][number] & {
          command?: string[];
          image: string;
          imagePullPolicy: string;
          name: string;
        }
      >;
      initContainers?: Array<
        PodShape["spec"]["containers"][number] & { name: string }
      >;
      runtimeClassName?: string;
      volumes: Array<{ name: string }>;
    };
  };
  const make = (
    cfg: typeof config = dockerConfig,
    launch: LaunchIntent = dockerIntent,
  ) =>
    podFor(
      cfg,
      launch,
      "secret-name",
      "fingerprint",
      PROXY_ADDRESS,
    ) as DockerPodShape;
  const docked = make();
  const slotOf = (shape: DockerPodShape) =>
    shape.spec.containers.find((c) => c.name === "docker");

  test("a launch without docker is the Pod it was, docker settings or not", () => {
    for (const launch of [intent, { ...intent, docker: false }]) {
      expect(
        JSON.stringify(make({ ...config, docker: settings }, launch)),
      ).toBe(JSON.stringify(pod));
    }
    expect(podDockerOf(pod as unknown as Pod)).toBe(false);
  });

  test("runs in the highest level's VM whatever the agent's level, and says it has a slot", () => {
    for (const runtime of ["default", "standard", "highest"] as const) {
      const placed = make(dockerConfig, { ...dockerIntent, runtime });
      expect(placed.spec.runtimeClassName).toBe("kata-qemu");
      expect(placed.metadata.annotations[ANNOTATIONS.runtime]).toBe("highest");
      expect(podRuntimeOf(placed as unknown as Pod)).toBe("highest");
    }
    expect(podRuntimeFor(dockerIntent)).toBe("highest");
    expect(podDockerOf(docked as unknown as Pod)).toBe(true);
  });

  test("the worker keeps its rights and reaches the daemon through the shared socket", () => {
    const [worker] = docked.spec.containers;
    expect(worker?.name).toBe("worker");
    expect(worker?.securityContext).toEqual(container.securityContext);
    expect(worker?.env).toEqual([
      ...container.env,
      { name: "DOCKER_HOST", value: "unix:///run/docker-sock/docker.sock" },
    ]);
    expect(worker?.volumeMounts).toEqual([
      ...container.volumeMounts,
      { mountPath: "/run/docker-sock", name: "docker-sock" },
    ]);
  });

  test("the docker slot is root and privileged, runs the chart's image, and pulls through the proxy", () => {
    const proxyEnv = container.env.filter((e) =>
      /^(https?|no)_proxy$/i.test(e.name),
    );
    expect(proxyEnv).toHaveLength(6);
    expect(slotOf(docked)).toEqual({
      command: ["/bin/sh", "/opt/werft-docker/docker-start.sh"],
      env: [...proxyEnv, { name: "WERFT_DOCKER_SOCKET_GID", value: "1000" }],
      image: settings.image,
      imagePullPolicy: "IfNotPresent",
      name: "docker",
      resources: {
        limits: { cpu: "2000m", memory: String(settings.memoryBytes) },
        requests: { cpu: "2000m", memory: String(settings.memoryBytes) },
      },
      securityContext: { privileged: true, runAsNonRoot: false, runAsUser: 0 },
      volumeMounts: [
        { mountPath: "/run/docker-sock", name: "docker-sock" },
        { mountPath: "/disk", name: "docker-disk" },
        { mountPath: config.workspaceDir, name: "workspace" },
        {
          mountPath: "/opt/werft-docker",
          name: "docker-start",
          readOnly: true,
        },
      ],
    });
  });

  test("one init container makes the disk's XFS image file as the worker: its image and rights, the disk alone, its size its one value", () => {
    expect(docked.spec.initContainers).toEqual([
      {
        command: [
          "/bin/sh",
          "-c",
          'set -e; truncate -s "$WERFT_DOCKER_DISK_BYTES" /disk/docker.img; exec mkfs.xfs -q -f /disk/docker.img',
        ],
        env: [
          {
            name: "WERFT_DOCKER_DISK_BYTES",
            value: String(settings.diskBytes),
          },
        ],
        image: intent.image,
        imagePullPolicy: "IfNotPresent",
        name: "docker-disk",
        resources: {
          limits: { cpu: "2000m", memory: String(settings.memoryBytes) },
          requests: { cpu: "2000m", memory: String(settings.memoryBytes) },
        },
        securityContext: container.securityContext,
        volumeMounts: [{ mountPath: "/disk", name: "docker-disk" }],
      },
    ]);
    expect(pod.spec).not.toHaveProperty("initContainers");
  });

  test("the docker disk is a file system with room for the image file, and no device reaches the Pod", () => {
    const diskOf = (shape: DockerPodShape) =>
      shape.spec.volumes.filter((v) => v.name.startsWith("docker-"));
    const claim = (storageClass: string | null) => ({
      ephemeral: {
        volumeClaimTemplate: {
          spec: {
            accessModes: ["ReadWriteOnce"],
            resources: {
              requests: {
                storage: String(settings.diskBytes + 256 * 1024 * 1024),
              },
            },
            ...(storageClass === null
              ? {}
              : { storageClassName: storageClass }),
            volumeMode: "Filesystem",
          },
        },
      },
      name: "docker-disk",
    });
    const sock = { emptyDir: { medium: "Memory" }, name: "docker-sock" };
    const start = {
      configMap: { name: settings.startConfigMap },
      name: "docker-start",
    };
    expect(diskOf(docked)).toEqual([sock, start, claim("fast")]);
    expect(
      diskOf(
        make({ ...dockerConfig, docker: { ...settings, storageClass: null } }),
      ),
    ).toEqual([sock, start, claim(null)]);
    expect(JSON.stringify(docked)).not.toContain("volumeDevices");
  });

  test("asks for cpu, memory and ephemeral-storage only, as the docker namespace admits", () => {
    for (const c of [
      ...docked.spec.containers,
      ...(docked.spec.initContainers ?? []),
    ]) {
      const { limits, requests } = c.resources as Record<
        string,
        Record<string, string>
      >;
      for (const name of [
        ...Object.keys(limits ?? {}),
        ...Object.keys(requests ?? {}),
      ]) {
        expect(["cpu", "memory", "ephemeral-storage"]).toContain(name);
      }
    }
  });

  test("refuses a docker Pod off the docker namespace or without docker settings", () => {
    expect(() => make({ ...dockerConfig, docker: null })).toThrow(
      DockerPodError,
    );
    expect(() => make({ ...dockerConfig, namespace: "agents" })).toThrow(
      "not the docker namespace agents-docker",
    );
    const left = { ...dockerConfig, previousDockerNamespace: "old-docker" };
    expect(() => make({ ...left, namespace: "old-docker" })).not.toThrow();
    expect(() => make({ ...left, namespace: "agents" })).toThrow(
      DockerPodError,
    );
    expect(() => make({ ...dockerConfig, vmRuntimeClassName: null })).toThrow(
      HighestRuntimeUnavailableError,
    );
  });

  test("its stamp is its own, and moves with every docker setting", () => {
    const stamp = (cfg: typeof config) =>
      isolationStampFor(cfg, PROXY_ADDRESS, "highest", true);
    const base = stamp(dockerConfig);
    expect(docked.metadata.annotations[ANNOTATIONS.isolation]).toBe(base);
    expect(isolationStampFor(dockerConfig, PROXY_ADDRESS, "highest")).not.toBe(
      base,
    );
    expect(stamp({ ...dockerConfig, docker: null })).not.toBe(base);
    const moved = {
      cpus: 3,
      diskBytes: 1,
      image: `docker-slot@sha256:${"a".repeat(64)}`,
      memoryBytes: 1,
      namespace: "agents-docker-2",
      policyDigest: "0".repeat(64),
      startConfigMap: "werft-docker-start-fedcba9876543210",
      storageClass: null,
    } satisfies typeof settings;
    for (const key of Object.keys(moved) as Array<keyof typeof settings>) {
      expect(
        stamp({ ...dockerConfig, docker: { ...settings, [key]: moved[key] } }),
      ).not.toBe(base);
    }
    // The init container's command is no setting: a release that changes it
    // replaces the Pods made with the old one.
    const command = DOCKER_DISK_COMMAND as string[];
    const was = command[2];
    command[2] = `${was} `;
    try {
      expect(stamp(dockerConfig)).not.toBe(base);
    } finally {
      command[2] = was as string;
    }
  });
});

describe("nonce Secret and workspace claim", () => {
  test("the Secret is owned by its Pod and labelled as bootstrap", () => {
    expect(
      nonceSecretFor(
        config,
        intent,
        { name: "pod-a", uid: "uid-a" },
        "pod-a-1234",
        NONCE,
      ),
    ).toEqual({
      apiVersion: "v1",
      immutable: true,
      kind: "Secret",
      metadata: {
        labels: {
          "werft.generation": "3",
          "werft.installation": "prod",
          "werft.session-execution-id": "exec-1",
          "app.kubernetes.io/component": "bootstrap",
          "app.kubernetes.io/part-of": "werft",
        },
        name: "pod-a-1234",
        namespace: "agents",
        ownerReferences: [
          { apiVersion: "v1", kind: "Pod", name: "pod-a", uid: "uid-a" },
        ],
      },
      stringData: { nonce: NONCE },
      type: "Opaque",
    });
  });

  test("the claim asks for the quota and names its StorageClass only when set", () => {
    const claim = workspaceClaimFor(config, intent.sessionId) as {
      metadata: { labels: Record<string, string> };
      spec: Record<string, unknown>;
    };
    expect(claim.metadata.labels).toEqual({
      "werft.installation": "prod",
      "werft.session-id": intent.sessionId,
      "app.kubernetes.io/component": "workspace",
      "app.kubernetes.io/part-of": "werft",
    });
    expect(claim.spec).toEqual({
      accessModes: ["ReadWriteOnce"],
      resources: { requests: { storage: String(64 * 1024 * 1024) } },
      volumeMode: "Filesystem",
    });
    expect(
      (
        workspaceClaimFor(
          { ...config, storageClass: "gp3" },
          intent.sessionId,
        ) as {
          spec: { storageClassName?: string };
        }
      ).spec.storageClassName,
    ).toBe("gp3");
  });

  test("an existing claim is looked up and mounted under the configured prefix, and only that one", () => {
    const named = { ...config, volumeNamePrefix: "legacy-ws-" };
    const expected = `legacy-ws-prod-${intent.sessionId}`;
    expect(workspaceClaimNameFor(intent.sessionId, named)).toBe(expected);
    expect(
      (
        workspaceClaimFor(named, intent.sessionId) as {
          metadata: { name: string };
        }
      ).metadata.name,
    ).toBe(expected);
    const mounted = podFor(
      named,
      intent,
      "secret-name",
      "fingerprint",
      PROXY_ADDRESS,
    ) as PodShape;
    expect(mounted.spec.volumes).toMatchObject([
      { persistentVolumeClaim: { claimName: expected } },
      expect.anything(),
      expect.anything(),
    ]);
    expect(workspaceClaimNameFor(intent.sessionId, config)).toBe(
      `werft-ws-prod-${intent.sessionId}`,
    );
  });
});
