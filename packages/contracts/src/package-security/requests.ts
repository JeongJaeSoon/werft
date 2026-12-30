// Apart from the responses, which a client loads to check what it is answered.
import { z } from "zod";
import { userLocaleSchema } from "../access-control/auth.ts";
import { agentIdSchema, paginationQuerySchema } from "../shared/ids.ts";
import { blockReasonSchema, PACKAGE_BLOCK_REASON_VALUES } from "./responses.ts";

const versionShape = {
  registry: z.enum(["npm", "pypi", "rubygems", "go", "crates", "maven"]),
  name: z.string().min(1).max(512),
  /** `*` for the package itself, every version of it. */
  version: z.string().min(1).max(256),
};
const repositoryIdSchema = z.string().min(1).max(128);

export const listPackageBlocksQuerySchema = paginationQuerySchema.extend({
  filter: z.enum([...PACKAGE_BLOCK_REASON_VALUES, "allowed"]).optional(),
});
export const packageBlockQuerySchema = z.object({
  ...versionShape,
  reason: blockReasonSchema,
});
export const listPackageInstallsQuerySchema = paginationQuerySchema.extend({
  q: z.string().trim().min(1).max(200).optional(),
});
export const packageInstallQuerySchema = z.object(versionShape);
export const listRepositoryUpdatesQuerySchema = paginationQuerySchema.extend({
  filter: z.enum(["updates", "none"]).optional(),
});
export const repositoryUpdateQuerySchema = z.object({
  repository_id: repositoryIdSchema,
});
export const startRepositoryUpdateRequestSchema = z
  .object({
    repository_id: repositoryIdSchema,
    agent_id: agentIdSchema,
    /** The language the session's first message is written in. */
    locale: userLocaleSchema,
  })
  .strict();
export const packageAlertParamsSchema = z.object({ id: z.uuid() });
export const allowPackageRequestSchema = z
  .object({ ...versionShape, reason: blockReasonSchema })
  .strict();
export const packageAllowanceParamsSchema = z.object({ id: z.uuid() });

export type ListPackageBlocksQuery = z.infer<
  typeof listPackageBlocksQuerySchema
>;
export type PackageBlockQuery = z.infer<typeof packageBlockQuerySchema>;
export type ListPackageInstallsQuery = z.infer<
  typeof listPackageInstallsQuerySchema
>;
export type PackageInstallQuery = z.infer<typeof packageInstallQuerySchema>;
export type ListRepositoryUpdatesQuery = z.infer<
  typeof listRepositoryUpdatesQuerySchema
>;
export type StartRepositoryUpdateRequest = z.infer<
  typeof startRepositoryUpdateRequestSchema
>;
export type AllowPackageRequest = z.infer<typeof allowPackageRequestSchema>;
