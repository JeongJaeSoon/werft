import {
  UNUSED_SESSIONS_COUNTED_MAX,
  unusedSessionsQuerySchema,
  unusedSessionsSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";

export const unusedSessionsApi = defineApi({
  countUnusedSessions: {
    method: "get",
    path: "/v1/workspace/unused-sessions",
    tag: "Owner",
    summary: "How many sessions a period of no use would delete",
    description: `Who may save \`session_cleanup_after_days\` (\`session_cleanup.manage\`): the primary owner. \`due\` counts the workspace's sessions that were not used for \`after_days\` days and that nothing keeps, whose deletion the next runs would book if that were the saved period; at most ${UNUSED_SESSIONS_COUNTED_MAX}, with \`more\` when there are more. \`booked\` counts the unused sessions whose deletion is booked already, which a longer period or none does not call off. It names no session and changes nothing.`,
    auth: "session",
    query: unusedSessionsQuerySchema,
    success: {
      status: 200,
      schema: unusedSessionsSchema,
      description: "The counts.",
      example: { due: 12, more: false, booked: 1 },
    },
    errors: [400, 401, 403, 503],
  },
});
