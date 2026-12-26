import type { InstallationConfig } from "@werft-ai/contracts";
import type { IsolationChecks } from "@werft-ai/db";
import {
  dockerGateOf,
  werftVersionOf,
  workerIsolationCheckOf,
} from "@werft-ai/platform";

export type IsolationResults = Pick<
  InstallationConfig,
  "docker_gate" | "worker_isolation_check"
>;

/**
 * The scheduler's stored isolation check results as they stand now, each only
 * where the chart says the installation runs that check: Compose runs none.
 */
export function isolationResultsReader(
  checks: Pick<IsolationChecks, "last" | "now">,
  environment: Readonly<Record<string, string | undefined>>,
): () => Promise<IsolationResults> {
  const worker = Boolean(environment.EXECUTION_K8S_ISOLATION_CHECK_JOB?.trim());
  const docker = Boolean(environment.EXECUTION_K8S_DOCKER_NAMESPACE?.trim());
  const version = werftVersionOf(environment);
  return async () => ({
    ...(worker
      ? {
          worker_isolation_check: workerIsolationCheckOf(
            await checks.last("worker"),
            version,
          ),
        }
      : {}),
    ...(docker
      ? {
          docker_gate: dockerGateOf(
            await checks.last("docker"),
            await checks.now(),
          ),
        }
      : {}),
  });
}
