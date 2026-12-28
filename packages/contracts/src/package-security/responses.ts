import { z } from "zod";
import { routineScheduleSchema } from "../domain/routine-schedule.ts";
import {
  agentIdSchema,
  pageSchema,
  sessionIdSchema,
  timestampSchema,
  userIdSchema,
} from "../shared/ids.ts";

export const PACKAGE_BLOCK_REASON_VALUES = [
  "known_malware",
  "release_too_new",
] as const;

export const blockReasonSchema = z.enum(PACKAGE_BLOCK_REASON_VALUES);
const countSchema = z.number().int().nonnegative();

const versionShape = {
  registry: z.string(),
  name: z.string(),
  /** `*` for the package itself, every version of it. */
  version: z.string(),
};

const sessionShape = {
  session_id: sessionIdSchema,
  title: z.string().nullable(),
  agent_id: agentIdSchema.nullable(),
};
const sessionsShape = {
  sessions: z.array(z.object({ ...sessionShape, at: timestampSchema })),
  session_count: countSchema,
  hidden_session_count: countSchema,
};

export const packageAllowanceSchema = z.object({
  id: z.uuid(),
  allowed_by_user_id: userIdSchema,
  allowed_at: timestampSchema,
  until: timestampSchema,
});

export const packageBlockSchema = z.object({
  ...versionShape,
  reason: blockReasonSchema,
  advisory_id: z.string().nullable(),
  available_at: timestampSchema.nullable(),
  blocked_at: timestampSchema,
  allowance: packageAllowanceSchema.nullable(),
});
export const listPackageBlocksResponseSchema = pageSchema(packageBlockSchema);
export const packageBlockResponseSchema =
  packageBlockSchema.extend(sessionsShape);

export const packageInstallSchema = z.object({
  ...versionShape,
  installed_at: timestampSchema,
  session_count: countSchema,
});
export const listPackageInstallsResponseSchema =
  pageSchema(packageInstallSchema);
export const packageInstallResponseSchema =
  packageInstallSchema.extend(sessionsShape);

/** A repository's updates by how they stand, in the order the list has them. */
export const REPOSITORY_UPDATE_STATE_VALUES = [
  // The session that was to update them failed.
  "failed",
  "needed",
  // Its pull request is open and a check of it failed.
  "checks_failing",
  "in_progress",
  // Its pull request is open.
  "in_review",
  "none",
] as const;

export const repositoryUpdateSchema = z.object({
  repository_id: z.string(),
  name: z.string(),
  state: z.enum(REPOSITORY_UPDATE_STATE_VALUES),
  packages: z.array(
    z.object({
      ...versionShape,
      severity: z.enum(["critical", "high"]),
      fixed: z.string(),
      advisories: z.array(z.object({ id: z.string(), summary: z.string() })),
    }),
  ),
  session: z.object(sessionShape).nullable(),
  pull_request: z.object({ number: countSchema, url: z.url() }).nullable(),
  automatic: z
    .object({
      routine_id: z.uuid(),
      agent_id: agentIdSchema,
      schedule: routineScheduleSchema,
      time_zone: z.string(),
      channel_id: z.string(),
      on: z.boolean(),
    })
    .nullable(),
});
export const listRepositoryUpdatesResponseSchema = pageSchema(
  repositoryUpdateSchema,
).extend({ repositories_with_updates: countSchema });
export const repositoryUpdateResponseSchema = repositoryUpdateSchema.extend({
  agents: z.array(z.object({ id: agentIdSchema, name: z.string() })),
});
export const startRepositoryUpdateResponseSchema = z.object({
  started: z.boolean(),
  session_id: sessionIdSchema,
  pull_request: repositoryUpdateSchema.shape.pull_request,
});

export const packageAlertSchema = z.object({
  id: z.uuid(),
  ...versionShape,
  advisory_id: z.string(),
  installed_at: timestampSchema,
  found_at: timestampSchema,
  ...sessionsShape,
});
export const listPackageAlertsResponseSchema = z.object({
  items: z.array(packageAlertSchema),
});

export type RepositoryUpdateState =
  (typeof REPOSITORY_UPDATE_STATE_VALUES)[number];
export type RepositoryUpdateView = z.infer<typeof repositoryUpdateSchema>;
export type ListRepositoryUpdatesResponse = z.infer<
  typeof listRepositoryUpdatesResponseSchema
>;
export type RepositoryUpdateResponse = z.infer<
  typeof repositoryUpdateResponseSchema
>;
export type StartRepositoryUpdateResponse = z.infer<
  typeof startRepositoryUpdateResponseSchema
>;
export type ListPackageAlertsResponse = z.infer<
  typeof listPackageAlertsResponseSchema
>;
export type PackageAllowanceView = z.infer<typeof packageAllowanceSchema>;
export type PackageBlockView = z.infer<typeof packageBlockSchema>;
export type ListPackageBlocksResponse = z.infer<
  typeof listPackageBlocksResponseSchema
>;
export type PackageBlockResponse = z.infer<typeof packageBlockResponseSchema>;
export type PackageInstallView = z.infer<typeof packageInstallSchema>;
export type ListPackageInstallsResponse = z.infer<
  typeof listPackageInstallsResponseSchema
>;
export type PackageInstallResponse = z.infer<
  typeof packageInstallResponseSchema
>;
