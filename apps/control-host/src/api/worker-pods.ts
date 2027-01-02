import {
  podNameFor,
  WORKER_ENROLL_AUDIENCE,
} from "@werft-ai/contracts/execution";
import { type Database, launchNonceHashOf } from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import type { WorkerPodEnrollment } from "@werft-ai/platform";
import {
  kubernetesEnrollmentFromServiceAccount,
  type RuntimeTokenCheck,
} from "./kubernetes-enrollment.ts";

/**
 * Where the chart mounts the API's own account token for checking worker
 * Pods. Not the usual folder: that one being mounted says the conversation
 * runtime is on (`runtimeCanEnroll`).
 */
export const API_ACCOUNT_DIR = "/var/run/secrets/werft/api-account";

const names = (value: string | undefined) =>
  (value ?? "").split(" ").filter((name) => name !== "");

/**
 * How a worker registers as its own Pod: the cluster signed its token for
 * this installation's worker account, and its Pod is the one the scheduler
 * makes for the launch it names. Undefined outside Kubernetes and under a
 * chart from before the API was told where its workers run, where workers
 * register with their launch's nonce alone.
 */
export function workerPodEnrollment(deps: {
  db: Database;
  logger: StructuredLogger;
  environment: NodeJS.ProcessEnv;
  /** Reads what the chart mounts unless a test gives its own cluster's. */
  check?: (namespaces: readonly string[]) => RuntimeTokenCheck | null;
}): WorkerPodEnrollment | undefined {
  const { db, environment, logger } = deps;
  const installationId = environment.EXECUTION_INSTALLATION_ID;
  const namespaces = names(environment.EXECUTION_K8S_WORKER_NAMESPACES);
  if (!installationId || namespaces.length === 0) return undefined;
  const check = (
    deps.check ??
    ((of) =>
      kubernetesEnrollmentFromServiceAccount(API_ACCOUNT_DIR, {
        audience: WORKER_ENROLL_AUDIENCE,
        component: "worker",
        namespaces: of,
      }))
  )(namespaces);
  if (check === null) return undefined;
  return {
    async podOf(token) {
      const verdict = await check(token);
      if ("unavailable" in verdict) {
        logger.warn("worker.enrollment.signing_keys_unavailable", {
          reason: verdict.unavailable,
        });
        return verdict;
      }
      return verdict.ok ? { ok: true, name: verdict.seat } : verdict;
    },
    podNameFor(launch) {
      try {
        return podNameFor(launch, installationId);
      } catch {
        return null;
      }
    },
    nonceHashOf: (launch) => launchNonceHashOf(db, launch),
    refused: (reason, pod) =>
      logger.warn("worker.enrollment.refused", { reason, pod }),
  };
}
