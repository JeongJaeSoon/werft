import {
  type ExecutionBackend as ExecutionBackendKind,
  executionBackendSchema,
  type WorkerRuntime,
  workerRuntimeSchema,
} from "@werft-ai/contracts";
import type { ExecutionObservation, ReplaceReason } from "@werft-ai/platform";

const OBSERVED_STATES = new Set<ExecutionObservation["state"]>([
  "pending",
  "running",
  "suspended",
  "terminating",
  "terminated",
  "unknown",
]);

const REPLACE_REASONS = new Set<ReplaceReason>([
  "credential_mismatch",
  "nonce_expired",
  "spec_mismatch",
  "stale_isolation",
]);

export function replaceReasonOf(value: string): ReplaceReason {
  if (REPLACE_REASONS.has(value as ReplaceReason)) {
    return value as ReplaceReason;
  }
  throw new Error(
    `worker_launches.replacement_reason holds unknown value ${value}`,
  );
}

export function backendKindOf(value: string): ExecutionBackendKind {
  const parsed = executionBackendSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error(`worker_launches.backend holds unknown value ${value}`);
  }
  return parsed.data;
}

/** Null on a launch reserved before the runtime was kept. */
export function workerRuntimeOf(value: string | null): WorkerRuntime | null {
  if (value === null) return null;
  const parsed = workerRuntimeSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error(`worker_launches.runtime holds unknown value ${value}`);
  }
  return parsed.data;
}

export function observedStateOf(value: string): ExecutionObservation["state"] {
  return OBSERVED_STATES.has(value as ExecutionObservation["state"])
    ? (value as ExecutionObservation["state"])
    : "unknown";
}
