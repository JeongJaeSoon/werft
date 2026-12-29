import { z } from "zod";

import { conversationKindSchema } from "../domain/conversation.ts";
import { costUsdSchema } from "../domain/cost.ts";
import {
  MODEL_CALL_KIND_VALUES,
  MODEL_CALL_RESULT_VALUES,
} from "../domain/model-call.ts";
import {
  agentIdSchema,
  opaqueCursorSchema,
  sessionIdSchema,
  timestampSchema,
} from "../shared/index.ts";
import { USAGE_TOOL_CALL_OUTCOME_VALUES } from "./usage.ts";

/** From this many milliseconds a call counts as slow. */
export const MODEL_CALL_SLOW_MS = 10_000;

const countSchema = z.number().int().nonnegative();
const msSchema = countSchema;

/** Calls by the result a person is shown; one with none has no key. */
const resultCountsSchema = z.partialRecord(
  z.enum(MODEL_CALL_RESULT_VALUES),
  countSchema,
);
const latencySchema = z
  .object({
    // null with no call that had an answer.
    p50_ms: msSchema.nullable(),
    p95_ms: msSchema.nullable(),
  })
  .strict();
const tokensSchema = z
  .object({
    input: countSchema,
    output: countSchema,
    cache_creation: countSchema,
    cache_read: countSchema,
  })
  .strict();
const periodSchema = z
  .object({ since: timestampSchema, until: timestampSchema })
  .strict();

// Beside a null id and label: an agent GET /v1/sessions does not name to the
// caller. Absent with one there is none of any more.
const agentHiddenSchema = z.literal(true).optional();

// On an answer to a search by text: some channel's name was not known, so
// calls made there may be left out. It says nothing of what was looked for.
const channelsUnconfirmedSchema = z.literal(true).optional();

/** `results` is empty for a value the other filters leave no call of. */
const choiceSchema = z
  .object({
    key: z.string().nullable(),
    results: resultCountsSchema,
  })
  .strict();

/** GET /v1/usage/model-calls/summary: the figures, the graph and the filters. */
export const modelCallSummaryResponseSchema = z
  .object({
    period: periodSchema,
    refreshed_at: timestampSchema,
    // The hour of the workspace's first call, whoever may see it; null with
    // none recorded yet.
    recorded_since: timestampSchema.nullable(),
    // Every bucket of the period in order, one with no call too. A part of
    // the period, asked for with `from` and `to`, is one.
    buckets: z.array(
      z
        .object({
          since: timestampSchema,
          results: resultCountsSchema,
          tokens: tokensSchema,
          first_response: latencySchema,
        })
        .strict(),
    ),
    first_response: latencySchema,
    // Of the period, whatever the filters keep.
    period_call_count: countSchema,
    // What each filter would keep, under the others.
    filters: z
      .object({
        results: resultCountsSchema,
        slow: countSchema,
        models: z.array(choiceSchema),
        agents: z.array(
          // A null label is an agent there is none of any more, and with
          // `agent_hidden` all those hidden from the caller, as one.
          choiceSchema
            .extend({
              label: z.string().nullable(),
              agent_hidden: agentHiddenSchema,
            })
            .strict(),
        ),
        connections: z.array(choiceSchema),
        kinds: z.array(choiceSchema),
      })
      .strict(),
    channels_unconfirmed: channelsUnconfirmedSchema,
  })
  .strict();

/** GET /v1/usage/model-calls/duration, on the summary's query. */
export const modelCallDurationResponseSchema = z
  .object({
    p50_ms: msSchema.nullable(),
    channels_unconfirmed: channelsUnconfirmedSchema,
  })
  .strict();

/**
 * How a connection does, the first of these that holds:
 *
 * - `idle`: no call.
 * - `busy`: in one hour a model turned away two calls or more, over one in five.
 * - `recovered`: it did, and that model succeeded five times since.
 * - `failing`: two other failures or more, over one in ten.
 * - `slow`: half its first responses took three seconds or more.
 * - `ok`: none of these.
 */
export const MODEL_CONNECTION_STATE_VALUES = [
  "idle",
  "busy",
  "recovered",
  "failing",
  "slow",
  "ok",
] as const;
export type ModelConnectionState =
  (typeof MODEL_CONNECTION_STATE_VALUES)[number];

/**
 * GET /v1/usage/model-calls/connections: how each connection did, by every
 * call the caller may see; no filter narrows it. A workspace's owner is told
 * its connections with no call too, and anyone else none of a connection
 * whose calls they may not see.
 */
export const modelCallConnectionsResponseSchema = z
  .object({
    period: periodSchema,
    refreshed_at: timestampSchema,
    connections: z.array(
      z
        .object({
          connection_id: z.string(),
          state: z.enum(MODEL_CONNECTION_STATE_VALUES),
          // Those whose end is known, and of them those that failed.
          call_count: countSchema,
          failed_count: countSchema,
          first_response_p50_ms: msSchema.nullable(),
          // Of the whole period: its latest failure, and how often the same
          // model succeeded after it.
          last_failed_at: timestampSchema.nullable(),
          succeeded_since: countSchema,
        })
        .strict(),
    ),
  })
  .strict();

/**
 * GET /v1/usage/model-calls/busy: when a model was busy in the period, latest
 * first. Found among every call the caller may see and counted among those
 * the scope and the filters keep, `result` aside; one with no failure left
 * among them is not told of.
 */
export const modelCallBusyResponseSchema = z
  .object({
    spells: z.array(
      z
        .object({
          since: timestampSchema,
          until: timestampSchema,
          model: z.string(),
          connection_ids: z.array(z.string()).min(1),
          call_count: countSchema,
          failed_count: countSchema,
          // The other models of the same connections, meanwhile.
          other_call_count: countSchema,
          other_failed_count: countSchema,
          last_failed_at: timestampSchema,
          succeeded_since: countSchema,
        })
        .strict(),
    ),
    channels_unconfirmed: channelsUnconfirmedSchema,
  })
  .strict();

export const modelCallSchema = z
  .object({
    id: z.string(),
    ended_at: timestampSchema,
    result: z.enum(MODEL_CALL_RESULT_VALUES),
    kind: z.enum(MODEL_CALL_KIND_VALUES),
    model: z.string(),
    connection_id: z.string().nullable(),
    agent_id: agentIdSchema.nullable(),
    agent_label: z.string().nullable(),
    agent_hidden: agentHiddenSchema,
    session_id: sessionIdSchema.nullable(),
    conversation_id: z.uuid().nullable(),
    conversation_kind: conversationKindSchema.nullable(),
    // The session's title, unless withheld, or its Slack channel's name as the
    // reader may see it; else null.
    place_label: z.string().nullable(),
    // True for a private channel the reader is not in: it has no label.
    place_private: z.literal(true).optional(),
    // The number of its turn and of the call in it, from 1. The call's is null
    // beside a turn when the file storage lost calls that may be of that turn.
    turn_sequence: countSchema.nullable(),
    turn_call: countSchema.nullable(),
    // null unless a successful answer began.
    tokens: tokensSchema.nullable(),
    first_response_ms: msSchema.nullable(),
    duration_ms: msSchema.nullable(),
  })
  .strict();

/** GET /v1/usage/model-calls. */
export const modelCallListResponseSchema = z
  .object({
    items: z.array(modelCallSchema),
    next_cursor: opaqueCursorSchema.nullable(),
    channels_unconfirmed: channelsUnconfirmedSchema,
  })
  .strict();

export const MODEL_CALL_NUMBER_VALUES = [
  "call",
  "session",
  "conversation_turn",
  "attempt",
  "execution",
  "agent",
  "provider_request",
] as const;

/**
 * GET /v1/usage/model-calls/find: the calls a number names, newest first,
 * whatever the period unless one is given. A number the caller may see no call
 * of answers as one there is none of.
 */
export const modelCallFindResponseSchema = z
  .object({
    // What the number is of; null when it names no call.
    found: z.enum(MODEL_CALL_NUMBER_VALUES).nullable(),
    items: z.array(modelCallSchema),
    next_cursor: opaqueCursorSchema.nullable(),
    // With nothing found and no `from` and `to` given: the last day (UTC) with
    // calls in file storage. One of them with no cost is found only by its day.
    moved_through: z.iso.date().optional(),
  })
  .strict();

/** GET /v1/usage/model-calls/{id}: 404 for a call the caller may not see. */
export const modelCallDetailResponseSchema = z
  .object({
    call: modelCallSchema,
    http_status: z.number().int().nullable(),
    provider_request_id: z.string().nullable(),
    attempt_id: z.string().nullable(),
    conversation_turn_id: z.uuid().nullable(),
    // For a workspace's owner alone, of a session's call.
    execution_id: z.string().nullable(),
    trace_id: z.string().nullable(),
    // null while the call is not settled, or when nothing prices its model.
    cost_usd: costUsdSchema.nullable(),
    cost_estimated: z.boolean(),
    // Of the calls of its connection and model that succeeded in seven days.
    usual: z
      .object({
        call_count: countSchema,
        first_response_ms: msSchema.nullable(),
        answer_ms: msSchema.nullable(),
        // Of a call's input tokens, those read from the cache: 0 to 1.
        cache_read_share: z.number().min(0).max(1).nullable(),
      })
      .strict(),
    // The calls about it in its session or conversation, oldest first.
    near: z
      .object({
        // Null for what cannot be told since the file storage lost some.
        call_count: countSchema.nullable(),
        // Which of them it is, from 1.
        position: countSchema.nullable(),
        items: z.array(modelCallSchema),
      })
      .strict(),
    // What it asked for, in order: empty for a call that asked for no tool or
    // whose tools are not known. An API from before it answers without it.
    tools: z
      .array(
        z
          .object({
            name: z.string(),
            occurred_at: timestampSchema,
            duration_ms: msSchema.nullable(),
            outcome: z.enum(USAGE_TOOL_CALL_OUTCOME_VALUES),
          })
          .strict(),
      )
      .optional(),
  })
  .strict();

export type ModelCallSummaryResponse = z.infer<
  typeof modelCallSummaryResponseSchema
>;
export type ModelCallConnectionsResponse = z.infer<
  typeof modelCallConnectionsResponseSchema
>;
export type ModelCallBusyResponse = z.infer<typeof modelCallBusyResponseSchema>;
export type ModelCallFindResponse = z.infer<typeof modelCallFindResponseSchema>;
export type ModelCallDurationResponse = z.infer<
  typeof modelCallDurationResponseSchema
>;
export type ModelCallListResponse = z.infer<typeof modelCallListResponseSchema>;
export type ModelCallDetailResponse = z.infer<
  typeof modelCallDetailResponseSchema
>;
export type ModelCall = z.infer<typeof modelCallSchema>;
