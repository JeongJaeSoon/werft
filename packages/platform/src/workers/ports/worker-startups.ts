import type { WorkerStartKind } from "@werft-ai/contracts";
import type { FenceRejection, WorkerFence } from "./worker-unit-of-work.ts";

/** One worker's startup as it reported it, on its own monotonic clock. */
export type WorkerStartupReport = {
  startKind: WorkerStartKind;
  workspaceMs: number;
  engineMs: number;
};

/** Worker startups summed by start kind, for the platform metrics. */
export interface WorkerStartupStore {
  /**
   * Adds the fenced attempt's startup, with the time from its launch's slot
   * to its claim when the launch row still says it.
   */
  record(
    fence: WorkerFence,
    report: WorkerStartupReport,
  ): Promise<{ outcome: "ok" } | FenceRejection>;
}
