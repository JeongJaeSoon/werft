// What each repository's environment is prepared with, how the last preparation
// went, and what the next session starts from.
import { z } from "zod";
import { userLocaleSchema } from "../access-control/auth.ts";
import { blockReasonSchema } from "../package-security/responses.ts";
import { agentIdSchema, sessionIdSchema } from "../shared/ids.ts";

const timestampSchema = z.iso.datetime();

/**
 * `finding` and `proposal`: an agent looks for the commands, and its pull
 * request waits to be merged. `secret` and `outside`: each session runs the
 * commands itself, because they name a secret or download what nothing says
 * is what it should be.
 */
export const REPOSITORY_ENVIRONMENT_STATE_VALUES = [
  "none",
  "finding",
  "proposal",
  "running",
  "ready",
  "failed",
  "secret",
  "outside",
] as const;
export const repositoryEnvironmentStateSchema = z.enum(
  REPOSITORY_ENVIRONMENT_STATE_VALUES,
);

/** From an agent's own list with it, from the workspace's without. */
export const repositoryEnvironmentQuerySchema = z.object({
  agent_id: agentIdSchema.optional(),
});
export const repositoryEnvironmentParamsSchema = z.object({
  repository_id: z.string().min(1).max(128),
});
export const startEnvironmentSessionRequestSchema = z
  .object({
    agent_id: agentIdSchema,
    /** The language the session's first message is written in. */
    locale: userLocaleSchema,
  })
  .strict();

export const listRepositoryEnvironmentsResponseSchema = z.object({
  items: z.array(
    z.object({
      repository_id: z.string(),
      state: repositoryEnvironmentStateSchema,
    }),
  ),
});

export const repositoryEnvironmentSchema = z.object({
  repository_id: z.string(),
  name: z.string(),
  branch: z.string(),
  state: repositoryEnvironmentStateSchema,
  commands: z.array(z.string()),
  tools: z.array(
    z.object({ tool: z.string(), version: z.string(), file: z.string() }),
  ),
  /** What the next session starts from; null is from scratch. */
  starts_from: z.object({ made_at: timestampSchema }).nullable(),
  /** The last preparation, but for one that only made room for a session. */
  latest: z
    .object({
      commit_sha: z.string(),
      started_at: timestampSchema,
      finished_at: timestampSchema.nullable(),
      /** The command it stopped at, from 1, where one of them failed. */
      stopped_at: z.number().int().positive().nullable(),
      hosts: z.array(z.string()),
      /**
       * What it downloaded that cannot be verified, without what follows a
       * `?`. An API from before these leaves them and `blocked_files` out.
       */
      unverified_files: z.array(z.string()).optional(),
      /** The packages the rules kept from it; `*` is every version. */
      blocked: z.array(
        z.object({
          name: z.string(),
          version: z.string(),
          reason: blockReasonSchema,
        }),
      ),
      /** What was kept from it that is no package, named the same way. */
      blocked_files: z
        .array(
          z.object({
            name: z.string(),
            /** Not what it is known to be, or known for one not to be used. */
            reason: z.enum(["differs", "withdrawn"]),
          }),
        )
        .optional(),
      /** When it is made again though nothing changed, where that is known. */
      again_at: timestampSchema.nullable(),
      /** How its log ends, for those who may read it. */
      log_end: z.string().nullable(),
    })
    .nullable(),
  /** The session that looks for the commands; null for one not to be seen. */
  session: z
    .object({
      session_id: sessionIdSchema,
      /** Null for an agent the caller is not told of. */
      agent: z.object({ id: agentIdSchema, name: z.string() }).nullable(),
      started_at: timestampSchema,
    })
    .nullable(),
  pull_request: z
    .object({
      number: z.number().int().positive(),
      url: z.string(),
      /** Null where GitHub did not answer. */
      commands: z.array(z.string()).nullable(),
    })
    .nullable(),
  /** Those the caller may ask, but for one whose shell is blocked. */
  agents: z.array(
    z.object({
      id: agentIdSchema,
      name: z.string(),
      /** It cannot run the commands. An API from before this leaves it out. */
      shell_blocked: z.literal(true).optional(),
    }),
  ),
  /** Whether anything is prepared: not while no agent of it takes packages. */
  can_prepare: z.boolean(),
  /** Whether the caller may prepare it again and read the log. */
  can_manage: z.boolean(),
});
export const repositoryEnvironmentLogSchema = z.object({ log: z.string() });
export const startEnvironmentSessionResponseSchema = z.object({
  /** False where a session was at it already, or its pull request is open. */
  started: z.boolean(),
  session_id: sessionIdSchema.nullable(),
});

export type RepositoryEnvironmentState = z.infer<
  typeof repositoryEnvironmentStateSchema
>;
export type StartEnvironmentSessionRequest = z.infer<
  typeof startEnvironmentSessionRequestSchema
>;
export type ListRepositoryEnvironmentsResponse = z.infer<
  typeof listRepositoryEnvironmentsResponseSchema
>;
export type RepositoryEnvironment = z.infer<typeof repositoryEnvironmentSchema>;
export type StartEnvironmentSessionResponse = z.infer<
  typeof startEnvironmentSessionResponseSchema
>;
