import { readFile } from "node:fs/promises";
import {
  type PassLoopEnvironment,
  type PassLoopRole,
  type PassStatus,
  statusFileFromEnv,
  WAITING_REASON,
} from "./loop.ts";

/**
 * Healthy only while the last finished pass did not fail, no pass is running
 * past its deadline, and a pass has completed within `staleMs`.
 * The first two catch a pass that hangs or fails right after a success; the
 * last catches a loop that stops finishing passes at all, however it stalls.
 * One failed pass is enough: Docker only calls the service unhealthy after
 * the healthcheck's retries, by which time the next pass has run. A skipped
 * pass refreshes nothing, so a loop that only skips goes stale. A degraded
 * pass completed: it keeps the loop healthy, and the reason says
 * it was degraded. A loop whose passes only wait does no work, so it is not
 * healthy, but it is alive: `alive` is what a probe that restarts asks, as no
 * restart ends that wait.
 */
export function judgeHealth(
  status: PassStatus | null,
  now: Date,
  staleMs: number,
  asked: "healthy" | "alive" = "healthy",
): { healthy: boolean; reason: string } {
  if (status === null) return { healthy: false, reason: "no status file" };
  const { waiting } = status;
  if (waiting) {
    const fresh = now.getTime() - Date.parse(waiting.lastAt) <= staleMs;
    return {
      healthy: asked === "alive" && fresh,
      reason: `${WAITING_REASON}, since ${waiting.since}`,
    };
  }
  const success = timeOf(status.lastSuccessAt);
  const degraded = timeOf(status.lastDegradedAt);
  if (success === null && degraded === null) {
    return {
      healthy: false,
      reason: `no pass has completed since ${status.loopStartedAt}`,
    };
  }
  if (
    status.passDeadlineAt !== null &&
    now.getTime() > Date.parse(status.passDeadlineAt)
  ) {
    return {
      healthy: false,
      reason: `a pass has been running past its deadline of ${status.passDeadlineAt}`,
    };
  }
  if (status.consecutiveFailures > 0) {
    return {
      healthy: false,
      reason: `${status.consecutiveFailures} failed pass(es) since the last completed one: ${status.lastFailureReason}`,
    };
  }
  const completed = Math.max(success ?? 0, degraded ?? 0);
  const ageSec = Math.round((now.getTime() - completed) / 1000);
  const reason =
    completed === degraded && completed !== success
      ? `last pass ${ageSec}s ago completed degraded`
      : `last successful pass ${ageSec}s ago`;
  return { healthy: now.getTime() - completed <= staleMs, reason };
}

function timeOf(iso: string | null): number | null {
  return iso === null ? null : Date.parse(iso);
}

export async function readStatus(path: string): Promise<PassStatus | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as PassStatus;
  } catch {
    return null;
  }
}

export async function checkHealth(
  environment: PassLoopEnvironment,
  role: PassLoopRole,
  now = new Date(),
  asked: "healthy" | "alive" = "healthy",
): Promise<{ healthy: boolean; reason: string }> {
  const staleMs = role.healthStaleSec * 1000;
  const status = await readStatus(statusFileFromEnv(environment, role));
  return judgeHealth(status, now, staleMs, asked);
}
