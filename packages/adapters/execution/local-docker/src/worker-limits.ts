import type { LaunchIntent } from "@werft-ai/platform";

/**
 * Files one process of a worker may hold open. What the daemon gives instead
 * differs from host to host, from 1,024 to more than a worker has memory for.
 */
const WORKER_OPEN_FILES = 65_536;

/**
 * A worker's limits as `HostConfig` has them. Docker reads 0 (pids: -1) as
 * unbounded; every worker must stay bounded.
 */
export function workerLimits({
  cpus,
  memoryBytes,
  pidsLimit,
}: LaunchIntent["resources"]) {
  const nanoCpus = Math.round(cpus * 1_000_000_000);
  if (!Number.isFinite(cpus) || nanoCpus < 1) {
    throw new Error(`cpus ${cpus} rounds to no CPU limit`);
  }
  if (!Number.isInteger(memoryBytes) || memoryBytes < 1) {
    throw new Error(`memoryBytes ${memoryBytes} is not a positive limit`);
  }
  if (!Number.isInteger(pidsLimit) || pidsLimit < 1) {
    throw new Error(`pidsLimit ${pidsLimit} is not a positive limit`);
  }
  return {
    Memory: memoryBytes,
    MemorySwap: memoryBytes,
    NanoCpus: nanoCpus,
    PidsLimit: pidsLimit,
    Ulimits: [
      { Hard: WORKER_OPEN_FILES, Name: "nofile", Soft: WORKER_OPEN_FILES },
    ],
  };
}
