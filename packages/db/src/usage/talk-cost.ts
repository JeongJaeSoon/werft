import { INITIATOR_ROOT_KINDS, INITIATOR_VALUES } from "@werft-ai/contracts";
import type { UsageConversationCostRecord } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { closedCallCost } from "../limits/index.ts";
import { conversationCalls } from "../schema.ts";

// A call's cost is what settled it (conversation_calls_settled_check) or, for
// one whose unknown end was closed, what the budget spent on it: the close's
// charge until its late report replaces it. A reserved or in-flight call, or
// a timed-out one not closed yet, keeps the figure incomplete, as an open or
// unreported turn keeps a session's. A released one never ran and is read
// nowhere (talkInPeriod), so an agent with only those has no row.
const closed = closedCallCost({
  id: sql`${conversationCalls.id}`,
  state: sql`${conversationCalls.state}`,
});
export const talkFrom = sql`${conversationCalls} ${closed.join}`;
export const talkCost = sql`coalesce(${conversationCalls.costUsd}, ${closed.costUsd})`;
// Settled or closed on a model nothing prices: its cost is 0 for want of one.
// A call still open goes by what it was issued for.
export const talkUnpriced = sql`coalesce(${conversationCalls.pricedBy}, ${conversationCalls.reservePricedBy}) = 'unknown'`;
export const talkIncomplete = sql`${conversationCalls.state} IN ('reserved', 'in_flight', 'timed_out', 'resolved') AND NOT ${closed.known}`;

// Each split of a conversation's cost is one FILTER list over the calls.
const TALK_BY_CLASS = [
  ["judgment", sql`${conversationCalls.callClass} = 'm1'`],
  ["turn", sql`${conversationCalls.callClass} = 'm2'`],
  ["summary", sql`${conversationCalls.callClass} = 'summary'`],
  ["other", sql`${conversationCalls.callClass} IS NULL`],
] as const;

export const rootKindIn = (kinds: readonly string[]) =>
  sql`${conversationCalls.rootKind} IN (${sql.join(
    kinds.map((kind) => sql`${kind}`),
    sql`, `,
  )})`;

// Who started the call's chain, on the split the turn list filters by; every
// root kind is on one side, so the sides add up to the cost.
const TALK_BY_REQUESTER = INITIATOR_VALUES.map(
  (side) => [side, rootKindIn(INITIATOR_ROOT_KINDS[side])] as const,
);

const TALK_SPLITS = [...TALK_BY_CLASS, ...TALK_BY_REQUESTER];

export const talkFigures = sql.join(
  [
    sql`count(*) AS call_count`,
    sql`coalesce(sum(${talkCost}), 0) AS cost_usd`,
    sql`count(*) FILTER (WHERE ${talkIncomplete}) AS incomplete`,
    sql`count(*) FILTER (WHERE ${talkUnpriced}) AS unpriced`,
    ...TALK_SPLITS.flatMap(([name, where]) => [
      sql`coalesce(sum(${talkCost}) FILTER (WHERE ${where}), 0) AS ${sql.raw(`${name}_usd`)}`,
      sql`count(*) FILTER (WHERE ${where} AND ${talkUnpriced}) AS ${sql.raw(`${name}_unpriced`)}`,
    ]),
  ],
  sql`, `,
);

type TalkSplit = (typeof TALK_SPLITS)[number][0];

export type TalkColumns = {
  talk_call_count: number;
  talk_cost_usd: string;
  talk_incomplete: number;
  talk_unpriced: number;
} & Record<`talk_${TalkSplit}_usd`, string> &
  Record<`talk_${TalkSplit}_unpriced`, number>;

/** `talkFigures` as `talk`, for a key that may have none. */
export const talkSelect = sql.join(
  [
    sql`coalesce(talk.call_count, 0)::int AS talk_call_count`,
    sql`coalesce(talk.cost_usd, 0)::text AS talk_cost_usd`,
    sql`coalesce(talk.incomplete, 0)::int AS talk_incomplete`,
    sql`coalesce(talk.unpriced, 0)::int AS talk_unpriced`,
    ...TALK_SPLITS.flatMap(([name]) => [
      sql`coalesce(talk.${sql.raw(`${name}_usd`)}, 0)::text AS ${sql.raw(`talk_${name}_usd`)}`,
      sql`coalesce(talk.${sql.raw(`${name}_unpriced`)}, 0)::int AS ${sql.raw(`talk_${name}_unpriced`)}`,
    ]),
  ],
  sql`, `,
);

export function talkOf(row: TalkColumns): UsageConversationCostRecord {
  return {
    callCount: row.talk_call_count,
    costUsd: row.talk_cost_usd,
    incompleteCallCount: row.talk_incomplete,
    byClass: {
      judgmentUsd: row.talk_judgment_usd,
      turnUsd: row.talk_turn_usd,
      summaryUsd: row.talk_summary_usd,
      otherUsd: row.talk_other_usd,
    },
    byRequester: {
      personUsd: row.talk_person_usd,
      agentUsd: row.talk_agent_usd,
    },
    unknownPriceCalls: {
      callCount: row.talk_unpriced,
      byClass: {
        judgment: row.talk_judgment_unpriced,
        turn: row.talk_turn_unpriced,
        summary: row.talk_summary_unpriced,
        other: row.talk_other_unpriced,
      },
      byRequester: {
        person: row.talk_person_unpriced,
        agent: row.talk_agent_unpriced,
      },
    },
  };
}
