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
  created_by: userIdSchema,
  created_at: timestampSchema,
  expires_at: timestampSchema,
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
  /** What says it is malicious, once that is known. */
  advisory_id: z.string().nullable(),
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
  // What its lockfiles hold could not be told.
  "unknown",
  "none",
] as const;

const pullRequestSchema = z
  .object({ number: countSchema, url: z.string() })
  .nullable();

export const repositoryUpdateSchema = z.object({
  repository_id: z.string(),
  name: z.string(),
  state: z.enum(REPOSITORY_UPDATE_STATE_VALUES),
  /**
   * When Dependabot's alerts of it were last read, where the latest read
   * failed: what is listed of them is from then. Null where they are the
   * latest, and where none was ever read.
   */
  last_checked_at: timestampSchema.nullable(),
  /** Whether a lockfile of it could not be read: it may have more `packages`. */
  lockfiles_unread: z.boolean(),
  packages: z.array(
    z.object({
      ...versionShape,
      severity: z.enum(["critical", "high"]),
      fixed: z.string(),
      advisories: z.array(z.object({ id: z.string(), summary: z.string() })),
      /** Dependabot's open one for it. No session is asked to update it too. */
      pull_request: pullRequestSchema,
    }),
  ),
  session: z.object(sessionShape).nullable(),
  pull_request: pullRequestSchema,
  automatic: z
    .object({
      routine_id: z.uuid(),
      agent_id: agentIdSchema,
      schedule: routineScheduleSchema,
      time_zone: z.string(),
      channel_id: z.string(),
      on: z.boolean(),
      left_out: countSchema,
      /**
       * Whether it does not include what Dependabot found: it does once an
       * owner saves the routine with `includes_dependabot_alerts`.
       */
      leaves_out_dependabot: z.boolean(),
    })
    .nullable(),
});
export const listRepositoryUpdatesResponseSchema = pageSchema(
  repositoryUpdateSchema,
).extend({
  /** The repositories with updates to make, on any page. */
  pending_count: countSchema,
  hidden_session_count: countSchema,
  /** How reading the repositories' Dependabot alerts went. */
  dependabot: z.object({
    /** Repositories whose GitHub App was not granted reading them. */
    not_permitted_count: countSchema,
    /** Repositories whose alerts GitHub did not give the last time. */
    failed_count: countSchema,
    /** Repositories whose alerts were not read even once yet. */
    unread_count: countSchema,
    /** Whether some are being read now: read this list again soon. */
    reading: z.boolean(),
  }),
});
export const repositoryUpdateResponseSchema = repositoryUpdateSchema.extend({
  agents: z.array(z.object({ id: agentIdSchema, name: z.string() })),
});
export const startRepositoryUpdateResponseSchema = z.object({
  started: z.boolean(),
  session_id: sessionIdSchema.nullable(),
  pull_request: pullRequestSchema,
});

export const packageAlertSchema = packageInstallResponseSchema.extend({
  id: z.uuid(),
  advisory_id: z.string(),
  created_at: timestampSchema,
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
