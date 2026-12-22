/**
 * Prints the objects a docker session launch makes, as a v1 List the
 * Kata check applies: the start script's ConfigMap as the chart draws it
 * from files/docker-start.sh, the workspace claim, the nonce Secret and the
 * Pod, each as the scheduler makes it from the same env.
 *
 *   bun packages/adapters/execution/kubernetes/src/docker-pod-shape.ts \
 *     --image <worker image@sha256:…> --proxy-address <proxy ClusterIP>
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { LaunchIntent } from "@werft-ai/platform";
import {
  type KubernetesBackendConfig,
  kubernetesConfigFromEnv,
} from "./config.ts";
import {
  bootstrapFingerprintOf,
  nonceSecretFor,
  nonceSecretNameFor,
  podFor,
  podNameFor,
  workspaceClaimFor,
} from "./specs.ts";

/** A session of its own, so the objects never meet a real one's. */
export const SHAPE_SESSION_ID = "00000000-0000-4000-8000-00000000d0c4";
const SHAPE_NONCE = "docker-pod-shape";

/** The start script's one source, which the chart's ConfigMap carries. */
export const DOCKER_START_SCRIPT = join(
  import.meta.dir,
  "../../../../../deploy/helm/werft/files/docker-start.sh",
);

export function dockerPodShape(
  config: KubernetesBackendConfig,
  options: { image: string; proxyAddress: string; startScript: string },
): Record<string, unknown> {
  const docker = config.docker ?? null;
  const hash = createHash("sha256").update(options.startScript).digest("hex");
  // The chart names it for the script's hash; another script is not the
  // one the docker namespace's rules admit.
  if (docker && !docker.startConfigMap.endsWith(`-${hash.slice(0, 16)}`)) {
    throw new Error(
      `EXECUTION_K8S_DOCKER_START_CONFIGMAP ${docker.startConfigMap} is not named for this start script (sha256 ${hash})`,
    );
  }
  const placed = {
    ...config,
    namespace: docker?.namespace ?? config.namespace,
  };
  const intent: LaunchIntent = {
    bootstrapCredentialState: async () => ({ claimed: true }),
    docker: true,
    executionId: "docker-pod-shape",
    generation: 1,
    image: options.image,
    issueBootstrapNonce: async () => SHAPE_NONCE,
    launchSpec: null,
    operationId: "docker-pod-shape",
    resources: { cpus: 1, memoryBytes: 1024 ** 3, pidsLimit: 1024 },
    sessionId: SHAPE_SESSION_ID,
  };
  const podName = podNameFor(intent, config.installationId);
  const secretName = nonceSecretNameFor(podName);
  const pod = podFor(
    placed,
    intent,
    secretName,
    bootstrapFingerprintOf(SHAPE_NONCE),
    options.proxyAddress,
  );
  // Not owned: there is no Pod uid to own it yet.
  const { metadata, ...secret } = nonceSecretFor(
    placed,
    intent,
    { name: podName, uid: "" },
    secretName,
    SHAPE_NONCE,
  ) as { metadata: Record<string, unknown> };
  const { ownerReferences: _, ...unowned } = metadata;
  return {
    apiVersion: "v1",
    items: [
      ...(docker === null
        ? []
        : [
            {
              apiVersion: "v1",
              data: { "docker-start.sh": options.startScript },
              immutable: true,
              kind: "ConfigMap",
              metadata: {
                name: docker.startConfigMap,
                namespace: docker.namespace,
              },
            },
          ]),
      workspaceClaimFor(placed, SHAPE_SESSION_ID),
      { ...secret, metadata: unowned },
      pod,
    ],
    kind: "List",
  };
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      image: { type: "string" },
      "proxy-address": { type: "string" },
    },
  });
  if (values.image === undefined || values["proxy-address"] === undefined) {
    console.error("usage: --image <image@sha256:…> --proxy-address <ip>");
    process.exit(2);
  }
  console.log(
    JSON.stringify(
      dockerPodShape(kubernetesConfigFromEnv(Bun.env), {
        image: values.image,
        proxyAddress: values["proxy-address"],
        startScript: readFileSync(DOCKER_START_SCRIPT, "utf8"),
      }),
      null,
      2,
    ),
  );
}
