import { shadowDayResultsSchema } from "@werft-ai/contracts";
import { defineApi } from "../define.ts";

const SHADOW_DAY_RESULTS_EXAMPLE = {
  items: [
    {
      agent_id: "8d2c4f1a-6b3e-4a9d-b7c5-2e1f0a9b8c7d",
      name: "Deploy keeper",
      started_at: "2026-12-21T05:10:00Z",
      ended_at: "2026-12-22T05:10:00Z",
      judged: 212,
      would_speak: 4,
      quiet: 208,
      examples: [
        {
          channel_id: "C0PAYMENTS",
          url: "https://slack.com/archives/C0PAYMENTS/p1766380320000100",
          judged_at: "2026-12-21T06:12:00Z",
        },
      ],
    },
  ],
};

export const shadowDayResultsApi = defineApi({
  listShadowDayResults: {
    method: "get",
    path: "/v1/agents/shadow-day-results",
    tag: "Agents",
    summary: "What new agents heard in their first day",
    description:
      "Up to three agents the caller may turn speaking first off for (`binding.manage`: every agent for a workspace owner, only their own for an agent's manager; a plain member of its managing team or an additional team gets none), whose first day ended less than 7 days ago and that speak first now, the latest end first. The first day is the one the agent listened in before it turned itself on: it is kept only when that pass ended it, never when a person chose the conversation switch meanwhile. For each, `judged` is the messages its judgments read from `started_at` up to, not including, `ended_at` (a judgment can read several), `would_speak` how many it would have answered and `quiet` the rest, so `judged` is always their sum. A judgment a deleted message voided is not counted. `examples` are the latest two messages it would have answered, as links with no text. Counts and examples are of the conversations the caller may view: a private channel's only while the caller is in it now. Answered for a web session only; an API key is refused. It changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: shadowDayResultsSchema,
      description: "The agents' first days, possibly none.",
      example: SHADOW_DAY_RESULTS_EXAMPLE,
    },
    errors: [401, 403, 503],
  },
});
