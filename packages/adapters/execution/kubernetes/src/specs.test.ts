import { describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { isolationNetworkOf, type LaunchIntent } from "@werft-ai/platform";
import {
  cpuQuantity,
  ENV,
  isolationStampFor,
  nonceSecretFor,
  nonceSecretNameOf,
  podFor,
  podNameFor,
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
    });
    expect(pod.metadata.annotations).toEqual({
      "werft.bootstrap-fingerprint": "fingerprint",
      "werft.isolation": isolationStampFor(config, PROXY_ADDRESS),
      "werft.isolation-network": isolationNetworkOf(config, PROXY_ADDRESS),
      "werft.launch-spec": "f".repeat(64),
      "werft.operation-id": "op-1",
      "cluster-autoscaler.kubernetes.io/safe-to-evict": "false",
      "karpenter.sh/do-not-disrupt": "true",
    });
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
