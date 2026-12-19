import { z } from "zod";

/**
 * How strong a fence a session's worker runs inside, weakest first. The
 * console says reduced, standard and highest.
 */
export const SECURITY_LEVEL_VALUES = [
  "reduced",
  "standard",
  "highest",
] as const;
export const securityLevelSchema = z.enum(SECURITY_LEVEL_VALUES);
export type SecurityLevel = z.infer<typeof securityLevelSchema>;

/**
 * Which runtime a worker launch asks for. `default` names no runtime class
 * (the node's own default); `standard` and `highest` carry the installation's
 * standard and highest runtime class names.
 */
export const WORKER_RUNTIME_VALUES = [
  "default",
  "standard",
  "highest",
] as const;
export const workerRuntimeSchema = z.enum(WORKER_RUNTIME_VALUES);
export type WorkerRuntime = z.infer<typeof workerRuntimeSchema>;

/** Why a launch got a weaker runtime than its level asks for. */
export const ISOLATION_DEVIATION_VALUES = [
  "standard_unavailable",
  "highest_unavailable",
] as const;
export const isolationDeviationSchema = z.enum(ISOLATION_DEVIATION_VALUES);
export type IsolationDeviation = z.infer<typeof isolationDeviationSchema>;
