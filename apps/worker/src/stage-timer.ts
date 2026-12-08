import { performance } from "node:perf_hooks";
import type { ImmutableObjectSource } from "@werft-ai/runtime-core";

/**
 * How long each stage of one capture took, for its log line: a
 * capture that runs long says which stage it spent the time in. A stage
 * that failed is timed up to its failure; one never reached is absent.
 */
export class StageTimer {
  readonly #started = performance.now();
  readonly #stages: Record<string, number> = {};
  #conflictCount = 0;
  #manifestBytes = 0;
  #putCount = 0;
  #reusedCount = 0;
  #uploadedBytes = 0;

  async time<T>(stage: string, work: () => Promise<T>): Promise<T> {
    const started = performance.now();
    try {
      return await work();
    } finally {
      this.#stages[stage] = Math.round(performance.now() - started);
    }
  }

  fields(): { durations_ms: Record<string, number>; total_ms: number } {
    return {
      durations_ms: { ...this.#stages },
      total_ms: Math.round(performance.now() - this.#started),
    };
  }

  startedPut(): void {
    this.#putCount += 1;
  }

  finishedPut(
    body: Uint8Array | ImmutableObjectSource,
    outcome: "created" | "duplicate" | "conflict",
  ): void {
    if (outcome === "created") {
      this.#uploadedBytes +=
        body instanceof Uint8Array ? body.byteLength : body.bytes;
    } else if (outcome === "duplicate") {
      this.#reusedCount += 1;
    } else {
      this.#conflictCount += 1;
    }
  }

  reused(count: number): void {
    this.#reusedCount += count;
  }

  manifest(bytes: number): void {
    this.#manifestBytes = bytes;
  }

  resultFields(): {
    conflict_count: number;
    duration_ms: number;
    durations_ms: Record<string, number>;
    manifest_bytes: number;
    put_count: number;
    reused_count: number;
    uploaded_bytes: number;
  } {
    const { durations_ms, total_ms } = this.fields();
    return {
      conflict_count: this.#conflictCount,
      duration_ms: total_ms,
      durations_ms,
      manifest_bytes: this.#manifestBytes,
      put_count: this.#putCount,
      reused_count: this.#reusedCount,
      uploaded_bytes: this.#uploadedBytes,
    };
  }
}
