import {
  MODEL_CALL_PERIODS,
  type ModelCall,
  type ModelCallBusyQuery,
  type ModelCallBusyResponse,
  type ModelCallConnectionsQuery,
  type ModelCallConnectionsResponse,
  type ModelCallDetailQuery,
  type ModelCallDetailResponse,
  type ModelCallDurationResponse,
  type ModelCallFindQuery,
  type ModelCallFindResponse,
  type ModelCallListQuery,
  type ModelCallListResponse,
  type ModelCallPeriodName,
  type ModelCallResult,
  type ModelCallSummaryQuery,
  type ModelCallSummaryResponse,
  type ModelConnectionState,
  modelCallResultOf,
  type SlackStartChannel,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  type ConversationChannels,
  requirePermitted,
  type SearchedChannels,
  SessionServiceError,
} from "../access-control/index.ts";
import { modelCallReaderOf } from "./model-call-reader.ts";
import type {
  ModelCallBusySpell,
  ModelCallChoice,
  ModelCallEndCount,
  ModelCallFilter,
  ModelCallHealth,
  ModelCallNames,
  ModelCallNumber,
  ModelCallPeriod,
  ModelCallReader,
  ModelCallRow,
  ModelCallStore,
  ModelCallTokens,
} from "./ports/model-call-store.ts";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** How many calls after a busy hour say it is over. */
const RECOVERED_AFTER = 5;
const SLOW_FIRST_RESPONSE_MS = 3_000;
/** The calls told about one in its session or channel. */
const NEAR = 5;
const FILE_CHUNK = 1_000;

const iso = (at: string) => new Date(at).toISOString();

function periodOf(
  query: {
    period: ModelCallPeriodName;
    from?: Date | undefined;
    to?: Date | undefined;
  },
  now: Date,
) {
  const { buckets, seconds } = MODEL_CALL_PERIODS[query.period];
  const width = seconds * 1_000;
  const until = Math.ceil(now.getTime() / width) * width;
  const daily = query.period === "30d";
  const whole: ModelCallPeriod = {
    since: new Date(until - buckets * width),
    until: new Date(until),
    daily,
  };
  const { from, to } = query;
  if (from === undefined || to === undefined) {
    return { whole, picked: whole, buckets };
  }
  const picked: ModelCallPeriod = {
    since: from,
    until: to,
    daily:
      daily && from.getTime() % DAY_MS === 0 && to.getTime() % DAY_MS === 0,
  };
  if (from >= whole.since && to <= whole.until) {
    return { whole, picked, buckets: 1 };
  }
  // A time kept in an address, that the period has left behind since.
  const since = Math.floor(from.getTime() / width) * width;
  const end = Math.ceil(to.getTime() / width) * width;
  return {
    whole: { since: new Date(since), until: new Date(end), daily },
    picked,
    buckets: 1,
  };
}

/** Where a call is looked for by its number; everywhere when no time is given. */
const dayOf = ({ from, to }: ModelCallDetailQuery) =>
  from && to ? { since: from, until: to, daily: false } : undefined;

const told = ({ since, until }: ModelCallPeriod) => ({
  since: since.toISOString(),
  until: until.toISOString(),
});

function filterOf(
  query: Omit<ModelCallBusyQuery, "scope" | "period">,
): ModelCallFilter {
  return {
    ...(query.result && { results: query.result }),
    ...(query.model && { models: query.model }),
    ...(query.agent_id && { agentIds: query.agent_id }),
    ...(query.connection_id && { connectionIds: query.connection_id }),
    ...(query.kind && { kinds: query.kind }),
    ...(query.slow && { slow: true }),
    ...(query.session_id && { sessionId: query.session_id }),
    ...(query.conversation_id && { conversationId: query.conversation_id }),
    ...(query.q && { text: query.q }),
  };
}

const resultOf = (call: {
  endedAs: ModelCallEndCount["endedAs"];
  httpStatus: number | null;
}): ModelCallResult => {
  const { outcome, reason } = modelCallResultOf({
    end: call.endedAs,
    httpStatus: call.httpStatus,
  });
  // A failure always has its reason.
  return reason ?? (outcome as ModelCallResult);
};

function resultsOf(ends: readonly ModelCallEndCount[]) {
  const counts: Partial<Record<ModelCallResult, number>> = {};
  for (const end of ends) {
    const result = resultOf(end);
    counts[result] = (counts[result] ?? 0) + end.calls;
  }
  return counts;
}

const choiceOf = ({ key, ends }: ModelCallChoice<string | null>) => ({
  key,
  results: resultsOf(ends),
});

const tokensOf = (tokens: ModelCallTokens) => ({
  input: tokens.input,
  output: tokens.output,
  cache_creation: tokens.cacheCreation,
  cache_read: tokens.cacheRead,
});

const hides = ({ hiddenAgentIds }: ModelCallReader, agentId: string | null) =>
  agentId !== null && hiddenAgentIds.includes(agentId);

/** A call's names with its channel as the reader may see it. */
type ToldNames = ModelCallNames & { slackChannel: SlackStartChannel | null };

function callOf(
  reader: ModelCallReader,
  row: ModelCallRow,
  names: ToldNames | undefined,
) {
  const channel = names?.slackChannel ?? null;
  return {
    id: row.exchangeId,
    ended_at: iso(row.endedAt),
    result: resultOf(row),
    kind: row.kind,
    model: row.model,
    connection_id: row.connectionId,
    ...(hides(reader, row.agentId)
      ? { agent_id: null, agent_label: null, agent_hidden: true as const }
      : { agent_id: row.agentId, agent_label: names?.agentName ?? null }),
    session_id: row.sessionId,
    conversation_id: row.conversationId,
    conversation_kind: names?.conversationKind ?? null,
    place_label: names?.sessionTitle ?? channel?.name ?? null,
    ...(channel !== null && channel.name === null
      ? { place_private: true as const }
      : {}),
    turn_sequence: row.turnSequence,
    turn_call: row.turnCall,
    tokens:
      row.tokens === null
        ? null
        : tokensOf({
            input: row.inputTokens ?? 0,
            output: row.outputTokens ?? 0,
            cacheCreation: row.cacheCreationInputTokens ?? 0,
            cacheRead: row.cacheReadInputTokens ?? 0,
          }),
    first_response_ms: row.firstHeaderMs,
    duration_ms: row.durationMs,
  } satisfies ModelCall;
}

type Spell = Omit<ModelCallBusySpell, "connectionIds"> & {
  connectionIds: string[];
};

/** Touching hours are one spell, and so is one model's on many connections. */
export function modelCallSpells(
  hours: ModelCallHealth["busyHours"],
  period: ModelCallPeriod,
): Spell[] {
  const own: Spell[] = [];
  for (const { connectionId, model, hour } of hours
    .slice()
    .sort((a, b) => Date.parse(iso(a.hour)) - Date.parse(iso(b.hour)))) {
    const from = new Date(hour).getTime();
    const until = new Date(from + HOUR_MS);
    const last = own.find(
      (spell) =>
        spell.model === model &&
        spell.connectionIds[0] === connectionId &&
        spell.until.getTime() === from,
    );
    if (last) last.until = until;
    else {
      own.push({
        model,
        connectionIds: [connectionId],
        since: new Date(Math.max(from, period.since.getTime())),
        until,
      });
    }
  }
  const spells: Spell[] = [];
  for (const spell of own) {
    // In order of when each began, so it can only reach the end of another.
    const other = spells.find(
      ({ model, until }) => model === spell.model && spell.since < until,
    );
    if (other) {
      if (spell.until > other.until) other.until = spell.until;
      other.connectionIds = [
        ...new Set([...other.connectionIds, ...spell.connectionIds]),
      ];
    } else spells.push(spell);
  }
  return spells;
}

/** `picked`: the part of the period whose calls `health` counts. */
export function modelConnectionState(
  connectionId: string,
  health: ModelCallHealth,
  picked: ModelCallPeriod,
): ModelConnectionState {
  const own = health.connections.find((of) => of.connectionId === connectionId);
  if (!own?.every) return "idle";
  const busy = health.busyHours
    .filter((of) => {
      const from = new Date(of.hour).getTime();
      return (
        of.connectionId === connectionId &&
        from < picked.until.getTime() &&
        from + HOUR_MS > picked.since.getTime()
      );
    })
    .sort((a, b) => Date.parse(iso(a.hour)) - Date.parse(iso(b.hour)))
    .at(-1);
  if (busy) {
    const since = health.models.find(
      (of) => of.connectionId === connectionId && of.model === busy.model,
    );
    return (since?.succeededSince ?? 0) >= RECOVERED_AFTER
      ? "recovered"
      : "busy";
  }
  const others = own.failed - own.busy;
  if (others >= 2 && others * 10 > own.calls) return "failing";
  return (own.p50Ms ?? 0) >= SLOW_FIRST_RESPONSE_MS ? "slow" : "ok";
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const UUID_START = /^[0-9a-f]{8}$/i;

/** What a number may be of, by its shape: the first that names a call is it. */
function numbersOf(
  text: string,
  everyAgent: boolean,
): {
  found: NonNullable<ModelCallFindResponse["found"]>;
  of: ModelCallNumber;
}[] {
  if (UUID.test(text)) {
    const id = text.toLowerCase();
    return [
      { found: "call", of: { exchangeId: id } },
      { found: "session", of: { sessionId: id } },
      { found: "conversation_turn", of: { conversationTurnId: id } },
      { found: "agent", of: { agentId: id } },
    ];
  }
  if (UUID_START.test(text)) {
    return [{ found: "call", of: { exchangeIdStart: text.toLowerCase() } }];
  }
  return [
    { found: "call", of: { exchangeId: text } },
    { found: "attempt", of: { attemptId: text } },
    { found: "provider_request", of: { providerRequestId: text } },
    // A number of the operator's own.
    ...(everyAgent
      ? [{ found: "execution" as const, of: { executionId: text } }]
      : []),
  ];
}

export type ModelCallFileChunk = {
  calls: { call: ModelCall; costUsd: string | null }[];
  gap: { channels_unconfirmed?: true };
};

export function createModelCallService(deps: {
  authorization: AuthorizationPolicy;
  store: ModelCallStore;
  channels: ConversationChannels;
  channelsSearched: SearchedChannels;
  /** The ids of the registered model connections. */
  connectionIds: () => readonly string[];
  /** Derived, never kept: a call cannot be found by one. */
  traceIds: {
    turn(sessionId: string, turnSequence: number): string;
    conversationTurn(turnId: string): string;
  };
  now?: () => Date;
}) {
  const { authorization, store, now = () => new Date() } = deps;

  /**
   * Whose calls this read is of, asked of the policy each time: `me`, the
   * caller's own; `all`, those of every agent whose usage they read too.
   */
  async function readerFor(
    actor: Caller,
    scope: "me" | "all",
  ): Promise<{ reader: ModelCallReader; everyAgent: boolean }> {
    await requirePermitted(authorization, actor, "session.read", {
      kind: "session",
      id: null,
    });
    const userId = actor.actor?.userId ?? null;
    if (userId === null) {
      throw new SessionServiceError(
        "FORBIDDEN",
        "Model calls are read by a signed-in person",
      );
    }
    return modelCallReaderOf(deps, actor, userId, scope);
  }

  /**
   * The filter of `query`, its text looked for in the names the caller is
   * told. `gap` says that some of the channels of the period could not be
   * named: whatever the text, so that it never tells what one is called.
   */
  const filterFor = async (
    actor: Caller,
    reader: ModelCallReader,
    query: Parameters<typeof filterOf>[0],
    period: ModelCallPeriod,
  ): Promise<{
    filter: ModelCallFilter;
    gap: { channels_unconfirmed?: true };
  }> => {
    const filter = filterOf(query);
    if (filter.text === undefined) return { filter, gap: {} };
    const text = filter.text.toLowerCase();
    const calling = await store.channelsCalling(reader, period);
    const named = await deps.channelsSearched(actor, calling);
    return {
      filter: {
        ...filter,
        channelsNamed: calling.flatMap(({ id }, index) =>
          named[index]?.name?.toLowerCase().includes(text) ? [id] : [],
        ),
      },
      gap: calling.some((_, index) => !named[index])
        ? { channels_unconfirmed: true }
        : {},
    };
  };

  const namesOf = async (
    actor: Caller,
    reader: ModelCallReader,
    rows: readonly ModelCallRow[],
  ): Promise<Map<string, ToldNames>> => {
    const names = [...(await store.names(reader, rows))];
    const channels = await deps.channels(
      actor,
      names.map(([, { channel }]) => channel),
    );
    return new Map(
      names.map(([id, of], index) => [
        id,
        { ...of, slackChannel: channels[index] ?? null },
      ]),
    );
  };

  const callsOf = async (
    actor: Caller,
    reader: ModelCallReader,
    rows: readonly ModelCallRow[],
  ) => {
    const names = await namesOf(actor, reader, rows);
    return rows.map((row) => callOf(reader, row, names.get(row.exchangeId)));
  };

  /**
   * The first page with a call on it. One with none and others after it may
   * hold calls the reader may not see, so neither it nor its end is told.
   */
  const numbered: ModelCallStore["numbered"] = async (reader, of, page) => {
    const read = await store.numbered(reader, of, page);
    return read.rows.length > 0 || read.next === null
      ? read
      : numbered(reader, of, { ...page, after: read.next });
  };

  return {
    async getModelCallSummary(
      actor: Caller,
      query: ModelCallSummaryQuery,
    ): Promise<ModelCallSummaryResponse> {
      const { reader } = await readerFor(actor, query.scope);
      const readAt = now();
      const { picked, buckets } = periodOf(query, readAt);
      const { filter, gap } = await filterFor(actor, reader, query, picked);
      const [summary, recordedSince] = await Promise.all([
        store.summary(reader, picked, filter, buckets),
        store.recordedSince(reader.workspaceId),
      ]);
      const { counts } = summary;
      const named = counts.agents.filter(({ key }) => !hides(reader, key));
      const hidden = counts.agents.filter(({ key }) => hides(reader, key));
      const labels = await store.agentNames(
        reader.workspaceId,
        named.flatMap(({ key }) => key ?? []),
      );
      return {
        period: told(picked),
        refreshed_at: readAt.toISOString(),
        recorded_since: recordedSince?.toISOString() ?? null,
        buckets: summary.buckets.map((bucket) => ({
          since: bucket.since.toISOString(),
          results: resultsOf(bucket.ends),
          tokens: tokensOf(bucket.tokens),
          first_response: { p50_ms: bucket.p50Ms, p95_ms: bucket.p95Ms },
        })),
        first_response: {
          p50_ms: summary.firstResponse.p50Ms,
          p95_ms: summary.firstResponse.p95Ms,
        },
        period_call_count: counts.all,
        filters: {
          results: resultsOf(counts.ends),
          slow: counts.slow,
          models: counts.models.map(choiceOf),
          agents: [
            ...named.map((choice) => ({
              ...choiceOf(choice),
              label: labels.get(choice.key ?? "") ?? null,
            })),
            // How many agents are hidden is not told either.
            ...(hidden.length > 0
              ? [
                  {
                    ...choiceOf({
                      key: null,
                      ends: hidden.flatMap(({ ends }) => ends),
                    }),
                    label: null,
                    agent_hidden: true as const,
                  },
                ]
              : []),
          ],
          connections: counts.connections.map(choiceOf),
          kinds: counts.kinds.map(choiceOf),
        },
        ...gap,
      };
    },

    async getModelCallDuration(
      actor: Caller,
      query: ModelCallSummaryQuery,
    ): Promise<ModelCallDurationResponse> {
      const { reader } = await readerFor(actor, query.scope);
      const { picked } = periodOf(query, now());
      const { filter, gap } = await filterFor(actor, reader, query, picked);
      return { p50_ms: await store.took(reader, picked, filter), ...gap };
    },

    async getModelCallConnections(
      actor: Caller,
      query: ModelCallConnectionsQuery,
    ): Promise<ModelCallConnectionsResponse> {
      const { reader, everyAgent } = await readerFor(actor, "all");
      const readAt = now();
      const { whole, picked } = periodOf(query, readAt);
      const health = await store.health(reader, whole, picked);
      const ids = new Set([
        ...(everyAgent ? deps.connectionIds() : []),
        ...health.models.map(({ connectionId }) => connectionId),
      ]);
      return {
        period: told(picked),
        refreshed_at: readAt.toISOString(),
        connections: [...ids].sort().map((id) => {
          const own = health.connections.find((of) => of.connectionId === id);
          const last = health.models
            .filter((of) => of.connectionId === id)
            .flatMap(({ lastFailedAt, succeededSince }) =>
              lastFailedAt === null
                ? []
                : [{ at: iso(lastFailedAt), succeededSince }],
            )
            .sort((a, b) => (a.at < b.at ? 1 : -1))[0];
          return {
            connection_id: id,
            state: modelConnectionState(id, health, picked),
            call_count: own?.calls ?? 0,
            failed_count: own?.failed ?? 0,
            first_response_p50_ms: own?.p50Ms ?? null,
            last_failed_at: last?.at ?? null,
            succeeded_since: last?.succeededSince ?? 0,
          };
        }),
      };
    },

    async getModelCallBusy(
      actor: Caller,
      query: ModelCallBusyQuery,
    ): Promise<ModelCallBusyResponse> {
      const [{ reader: every }, { reader }] = await Promise.all([
        readerFor(actor, "all"),
        readerFor(actor, query.scope),
      ]);
      const { whole } = periodOf(query, now());
      // Its hours are of the whole period; the figures of no part are wanted.
      const { busyHours } = await store.health(every, whole, {
        since: whole.since,
        until: whole.since,
      });
      const spells = modelCallSpells(busyHours, whole);
      const {
        filter: { results: _, ...filter },
        gap,
      } = await filterFor(actor, reader, query, whole);
      const counts = await store.busy(reader, spells, filter, whole.until);
      return {
        spells: spells
          .flatMap((spell, index) => {
            const count = counts[index];
            return count?.lastFailedAt && count.failed > 0
              ? [
                  {
                    ...told(spell),
                    model: spell.model,
                    connection_ids: spell.connectionIds,
                    call_count: count.calls,
                    failed_count: count.failed,
                    other_call_count: count.otherCalls,
                    other_failed_count: count.otherFailed,
                    last_failed_at: count.lastFailedAt.toISOString(),
                    succeeded_since: count.succeededSince,
                  },
                ]
              : [];
          })
          .sort((a, b) => (a.until < b.until ? 1 : -1)),
        ...gap,
      };
    },

    async listModelCalls(
      actor: Caller,
      query: ModelCallListQuery,
    ): Promise<ModelCallListResponse> {
      const { reader } = await readerFor(actor, query.scope);
      const { picked } = periodOf(query, now());
      const { filter, gap } = await filterFor(actor, reader, query, picked);
      const { rows, next } = await store.page(reader, picked, filter, {
        sort: query.sort,
        limit: query.limit,
        ...(query.cursor !== undefined && { after: query.cursor }),
      });
      const items = await callsOf(actor, reader, rows);
      return { items, next_cursor: next, ...gap };
    },

    /**
     * Each call of the period and what it cost, a chunk at a time. Whose they
     * may be is asked anew for each: a right lost meanwhile ends there. The
     * last says whether any of them had a `gap`.
     */
    async *exportModelCalls(
      actor: Caller,
      query: ModelCallSummaryQuery,
    ): AsyncGenerator<ModelCallFileChunk> {
      const { picked } = periodOf(query, now());
      let after: string | undefined;
      let anyGap: ModelCallFileChunk["gap"] = {};
      do {
        const { reader } = await readerFor(actor, query.scope);
        const { filter, gap } = await filterFor(actor, reader, query, picked);
        anyGap = { ...anyGap, ...gap };
        const { rows, next } = await store.chunk(reader, picked, filter, {
          limit: FILE_CHUNK,
          ...(after !== undefined && { after }),
        });
        const names = await namesOf(actor, reader, rows);
        const calls = rows.map((row) => {
          const own = names.get(row.exchangeId);
          return {
            call: callOf(reader, row, own),
            costUsd: own?.costUsd ?? null,
          };
        });
        yield { calls, gap: next === null ? anyGap : {} };
        after = next ?? undefined;
      } while (after !== undefined);
    },

    async findModelCalls(
      actor: Caller,
      query: ModelCallFindQuery,
    ): Promise<ModelCallFindResponse> {
      const { reader, everyAgent } = await readerFor(actor, "all");
      const period = dayOf(query);
      for (const { found, of } of numbersOf(query.number, everyAgent)) {
        const { rows, next } = await numbered(reader, of, {
          period,
          limit: query.limit,
          ...(query.cursor !== undefined && { after: query.cursor }),
        });
        if (rows.length > 0) {
          const items = await callsOf(actor, reader, rows);
          return { found, items, next_cursor: next };
        }
      }
      // The same whether there is no such call or the caller may not see it.
      const movedThrough =
        period === undefined
          ? await store.movedThrough(reader.workspaceId)
          : null;
      return {
        found: null,
        items: [],
        next_cursor: null,
        ...(movedThrough !== null && { moved_through: movedThrough }),
      };
    },

    async getModelCall(
      actor: Caller,
      id: string,
      query: ModelCallDetailQuery,
    ): Promise<ModelCallDetailResponse> {
      const { reader, everyAgent } = await readerFor(actor, "all");
      const { rows } = await numbered(
        reader,
        { exchangeId: id },
        { limit: 1, period: dayOf(query) },
      );
      const row = rows[0];
      if (row === undefined) {
        throw new SessionServiceError("NOT_FOUND", "Model call not found");
      }
      const { connectionId, model } = row;
      const [usual, near, tools] = await Promise.all([
        connectionId === null
          ? null
          : store.usual(reader, { connectionId, model }, now()),
        store.near(reader, row, NEAR),
        store.tools(reader, row),
      ]);
      const names = await namesOf(actor, reader, [row, ...near.rows]);
      const own = names.get(row.exchangeId);
      const turnId = own?.conversationTurnId ?? null;
      const { traceIds } = deps;
      const traceId =
        row.sessionId !== null && row.turnSequence !== null
          ? traceIds.turn(row.sessionId, row.turnSequence)
          : turnId === null
            ? null
            : traceIds.conversationTurn(turnId);
      return {
        call: callOf(reader, row, own),
        http_status: row.httpStatus,
        provider_request_id: row.providerRequestId,
        attempt_id: row.attemptId,
        conversation_turn_id: turnId,
        execution_id: everyAgent ? (own?.executionId ?? null) : null,
        trace_id: everyAgent ? traceId : null,
        cost_usd: own?.costUsd ?? null,
        cost_estimated: own?.costEstimated ?? false,
        usual: {
          call_count: usual?.calls ?? 0,
          first_response_ms: usual?.firstResponseMs ?? null,
          answer_ms: usual?.answerMs ?? null,
          cache_read_share: usual?.cacheRead ?? null,
        },
        near: {
          call_count: near.calls,
          position: near.position,
          items: near.rows.map((of) =>
            callOf(reader, of, names.get(of.exchangeId)),
          ),
        },
        tools: tools.map((tool) => ({
          name: tool.name,
          occurred_at: tool.occurredAt.toISOString(),
          duration_ms: tool.durationMs,
          outcome: tool.outcome,
        })),
      };
    },
  };
}

export type ModelCallService = ReturnType<typeof createModelCallService>;
