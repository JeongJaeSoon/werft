import {
  slackOverduePurgesSchema,
  workspaceParamsSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";

export const slackOverduePurgesApi = defineApi({
  getSlackOverduePurges: {
    method: "get",
    path: "/v1/workspaces/{id}/slack/overdue-purges",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary: "Removed Slack installs whose delete is past its deadline (owner)",
    description:
      "A removed Slack app's content is deleted within 14 business days. This lists the installs where that deadline has passed and the delete has not finished, oldest first: the install, its Slack team and the deadline, and nothing of what was in them. Empty when none is overdue. API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: slackOverduePurgesSchema,
      description: "The overdue deletions.",
      example: {
        items: [
          {
            installation_id: "0b9c6f3e-2b0a-4f7e-9d6a-1c2b3a4d5e6f",
            team_id: "T0EXAMPLE",
            agent_name: "Helper",
            due_at: "2026-12-01T00:00:00.000Z",
          },
        ],
      },
    },
    errors: [401, 403, 404, 503],
  },
});
