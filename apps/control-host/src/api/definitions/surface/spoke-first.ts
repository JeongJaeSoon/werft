import {
  agentIdParamsSchema,
  getAgentSpokeFirstResponseSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";

export const spokeFirstApi = defineApi({
  getAgentSpokeFirst: {
    method: "get",
    path: "/v1/agents/{id}/spoke-first",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "How often the agent spoke first, and how it was received",
    description:
      "Three counts over the last 30 days (`window_days`). `spoke_first` is how many answers and proposals the agent posted in a channel without being called, including the proposals of a look-around. It leaves out answers to a call, progress and results of work it was asked for, routine results, Werft's own notices, and follow-ups in a thread it was already talking in. `answered` is how many of those posts a person wrote under later. Several messages under one post count once, and an emoji alone does not count. `quieted` is how many of those threads a person muted, plus the channels a person changed to answer only when called after the agent had spoken first there. A post deleted in Slack, or in a hidden conversation, is in none of the counts. A person's reply stays counted after it is deleted. The counts cover only the channels the caller may see: a private channel only while the caller is in it now. `counts` is null when the agent is in no such channel. Owners, the agent's managers and the people in its managing team and additional teams may read this. API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: getAgentSpokeFirstResponseSchema,
      description: "The counts, or null when there is no channel to count.",
      example: {
        window_days: 30,
        counts: { spoke_first: 12, answered: 5, quieted: 2 },
      },
    },
    errors: [401, 403, 404, 503],
  },
});
