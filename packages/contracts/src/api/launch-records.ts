import { z } from "zod";
import {
  isolationDecidedBySchema,
  isolationDeviationSchema,
  securityLevelSchema,
} from "../agents/index.ts";
import {
  pageSchema,
  paginationQuerySchema,
  timestampSchema,
} from "../shared/ids.ts";

/**
 * Where a worker's working folder came from. `restored`: from the session's
 * saved checkpoint. `fresh`: a new clone. `none`: the session has no
 * repository.
 */
export const LAUNCH_DISK_VALUES = ["restored", "fresh", "none"] as const;
export const launchDiskSchema = z.enum(LAUNCH_DISK_VALUES);
export type LaunchDisk = z.infer<typeof launchDiskSchema>;

export const launchRecordSchema = z.object({
  execution_id: z.string().min(1),
  generation: z.number().int().positive().meta({
    description: "Counts the session's launches from 1. A later one is higher.",
  }),
  launched_at: timestampSchema.meta({
    description: "When the worker took up the session.",
  }),
  level: securityLevelSchema.meta({
    description:
      "The isolation level the worker ran at. It is lower than the agent's setting when `deviation` is set.",
  }),
  decided_by: isolationDecidedBySchema.meta({
    description:
      "`agent_setting` when the agent chose the level, `installation` when the installation determined it, or `repository_file` when a repository requested Docker and raised the level.",
  }),
  deviation: isolationDeviationSchema.nullable().meta({
    description:
      "Why the level is not the one the agent asks for. Null when it is.",
  }),
  image_digest: z.string().min(1).meta({
    description:
      "The worker image's digest, or its whole reference when the image was not pinned by digest.",
  }),
  disk: launchDiskSchema,
  skills: z
    .array(z.object({ name: z.string(), digest: z.string() }))
    .meta({ description: "The skills the worker was given, by version." }),
  mcp_servers: z.array(z.string()).meta({
    description: "The names of the MCP servers the worker was given.",
  }),
});
export type LaunchRecord = z.infer<typeof launchRecordSchema>;

export const listLaunchRecordsQuerySchema = paginationQuerySchema;
export type ListLaunchRecordsQuery = z.infer<
  typeof listLaunchRecordsQuerySchema
>;

export const listLaunchRecordsResponseSchema = pageSchema(launchRecordSchema);
export type ListLaunchRecordsResponse = z.infer<
  typeof listLaunchRecordsResponseSchema
>;
