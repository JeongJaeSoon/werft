import {
  listLaunchRecordsQuerySchema,
  listLaunchRecordsResponseSchema,
  sessionIdParamsSchema,
} from "@werft-ai/contracts";
import { defineApi, named } from "../define.ts";

export const launchRecordsApi = defineApi({
  listSessionLaunchRecords: {
    method: "get",
    path: "/v1/sessions/{id}/launch-records",
    params: sessionIdParamsSchema,
    tag: "Sessions",
    summary: "Read how the session's workers were launched",
    description:
      "One record for each worker that took up the session, newest first. Each says which isolation level the worker ran at and why, which image it ran, what its working folder came from, and which skills and MCP servers it was given. A launch from a server older than this route has no record. A session the caller may not read is 404. One they may read is 403 unless they are an owner of the workspace or a manager of the session's agent, or among the people in that agent's managing team and additional teams (`launch_record.read`). API keys are refused. Reading changes nothing.",
    auth: "session",
    query: named("ListLaunchRecordsQuery", listLaunchRecordsQuerySchema),
    success: {
      status: 200,
      schema: listLaunchRecordsResponseSchema,
      description: "A page of the session's launch records.",
      example: {
        items: [
          {
            execution_id: "exec-0b8f6c1e-7f0b-4a3e-9d58-2f3c1a9e4b10",
            generation: 2,
            launched_at: "2026-10-30T09:12:44.000Z",
            level: "standard",
            decided_by: "agent_setting",
            deviation: null,
            image_digest: `sha256:${"4f".repeat(32)}`,
            disk: "restored",
            skills: [{ name: "release-notes", digest: "9a".repeat(32) }],
            mcp_servers: ["github"],
          },
        ],
        next_cursor: null,
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
});
