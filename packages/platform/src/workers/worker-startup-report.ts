import type {
  StartupReportRequest,
  StartupReportResponse,
} from "@werft-ai/contracts";
import type { WorkerStartupStore } from "./ports/worker-startups.ts";
import type { WorkerFence } from "./ports/worker-unit-of-work.ts";
import { rejected } from "./worker-gateway-heartbeat.ts";

export type WorkerStartupReportDeps = {
  store: WorkerStartupStore;
  logger: { warn(message: string, fields: Record<string, unknown>): void };
};

/**
 * A worker's startup, added to the metrics totals. Only the metrics read it,
 * so a write that fails is logged and answered as not recorded rather than
 * failed; a fence the attempt no longer holds is refused like any write.
 */
export async function recordWorkerStartup(
  deps: WorkerStartupReportDeps | undefined,
  fence: WorkerFence,
  request: StartupReportRequest,
): Promise<StartupReportResponse> {
  if (deps === undefined) return { recorded: false };
  let result: Awaited<ReturnType<WorkerStartupStore["record"]>>;
  try {
    result = await deps.store.record(fence, {
      startKind: request.start_kind,
      workspaceMs: request.workspace_ms,
      engineMs: request.engine_ms,
    });
  } catch (error) {
    deps.logger.warn("Worker startup not recorded", {
      session_id: fence.sessionId,
      attempt_id: fence.attemptId,
      reason: error instanceof Error ? error.message : String(error),
    });
    return { recorded: false };
  }
  if (result.outcome !== "ok") rejected(result);
  return { recorded: true };
}
