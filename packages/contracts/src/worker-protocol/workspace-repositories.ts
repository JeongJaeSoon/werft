import { z } from "zod";
import { repositoryPinCommitSchema } from "../shared/index.ts";
import { egressTokenAuthSchema } from "./claim-session.ts";

// What the session was created against. It is copied from the session row,
// not looked up in the catalog at claim time, so a repository that has since
// left the catalog still describes the workspace this session lives in.
export const workspaceRepositorySchema = z
  .object({
    // Catalog key at creation; null for rows that predate the catalog.
    id: z.string().min(1).nullable(),
    // As the session row holds it. The catalog refuses a URL that carries a
    // credential, but a row from before it may still hold one, so
    // the worker never stores this in a checkout unstripped.
    url: z.string().min(1),
    branch: z.string().min(1),
    // How the worker reaches the repository over the network: an
    // attempt-scoped token for the egress proxy's read-only repository
    // route, which injects the upstream credential the worker never sees.
    // Absent when the URL is not http(s), which only tests use.
    access: egressTokenAuthSchema.optional(),
  })
  .strict();
// Another catalog repository the session's release lets it work on: a git remote named `id` in the
// workspace, its `branch` fetched through the egress route for `id`, at
// `commit` when the session has pinned one (sent only to a worker that
// announced `repository_pins`).
export const additionalWorkspaceRepositorySchema = workspaceRepositorySchema
  .extend({
    id: z.string().min(1),
    commit: repositoryPinCommitSchema.optional(),
  })
  .strict();

// Null for a session accepted without a repository. `additional_repositories`
// is sent only when there is one.
export const workspaceDescriptorSchema = z
  .object({
    repository: workspaceRepositorySchema
      .extend({
        // Set for a session on a large repository, and only for a worker that
        // announced `contents_on_demand`. The worker then clones it, or
        // fetches what a checkpoint left to it, without the contents of old
        // files, and git downloads those when a command reads them. A worker
        // may still fetch all of it for a checkpoint.
        contents_on_demand: z.literal(true).optional(),
      })
      .nullable(),
    additional_repositories: z
      .array(additionalWorkspaceRepositorySchema)
      .optional(),
  })
  .strict();

export type WorkspaceRepository = z.infer<typeof workspaceRepositorySchema>;
export type AdditionalWorkspaceRepository = z.infer<
  typeof additionalWorkspaceRepositorySchema
>;
export type WorkspaceDescriptor = z.infer<typeof workspaceDescriptorSchema>;
