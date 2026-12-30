import {
  modelCallBusyQuerySchema,
  modelCallBusyResponseSchema,
  modelCallConnectionsQuerySchema,
  modelCallConnectionsResponseSchema,
  modelCallDetailQuerySchema,
  modelCallDetailResponseSchema,
  modelCallDurationResponseSchema,
  modelCallFileQuerySchema,
  modelCallFindQuerySchema,
  modelCallFindResponseSchema,
  modelCallListQuerySchema,
  modelCallListResponseSchema,
  modelCallSummaryQuerySchema,
  modelCallSummaryResponseSchema,
} from "@werft-ai/contracts";
import type { RouteDeclaration } from "./openapi.ts";

export const MODEL_CALL_REQUEST_COMPONENTS = {
  ModelCallSummaryQuery: modelCallSummaryQuerySchema,
  ModelCallConnectionsQuery: modelCallConnectionsQuerySchema,
  ModelCallBusyQuery: modelCallBusyQuerySchema,
  ModelCallListQuery: modelCallListQuerySchema,
  ModelCallFindQuery: modelCallFindQuerySchema,
  ModelCallDetailQuery: modelCallDetailQuerySchema,
  ModelCallFileQuery: modelCallFileQuerySchema,
};

export const MODEL_CALL_RESPONSE_COMPONENTS = {
  ModelCallSummaryResponse: modelCallSummaryResponseSchema,
  ModelCallDurationResponse: modelCallDurationResponseSchema,
  ModelCallConnectionsResponse: modelCallConnectionsResponseSchema,
  ModelCallBusyResponse: modelCallBusyResponseSchema,
  ModelCallListResponse: modelCallListResponseSchema,
  ModelCallFindResponse: modelCallFindResponseSchema,
  ModelCallDetailResponse: modelCallDetailResponseSchema,
};

const PERIOD = {
  since: "2026-12-24T03:00:00.000Z",
  until: "2026-12-24T04:00:00.000Z",
};
const TOKENS = {
  input: 900,
  output: 400,
  cache_creation: 1500,
  cache_read: 40000,
};
const CALL = {
  id: "7d0c5a1e-2f4b-4c9a-8e6d-1b3f5a7c9e02",
  ended_at: "2026-12-24T03:14:07.120Z",
  result: "succeeded",
  kind: "session",
  model: "claude-opus-5-6",
  connection_id: "anthropic",
  agent_id: "019a0000-0000-7000-8000-0000000000c1",
  agent_label: "Reviewer",
  session_id: "0f8b6a52-3d1e-4c7a-9b2f-5e6d7c8a9b01",
  conversation_id: null,
  conversation_kind: null,
  place_label: "Fix the flaky login test",
  turn_sequence: 2,
  turn_call: 5,
  tokens: TOKENS,
  first_response_ms: 900,
  duration_ms: 9000,
} as const;

const WHOSE =
  "`scope=me` is the calls of the sessions the caller started and the conversation calls made for them; `scope=all` adds those of every agent whose usage the caller may read, which for the workspace's owners is every agent. Either way, a call of a session or conversation the caller may not see is in no figure, filter value or list, and nothing says it was left out: these figures can be lower than those of `GET /v1/usage/summary`.";
const WHEN =
  "`period` ends with the bucket that is under way: `1h` has 12 of five minutes, `6h` 24 of fifteen minutes, `24h` 24 of an hour, `7d` 28 of six hours and `30d` 30 of a day, all cut on UTC. `from` and `to` go together and pick a part of it, no longer than the period, or as long a part of the time before it. A call belongs to the time it ended at.";
const MOVED =
  "Calls older than 30 days may have been moved to file storage. They answer as before, one day at a time: with any of them between `from` and `to`, a part longer than 24 hours is 400. When the file storage cannot be read the answer is 503, never a figure without them. `details.reason_code` is `archived_calls_unreadable` when the same request may succeed later, and `archived_calls_lost`, with the `day` (UTC), when the storage lost the file for good.";
const KEPT =
  "Each filter may be repeated, and keeps the calls with any of its values; `q` is looked for in the names of the model, connection, agent, session and channel, whatever the case. An agent whose name `GET /v1/sessions` does not give the caller is here without its name and id, with `agent_hidden`: its calls count, and a filter, a text or a number of it finds what one that does not exist would.";
const COMMON = {
  method: "get",
  tag: "Limits & receipts",
  scope: "read",
  auth: "session",
} as const;

export const MODEL_CALL_ROUTE_DECLARATIONS = [
  {
    ...COMMON,
    path: "/v1/usage/model-calls/summary",
    operationId: "getModelCallSummary",
    summary: "How a period's model calls went, and what each filter keeps",
    description: `Counts the model calls of a period by how they ended, with their tokens and the wait for the first response, in \`buckets\` in order; a part picked with \`from\` and \`to\` is one bucket. ${WHOSE}\n\n${WHEN} ${KEPT}\n\n\`results\` counts by the result a person is shown: \`succeeded\`, four kinds of failure (\`busy\`, \`refused\`, \`model_error\`, \`interrupted\`), \`stopped\` by a person, and \`unknown\` for a call nothing said the end of. The last two are of no success or failure rate. \`first_response\` is the median and the 95th percentile of the time until the provider's answer began, to ten milliseconds, or to a tenth of a second for \`30d\`. \`filters\` counts, for each filter, what each of its values would keep under the other filters; a value the others leave nothing of has empty \`results\`. \`period_call_count\` is the period's, whatever the filters but \`q\`, \`session_id\` and \`conversation_id\`. \`recorded_since\` is the hour of the workspace's first recorded call, the same for every caller and filter, and null while there is none.\n\n${MOVED} It changes nothing.`,
    query: "ModelCallSummaryQuery",
    success: {
      status: 200,
      schema: "ModelCallSummaryResponse",
      description: "The period's figures.",
      example: {
        period: PERIOD,
        refreshed_at: "2026-12-24T03:58:12.000Z",
        recorded_since: "2026-12-01T00:00:00.000Z",
        buckets: [
          {
            since: PERIOD.since,
            results: { succeeded: 118, busy: 2 },
            tokens: TOKENS,
            first_response: { p50_ms: 900, p95_ms: 2400 },
          },
        ],
        first_response: { p50_ms: 900, p95_ms: 2400 },
        period_call_count: 120,
        filters: {
          results: { succeeded: 118, busy: 2 },
          slow: 7,
          models: [{ key: CALL.model, results: { succeeded: 118, busy: 2 } }],
          agents: [
            {
              key: CALL.agent_id,
              label: CALL.agent_label,
              results: { succeeded: 118, busy: 2 },
            },
          ],
          connections: [
            { key: CALL.connection_id, results: { succeeded: 118, busy: 2 } },
          ],
          kinds: [{ key: "session", results: { succeeded: 118, busy: 2 } }],
        },
      },
    },
    errors: [400, 401, 403, 503],
  },
  {
    ...COMMON,
    path: "/v1/usage/model-calls/duration",
    operationId: "getModelCallDuration",
    summary: "The median time a period's model calls took",
    description: `The median time from sending a call to its end, to a tenth of a second, of the calls \`GET /v1/usage/model-calls/summary\` counts for the same query; null with none. It is a read of its own because it takes the longest.\n\n${MOVED} It changes nothing.`,
    query: "ModelCallSummaryQuery",
    success: {
      status: 200,
      schema: "ModelCallDurationResponse",
      description: "The median.",
      example: { p50_ms: 8200 },
    },
    errors: [400, 401, 403, 503],
  },
  {
    ...COMMON,
    path: "/v1/usage/model-calls/connections",
    operationId: "getModelCallConnections",
    summary: "How each model connection does",
    description: `How each connection did in a period, by every call the caller may see: neither a scope nor a filter narrows it. The workspace's owners are told every connection registered, one with no call too; anyone else only those with a call they may see. ${WHEN}\n\n\`state\` is the first of these that holds: \`idle\` with no call; \`busy\` when in one hour the provider turned a model away twice or more, and over one call in five; \`recovered\` when that model has succeeded five times since; \`failing\` when two or more calls, and over 10%, failed for another reason; \`slow\` when the median first response is three seconds or more; else \`ok\`. \`call_count\` and \`failed_count\` leave out the calls stopped by a person and those of an unknown end. \`last_failed_at\` and \`succeeded_since\`, how often the same model succeeded after it, are of the whole period.\n\n${MOVED} It changes nothing.`,
    query: "ModelCallConnectionsQuery",
    success: {
      status: 200,
      schema: "ModelCallConnectionsResponse",
      description: "The connections, by id.",
      example: {
        period: PERIOD,
        refreshed_at: "2026-12-24T03:58:12.000Z",
        connections: [
          {
            connection_id: "anthropic",
            state: "ok",
            call_count: 120,
            failed_count: 2,
            first_response_p50_ms: 900,
            last_failed_at: "2026-12-24T03:02:11.000Z",
            succeeded_since: 96,
          },
        ],
      },
    },
    errors: [400, 401, 403, 503],
  },
  {
    ...COMMON,
    path: "/v1/usage/model-calls/busy",
    operationId: "getModelCallBusy",
    summary: "When a provider turned a model's calls away",
    description: `The spells of a period in which a model was busy, the latest first: the hours in which its provider turned away two calls or more, and over one in five, on one connection. Hours that touch are one spell, and so are those of one model on several connections. They are found among every call the caller may see and counted among those the scope and the filters keep, \`result\` aside; a spell with no failure left among them is not told of. ${WHOSE}\n\n${KEPT} It changes nothing.`,
    query: "ModelCallBusyQuery",
    success: {
      status: 200,
      schema: "ModelCallBusyResponse",
      description: "The spells.",
      example: {
        spells: [
          {
            since: "2026-12-24T03:00:00.000Z",
            until: "2026-12-24T04:00:00.000Z",
            model: CALL.model,
            connection_ids: ["anthropic"],
            call_count: 40,
            failed_count: 12,
            other_call_count: 80,
            other_failed_count: 0,
            last_failed_at: "2026-12-24T03:21:40.000Z",
            succeeded_since: 22,
          },
        ],
      },
    },
    errors: [400, 401, 403, 503],
  },
  {
    ...COMMON,
    path: "/v1/usage/model-calls/find",
    operationId: "findModelCalls",
    summary: "Find model calls by a number",
    description:
      "The calls a number names, newest first, whatever their period: the id of a call or its first eight characters, or the id of a session, a conversation turn, an attempt or an agent, or the provider's own request id. An execution's id is looked for only for the workspace's owners. `found` says what the number is of. A number whose calls the caller may not see answers exactly as one that names none: `found` is null and `items` empty. A monitoring trace id finds nothing.\n\nA call moved to file storage is found by its own number through the time it was charged. One with no cost, such as a call that failed, and any moved call by the provider's request id, are found only with `from` and `to`. So an answer that finds nothing and was given neither has `moved_through` when the workspace has moved calls: the last day (UTC) with any. A page may hold fewer calls than `limit` and still have a `next_cursor`. It changes nothing.",
    query: "ModelCallFindQuery",
    success: {
      status: 200,
      schema: "ModelCallFindResponse",
      description: "One page of the calls found.",
      example: { found: "call", items: [CALL], next_cursor: null },
    },
    errors: [400, 401, 403, 503],
  },
  {
    ...COMMON,
    path: "/v1/usage/model-calls/file",
    operationId: "downloadModelCalls",
    summary: "Download a period's model calls as CSV",
    description:
      "Every call `GET /v1/usage/model-calls/summary` counts for the same query, a line each, oldest first, as UTF-8 CSV with a byte order mark and its headings in `language`. Times are UTC. A text that begins as a spreadsheet's formula does (`=`, `+`, `-` or `@`, wide ones too and after any spaces, a tab or a line break) has `'` put before it. No question or answer is in it. It is written as it is read, and what the caller may see is asked again all along: a file that breaks off, the caller having signed out or a read having failed, ends in an error and not as a whole one. It changes nothing.",
    query: "ModelCallFileQuery",
    success: {
      status: 200,
      download: "text/csv",
      description: "The file.",
    },
    errors: [400, 401, 403, 503],
  },
  {
    ...COMMON,
    path: "/v1/usage/model-calls",
    operationId: "listModelCalls",
    summary: "List a period's model calls",
    description: `The calls \`GET /v1/usage/model-calls/summary\` counts for the same query, one page at a time. ${WHOSE}\n\n\`sort=recent\` (the default) lists the latest to end first; \`longest\`, \`slowest_first_response\` and \`most_tokens\` leave out the calls without the figure they sort by. Read the next page with \`next_cursor\`, which is null on the last one; a cursor from another sort is 400. A page may hold fewer calls than \`limit\` and still have a next one. \`turn_call\` is which call of its turn it is, from 1, and null beside a \`turn_sequence\` when the file storage lost calls that may be of that turn. \`tokens\` is null unless a successful answer began. \`place_label\` is the session's title or the Slack channel's name as the caller may see it; \`place_private\` is there, with no label, for a private channel the caller is not in.\n\n${MOVED} \`sort=recent\` takes any part of the time. It changes nothing.`,
    query: "ModelCallListQuery",
    success: {
      status: 200,
      schema: "ModelCallListResponse",
      description: "One page of calls.",
      example: { items: [CALL], next_cursor: null },
    },
    errors: [400, 401, 403, 503],
  },
  {
    ...COMMON,
    path: "/v1/usage/model-calls/{id}",
    operationId: "getModelCall",
    summary: "Get one model call",
    description:
      "One call, what it cost, and how it compares. `usual` is the medians of the calls that succeeded on the same connection and model in the last seven days, of those the caller may see: `answer_ms` is the time from the first response to the end. `near` is the calls just before and after it in its session, or in its conversation on the same day (UTC); its `call_count` is null when the file storage lost some of them, and its `position` when those may come before the call. `cost_usd` is null while the call is not settled or when nothing prices its model, and `cost_estimated` says that no report of its use came. `execution_id` and `trace_id`, the trace a monitoring tool would show, are for the workspace's owners and null for anyone else. `tools` is what the call asked for, in order, as `GET /v1/usage/tools/{name}/calls` lists them: found by the number the provider gave the answer, never by the time, so it is empty when the provider gave none, the session's events are archived, or the file storage lost calls about its time. A call the caller may not see answers 404, as one that does not exist does, and so does a call with no cost that was moved to file storage unless `from` and `to` name its day. It changes nothing.",
    query: "ModelCallDetailQuery",
    success: {
      status: 200,
      schema: "ModelCallDetailResponse",
      description: "The call.",
      example: {
        call: CALL,
        http_status: 200,
        provider_request_id: "req_011CSHoEeqs5C35K2UUqR7Fy",
        attempt_id: "att_01",
        conversation_turn_id: null,
        execution_id: null,
        trace_id: null,
        cost_usd: "0.048200",
        cost_estimated: false,
        usual: {
          call_count: 412,
          first_response_ms: 880,
          answer_ms: 7600,
          cache_read_share: 0.94,
        },
        near: { call_count: 31, position: 12, items: [CALL] },
        tools: [
          {
            name: "Bash",
            occurred_at: "2026-12-24T03:14:07.200Z",
            duration_ms: 3120,
            outcome: "ok",
          },
        ],
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
] as const satisfies readonly RouteDeclaration[];
