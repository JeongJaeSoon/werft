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

/** Why an installation refuses to move an agent to a level. */
export const SECURITY_LEVEL_REFUSAL_VALUES = [
  "isolation_level_below_lowest",
  "isolation_level_unavailable",
] as const;
export const unavailableSecurityLevelSchema = z
  .object({
    level: securityLevelSchema,
    reason: z.enum(SECURITY_LEVEL_REFUSAL_VALUES),
  })
  .strict();
export type UnavailableSecurityLevel = z.infer<
  typeof unavailableSecurityLevelSchema
>;

/**
 * Whether an agent's workers may be given Docker. `repository` (the default)
 * follows the attached repository's own file; `blocked` is the admin's choice
 * and always wins. It never turns Docker on by itself.
 */
export const DOCKER_POLICY_VALUES = ["repository", "blocked"] as const;
export const dockerPolicySchema = z.enum(DOCKER_POLICY_VALUES);
export type DockerPolicy = z.infer<typeof dockerPolicySchema>;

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

/**
 * The level an agent has when none was chosen, and the level a session with
 * no agent is planned at. Read here and nowhere else.
 */
export const DEFAULT_SECURITY_LEVEL: SecurityLevel = "standard";

/** What a launch plan decided: a worker is launched, or the session waits. */
export const LAUNCH_PLAN_OUTCOME_VALUES = ["launch", "hold"] as const;
export type LaunchPlanOutcome = (typeof LAUNCH_PLAN_OUTCOME_VALUES)[number];

/** Who a launch plan's runtime came from: the agent's own setting, or what the installation has. */
export const ISOLATION_DECIDED_BY_VALUES = [
  "agent_setting",
  "installation",
  "repository_file",
] as const;
export const isolationDecidedBySchema = z.enum(ISOLATION_DECIDED_BY_VALUES);
export type IsolationDecidedBy = z.infer<typeof isolationDecidedBySchema>;

/** Why a launch got a weaker runtime than its level asks for. */
export const ISOLATION_DEVIATION_VALUES = [
  "standard_unavailable",
  "highest_unavailable",
] as const;
export const isolationDeviationSchema = z.enum(ISOLATION_DEVIATION_VALUES);
export type IsolationDeviation = z.infer<typeof isolationDeviationSchema>;
