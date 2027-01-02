import {
  agentIdParamsSchema,
  lookupSlackChannelsQuerySchema,
  lookupSlackChannelsResponseSchema,
  searchSlackChannelsQuerySchema,
  searchSlackChannelsResponseSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";

export const slackChannelsApi = defineApi({
  lookupSlackChannels: {
    method: "get",
    path: "/v1/agents/{id}/slack-channels",
    params: agentIdParamsSchema,
    parameters: {
      ids: "The Slack channel ids to look up, comma-separated, at most 50.",
    },
    tag: "Agents",
    summary: "Resolve up to 50 Slack channel IDs by name",
    description:
      "Accepts comma-separated IDs only, with no cursor or full scan. Reads conversations.info concurrently and caches each app and channel for 60 seconds, coalescing concurrent reads. `archived` marks a channel Slack says is archived; of the channels whose names the caller is not told, only those the agent is connected to, and to someone who only reads the settings only the agent's home channel. IDs Slack reports as missing or inaccessible return state and name unknown; `deleted` marks one that is a connected public channel, whose binding becomes `gone`. A name is unknown too for a private channel the caller is not in now or cannot be confirmed to be in. Transport failures and upstream errors answer 503 without caching; a revoked or invalid bot token answers 409 SLACK_NOT_INSTALLED. Slack rate limits answer 503 with Retry-After. Owners and the agent's managers; the people in its managing team and additional teams too, for the channels the agent is connected to (any other ID is unknown to them).",
    auth: "session",
    query: lookupSlackChannelsQuerySchema,
    success: {
      status: 200,
      schema: lookupSlackChannelsResponseSchema,
      description: "Names for the requested IDs.",
      example: { items: [{ id: "C0DEPLOY1", name: "deploy", state: "known" }] },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["SLACK_NOT_INSTALLED"] },
  },
  searchSlackChannels: {
    method: "get",
    path: "/v1/agents/{id}/slack/channels",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Search the channels the agent's Slack bot can see",
    description:
      "Channels whose name starts with `q` (any case, a leading `#` ignored), by name, `limit` per page (default 20, at most 50): every public channel of the install and the private ones the bot is already in. `is_member` says whether the bot is in the channel, and `external_shared` is true where Slack lists it as shared with another organization, or an invitation to one as pending. The server reads the app's whole list from Slack (`conversations.list` with the bot token) and keeps it for 60 seconds per app, up to 10,000 channels (`truncated: true` past that); a binding change in the same API process drops it sooner. Pass `next_cursor` back as `cursor` with the same `q` for the next page; once the list it pages through has been replaced the cursor answers 400 CURSOR_EXPIRED, and the search starts over. When Slack rate limits, the last list read is returned with `stale: true`, or 503 with Slack's `Retry-After` when there is none; Slack is not asked again before then. The agent needs an installed Slack app with a bot token (409 SLACK_NOT_INSTALLED). Owners and the agent's managers.",
    auth: "session",
    query: searchSlackChannelsQuerySchema,
    success: {
      status: 200,
      schema: searchSlackChannelsResponseSchema,
      description: "One page of matching channels.",
      example: {
        items: [
          {
            id: "C0DEPLOY1",
            name: "deploy",
            is_private: false,
            is_member: true,
          },
          {
            id: "G0DESIGN1",
            name: "design",
            is_private: true,
            is_member: true,
          },
        ],
        next_cursor: "eyJzIjoiYWJjIiwibyI6MiwicSI6ImRlIn0",
        truncated: false,
        stale: false,
      },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: {
      400: ["BAD_REQUEST", "CURSOR_EXPIRED"],
      409: ["SLACK_NOT_INSTALLED"],
    },
    errorNotes: {
      BACKEND_UNAVAILABLE:
        "Also when Slack is rate limiting with no list read yet (`Retry-After` is Slack's), or when Slack does not answer.",
    },
  },
});
