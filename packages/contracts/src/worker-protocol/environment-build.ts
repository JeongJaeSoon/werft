import { z } from "zod";
import { sha256HexSchema } from "../shared/index.ts";
import { egressTrustSchema } from "./capabilities.ts";
import { workerScopeSchema } from "./worker-scope.ts";

/** What a session's repository may start from, asked before it is worked on. */
export const preparedEnvironmentRoute = {
  request: workerScopeSchema
    .extend({
      repository_id: z.string().min(1).max(256),
      arch: z.string().min(1).max(32),
      // The worker has its proxy compare, where `compare` asks for it, before
      // it starts from the files.
      compares: z.literal(true).optional(),
    })
    .strict(),
  // Null: from scratch.
  response: z
    .object({
      environment: z
        .object({
          object_key: z.string().min(1),
          sha256: sha256HexSchema,
          size: z.number().int().nonnegative(),
          // What the egress proxy is asked about: nothing is started from
          // until it answers that the downloads are the same.
          compare: z.uuid().optional(),
        })
        .strict()
        .nullable(),
    })
    .strict(),
};

export type PreparedEnvironmentRequest = z.infer<
  typeof preparedEnvironmentRoute.request
>;
export type PreparedEnvironmentResponse = z.infer<
  typeof preparedEnvironmentRoute.response
>;

/** The log a preparation keeps: its end, where a failure says why. */
export const ENVIRONMENT_LOG_MAX = 64 * 1024;

const nothing = z.object({}).strict();

/**
 * The calls of a worker that prepares a repository. It has no session: the
 * bearer is its launch nonce for the claim, and after that the one token the
 * claim gave it.
 */
export const ENVIRONMENT_BUILD_ROUTES = {
  "/environment-build/claim": {
    request: nothing,
    response: z
      .object({
        token: z.string().min(1),
        egress_trace_id: z.string().min(1),
        object_key: z.string().min(1),
        repository: z
          .object({
            id: z.string().min(1),
            url: z.string().min(1),
            branch: z.string().min(1),
            commit: z.string().regex(/^[0-9a-f]{40,64}$/),
          })
          .strict(),
        commands: z.array(z.string().min(1)).min(1),
        env: z.record(z.string(), z.string()),
        egress_trust: egressTrustSchema.optional(),
      })
      .strict(),
  },
  // Said before the first command runs: nothing gives it the repository again.
  "/environment-build/fetched": { request: nothing, response: nothing },
  "/environment-build/finish": {
    request: z
      .object({
        log: z.string().max(ENVIRONMENT_LOG_MAX),
        arch: z.string().min(1).max(32),
        made: z
          .object({
            sha256: sha256HexSchema,
            size: z.number().int().nonnegative(),
          })
          .strict()
          .optional(),
        // Without `made`: the command it stopped at, from 1, and how that
        // ended; null before the first and for one a signal ended.
        at: z.number().int().positive().nullable().default(null),
        exit_code: z.number().int().nullable().default(null),
      })
      .strict(),
    response: nothing,
  },
} as const;

export type EnvironmentBuildClaim = z.infer<
  (typeof ENVIRONMENT_BUILD_ROUTES)["/environment-build/claim"]["response"]
>;
export type EnvironmentBuildFinish = z.input<
  (typeof ENVIRONMENT_BUILD_ROUTES)["/environment-build/finish"]["request"]
>;
