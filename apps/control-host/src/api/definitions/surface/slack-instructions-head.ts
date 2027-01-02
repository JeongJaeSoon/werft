import {
  agentIdParamsSchema,
  getSlackInstructionsHeadResponseSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";

export const slackInstructionsHeadApi = defineApi({
  getSlackInstructionsHead: {
    method: "get",
    path: "/v1/agents/{id}/slack/instructions-head",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary:
      "Whether the repository has newer instructions than the agent's settings",
    description:
      "The commit the active settings' repository branch is at now (`commit`), read from GitHub with a contents:read token, and whether it differs from the commit the settings' instruction snapshot was taken at (`newer`). Newly saved settings take the newer file; this saves none. `unread` names why nothing was compared: no active settings (`no_active_settings`), a snapshot without a commit (`no_commit`: none taken, no repository, or the read failed when the settings were saved), a repository not on GitHub or with no App to read it (`not_on_github`), or the branch gone (`branch_missing`). GitHub failing or not answering within 10 seconds is 503. Read only when asked. Owners and the agent's managers; API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: getSlackInstructionsHeadResponseSchema,
      description:
        "The branch head against the snapshot, or why it was not read.",
      example: {
        state: "read",
        commit: "0123456789abcdef0123456789abcdef01234567",
        newer: true,
      },
    },
    errors: [401, 403, 404, 503],
  },
});
