import { WORKER_EXIT_LEASE_LOST } from "@werft-ai/contracts";
import type { WorkerEvent } from "./harness.ts";

/** What gate D saw of a worker paused past its lease. */
export type LeaseLoss = {
  attempts: { state: string }[];
  /** The answers to the gateway calls the worker made after the pause began. */
  lateStatuses: (number | null)[];
  log: WorkerEvent[];
  exitCode: unknown;
};

/** The worker's own clock: the lease ran out before a beat could renew it. */
const GAVE_UP = /^lease given up \d+ms before it runs out: /;

/**
 * Whether the paused worker was fenced: its attempt is lost, every gateway
 * call it made late was refused, and it stopped as lost, without a release.
 * On waking, the worker may find its lease given up by its own clock and stop
 * before it calls the gateway again; no late call passes only that way.
 */
export function leaseLossPassed(seen: LeaseLoss): boolean {
  const stopping = seen.log.find(
    (line) => line.event === "worker.stopping" && line.kind === "lost",
  );
  return (
    seen.attempts.some((attempt) => attempt.state === "lost") &&
    seen.lateStatuses.every((status) => status === 401 || status === 409) &&
    stopping !== undefined &&
    (seen.lateStatuses.length > 0 ||
      GAVE_UP.test(String(stopping.reason ?? ""))) &&
    !seen.log.some((line) => line.event === "worker.released") &&
    seen.exitCode === WORKER_EXIT_LEASE_LOST
  );
}
