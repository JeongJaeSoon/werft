import { describe, expect, test } from "bun:test";
import { dockerPodShape, SHAPE_SESSION_ID } from "./docker-pod-shape.ts";
import {
  bootstrapFingerprintOf,
  DockerPodError,
  nonceSecretNameOf,
  podFor,
  workspaceClaimFor,
  workspaceClaimNameFor,
} from "./specs.ts";
import { testConfig } from "./testing/index.ts";

const docker = {
  cpus: 1,
  diskBytes: 8 * 1024 ** 3,
  image: `docker-slot@sha256:${"d".repeat(64)}`,
  memoryBytes: 2 * 1024 ** 3,
  namespace: "agents-docker",
  policyDigest: "e".repeat(64),
  storageClass: null,
};
const config = {
  ...testConfig("agents", "prod"),
  docker,
  vmRuntimeClassName: "kata-qemu",
};
const options = {
  image: `worker@sha256:${"c".repeat(64)}`,
  proxyAddress: "10.96.0.9",
};

type Item = {
  kind: string;
  metadata: Record<string, unknown> & { name: string; namespace: string };
  stringData?: Record<string, string>;
};

describe("docker Pod shape", () => {
  test("lists the claim, an unowned Secret the Pod reads its nonce from, and the Pod the scheduler makes, all in the docker namespace", () => {
    const list = dockerPodShape(config, options) as {
      kind: string;
      items: Item[];
    };
    expect(list.kind).toBe("List");
    const [claim, secret, pod] = list.items;
    expect(list.items.map((i) => [i.kind, i.metadata.namespace])).toEqual([
      ["PersistentVolumeClaim", "agents-docker"],
      ["Secret", "agents-docker"],
      ["Pod", "agents-docker"],
    ]);
    const placed = { ...config, namespace: "agents-docker" };
    expect(claim).toEqual(
      workspaceClaimFor(placed, SHAPE_SESSION_ID) as unknown as Item,
    );
    expect(claim?.metadata.name).toBe(
      workspaceClaimNameFor(SHAPE_SESSION_ID, config),
    );
    expect("ownerReferences" in (secret?.metadata ?? {})).toBe(false);
    const nonce = secret?.stringData?.nonce ?? "";
    expect(nonceSecretNameOf(pod as never)).toBe(secret?.metadata.name ?? "");
    expect(pod).toEqual(
      podFor(
        placed,
        {
          bootstrapCredentialState: async () => ({ claimed: true }),
          docker: true,
          executionId: "docker-pod-shape",
          generation: 1,
          image: options.image,
          issueBootstrapNonce: async () => nonce,
          launchSpec: null,
          operationId: "docker-pod-shape",
          resources: { cpus: 1, memoryBytes: 1024 ** 3, pidsLimit: 1024 },
          sessionId: SHAPE_SESSION_ID,
        },
        secret?.metadata.name ?? "",
        bootstrapFingerprintOf(nonce),
        options.proxyAddress,
      ) as unknown as Item,
    );
  });

  test("an installation without docker settings gets no shape", () => {
    expect(() => dockerPodShape({ ...config, docker: null }, options)).toThrow(
      DockerPodError,
    );
  });
});
