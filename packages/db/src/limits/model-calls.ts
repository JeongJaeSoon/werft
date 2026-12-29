import type {
  ConversationCallId,
  ConversationId,
  ModelCallEnd,
  ModelCallKind,
  ModelCallStreamError,
} from "@werft-ai/contracts";
import { and, eq, type SQL, sql } from "drizzle-orm";
import { workspaceStoppedOf } from "../access-control/index.ts";
import { fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  achievementJudgmentExchanges,
  achievementJudgments,
  achievementJudgmentUsage,
  agentReleases,
  budgetReservations,
  conversationCalls,
  modelCalls,
  providerExchanges,
  providerUsage,
  sessions,
} from "../schema.ts";
import { egressTurnStopped, lastHandedTurn } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { conversationCallOf } from "./budget-accounts.ts";
import { PROVIDER_EXCHANGE_LEASE_MS } from "./provider-exchanges.ts";

/** Whose call it was, by the ids its grant named. */
export type ModelCallOwner =
  | { sessionId: string; attemptId: string; title: boolean }
  | { judgmentId: string }
  | { conversationCallId: string };

export type EndedModelCall = {
  exchangeId: string;
  owner: ModelCallOwner;
  model: string;
  /** What the proxy saw; whether a person stopped a `cut` call is read here. */
  endedAs: Exclude<ModelCallEnd, "stopped" | "unreported">;
  httpStatus: number | null;
  streamError: ModelCallStreamError | null;
  providerRequestId: string | null;
  providerMessageId: string | null;
  inputTokens?: number;
  outputTokens?: number;
  cacheCreationInputTokens?: number;
  cacheReadInputTokens?: number;
  firstHeaderMs: number | null;
  durationMs: number;
  /** How long ago it ended, in ms. */
  endedAgoMs: number;
};

type OwnedCall = {
  kind: ModelCallKind;
  workspaceId: string | null;
  agentId: string | null;
  connectionId: string | null;
  sessionId: string | null;
  /** A conversation's call alone has these two. */
  conversationId?: ConversationId | null;
  requesterUserId?: string | null;
  /** A session's own call alone has these two. */
  attemptId?: string;
  turnSequence?: number | null;
  stopped: boolean;
};

const sessionConnection = sql<
  string | null
>`${sessions.runtimeSpec} -> 'connection' ->> 'id'`;

/** The agent of a session, by the release it runs. */
const sessionAgent = sql<string | null>`(
  SELECT ${agentReleases.agentId} FROM ${agentReleases}
  WHERE ${agentReleases.id} = ${sessions.agentReleaseId})`;

// A call an older image issued names no class: a turn's was m2.
const conversationCallKind = sql<ModelCallKind>`CASE
  WHEN ${conversationCalls.checkedSessionId} IS NOT NULL THEN 'answer_check'
  ELSE COALESCE(${conversationCalls.callClass}, 'm2') END`;

/**
 * The call as its own rows say, and null unless the money's rows hold the
 * exchange for the owner named: a report can place no call on another's
 * session. `stopped`: a person had stopped what the call was for.
 */
async function ownedCall(
  db: Database,
  { exchangeId, owner, durationMs, endedAgoMs }: EndedModelCall,
): Promise<OwnedCall | null> {
  if ("sessionId" in owner) {
    const heldBy = (table: typeof providerExchanges | typeof providerUsage) =>
      sql`EXISTS (SELECT 1 FROM ${table}
        WHERE ${table.exchangeId} = ${exchangeId}
          AND ${table.sessionId} = ${sessions.id}
          AND ${table.attemptId} = ${owner.attemptId})`;
    const [row] = await db
      .select({
        workspaceId: sessions.workspaceId,
        agentId: sessionAgent,
        connectionId: sessionConnection,
        // Handed by when the call went: a later turn's is not its own.
        turn: lastHandedTurn(
          owner.sessionId,
          owner.attemptId,
          fromDbNow(-(endedAgoMs + durationMs)),
        ),
      })
      .from(sessions)
      .where(
        and(
          eq(sessions.id, owner.sessionId),
          sql`(${heldBy(providerExchanges)} OR ${heldBy(providerUsage)})`,
        ),
      );
    if (row === undefined) return null;
    const { turn, ...call } = row;
    return {
      ...call,
      kind: owner.title ? "session_title" : "session",
      sessionId: owner.sessionId,
      attemptId: owner.attemptId,
      turnSequence: turn?.sequence ?? null,
      stopped: egressTurnStopped("provider", turn),
    };
  }
  if ("judgmentId" in owner) {
    const [row] = await db
      .select({
        workspaceId: achievementJudgments.workspaceId,
        agentId: sessionAgent,
        connectionId: sql<
          string | null
        >`COALESCE(${achievementJudgmentExchanges.connectionId}, ${achievementJudgments.connectionId})`,
        sessionId: achievementJudgments.sessionId,
        stopped: workspaceStoppedOf(sql`${achievementJudgments.workspaceId}`),
      })
      .from(achievementJudgments)
      .innerJoin(sessions, eq(sessions.id, achievementJudgments.sessionId))
      .leftJoin(
        achievementJudgmentExchanges,
        and(
          eq(achievementJudgmentExchanges.exchangeId, exchangeId),
          eq(achievementJudgmentExchanges.judgmentId, achievementJudgments.id),
        ),
      )
      .where(
        and(
          eq(achievementJudgments.id, owner.judgmentId),
          sql`(${achievementJudgmentExchanges.exchangeId} IS NOT NULL OR EXISTS (
            SELECT 1 FROM ${achievementJudgmentUsage}
            WHERE ${achievementJudgmentUsage.exchangeId} = ${exchangeId}
              AND ${achievementJudgmentUsage.judgmentId} = ${achievementJudgments.id}))`,
        ),
      );
    return row ? { ...row, kind: "achievement_judgment" } : null;
  }
  const [row] = await db
    .select({
      kind: conversationCallKind,
      sessionId: conversationCalls.checkedSessionId,
      workspaceId: conversationCalls.workspaceId,
      agentId: conversationCalls.agentId,
      connectionId: conversationCalls.connectionId,
      conversationId: conversationCalls.conversationId,
      requesterUserId: conversationCalls.requesterUserId,
      stopped: workspaceStoppedOf(
        sql`${conversationCalls.workspaceId}`,
        sql`${conversationCalls.agentId}`,
      ),
    })
    .from(conversationCalls)
    .where(
      and(
        eq(
          conversationCalls.id,
          owner.conversationCallId as ConversationCallId,
        ),
        eq(conversationCalls.exchangeId, exchangeId),
      ),
    );
  return row ?? null;
}

/**
 * Records how a call ended, once: only a row that says nobody knew gives way
 * to a report that came late. Takes no lock but its own row's and touches no
 * money. `unknown_call`: the owner named holds no such call.
 */
export async function recordModelCall(
  db: Database,
  call: EndedModelCall,
): Promise<"recorded" | "unknown_call"> {
  const owned = await ownedCall(db, call);
  if (owned === null) return "unknown_call";
  const { stopped, ...of } = owned;
  const { exchangeId, owner: _, endedAgoMs, ...seen } = call;
  const row = {
    ...of,
    ...seen,
    endedAs: seen.endedAs === "cut" && stopped ? "stopped" : seen.endedAs,
    endedAt: fromDbNow(-endedAgoMs),
  } as const;
  await db
    .insert(modelCalls)
    .values({ exchangeId, ...row })
    .onConflictDoUpdate({
      target: modelCalls.exchangeId,
      set: { ...row, recordedAt: sql`clock_timestamp()` },
      setWhere: eq(modelCalls.endedAs, "unreported"),
    });
  return "recorded";
}

/**
 * Records as `unreported` the calls whose lease ran out with nothing said of
 * their end, at most `limit` of a kind. Run before what settles such calls
 * for the money, which takes their rows away. A conversation turn's call may
 * still be streaming then: its report replaces the row.
 */
export async function recordUnreportedModelCalls(
  db: Database,
  { limit, dryRun }: { limit: number; dryRun: boolean },
): Promise<{ unreported: number }> {
  const leaseAgo = fromDbNow(-PROVIDER_EXCHANGE_LEASE_MS);
  const unrecorded = (exchangeId: SQL) => sql`NOT EXISTS (
    SELECT 1 FROM ${modelCalls} WHERE ${modelCalls.exchangeId} = ${exchangeId})`;
  const conversationCall = sql`
    SELECT ${conversationCalls.exchangeId} AS exchange_id,
      ${conversationCallKind} AS kind,
      ${conversationCalls.workspaceId} AS workspace_id,
      ${conversationCalls.agentId} AS agent_id,
      ${conversationCalls.connectionId} AS connection_id,
      ${conversationCalls.checkedSessionId} AS session_id,
      ${conversationCalls.conversationId} AS conversation_id,
      ${conversationCalls.requesterUserId} AS requester_user_id,
      NULL::text AS attempt_id, ${conversationCalls.model} AS model,
      ${conversationCalls.startedAt} + ${PROVIDER_EXCHANGE_LEASE_MS}::integer
        * interval '1 millisecond' AS ended_at`;
  const conversationLapsed = sql`${conversationCalls.exchangeId} IS NOT NULL
    AND ${conversationCalls.startedAt} < ${leaseAgo}
    AND ${unrecorded(sql`${conversationCalls.exchangeId}`)}`;
  const sources = [
    sql`SELECT ${providerExchanges.exchangeId} AS exchange_id,
        'session' AS kind, ${sessions.workspaceId} AS workspace_id,
        ${sessionAgent} AS agent_id,
        ${sessionConnection} AS connection_id,
        ${sessions.id} AS session_id, NULL::uuid AS conversation_id,
        NULL::uuid AS requester_user_id, ${providerExchanges.attemptId} AS attempt_id,
        ${providerExchanges.reserve} ->> 'model' AS model,
        ${providerExchanges.leaseExpiresAt} AS ended_at
      FROM ${providerExchanges}
      JOIN ${sessions} ON ${sessions.id} = ${providerExchanges.sessionId}
      WHERE ${providerExchanges.leaseExpiresAt} < clock_timestamp()
        AND ${providerExchanges.releasedAt} IS NULL
        AND NOT EXISTS (SELECT 1 FROM ${providerUsage}
          WHERE ${providerUsage.exchangeId} = ${providerExchanges.exchangeId})
        AND ${unrecorded(sql`${providerExchanges.exchangeId}`)}`,
    sql`SELECT ${achievementJudgmentExchanges.exchangeId} AS exchange_id,
        'achievement_judgment' AS kind,
        ${achievementJudgments.workspaceId} AS workspace_id,
        ${sessionAgent} AS agent_id,
        ${achievementJudgmentExchanges.connectionId} AS connection_id,
        ${achievementJudgments.sessionId} AS session_id,
        NULL::uuid AS conversation_id, NULL::uuid AS requester_user_id,
        NULL::text AS attempt_id,
        ${achievementJudgmentExchanges.reserve} ->> 'model' AS model,
        ${achievementJudgmentExchanges.leaseExpiresAt} AS ended_at
      FROM ${achievementJudgmentExchanges}
      JOIN ${achievementJudgments}
        ON ${achievementJudgments.id} = ${achievementJudgmentExchanges.judgmentId}
      JOIN ${sessions} ON ${sessions.id} = ${achievementJudgments.sessionId}
      WHERE ${achievementJudgmentExchanges.leaseExpiresAt} < clock_timestamp()
        AND ${achievementJudgmentExchanges.releasedAt} IS NULL
        AND ${unrecorded(sql`${achievementJudgmentExchanges.exchangeId}`)}`,
    sql`${conversationCall} FROM ${conversationCalls}
      WHERE ${conversationCalls.state} = 'in_flight' AND ${conversationLapsed}`,
    // One its caller gave up on, which only its held reservation finds
    // without reading every call.
    sql`${conversationCall} FROM ${budgetReservations}
      JOIN ${conversationCalls} ON ${conversationCallOf}
      WHERE ${budgetReservations.state} = 'reserved'
        AND ${budgetReservations.unknownAt} IS NOT NULL
        AND ${conversationCalls.state} = 'timed_out' AND ${conversationLapsed}`,
  ];
  let unreported = 0;
  for (const source of sources) {
    const lapsed = sql`${source} ORDER BY ended_at LIMIT ${limit}`;
    const rows = rowsOf(
      await db.execute(
        dryRun
          ? lapsed
          : sql`INSERT INTO ${modelCalls}
              (exchange_id, kind, workspace_id, agent_id, connection_id,
               session_id, conversation_id, requester_user_id, attempt_id,
               model, ended_at, ended_as)
            SELECT lapsed.*, 'unreported' FROM (${lapsed}) lapsed
            ON CONFLICT (exchange_id) DO NOTHING
            RETURNING exchange_id`,
      ),
    );
    unreported += rows.length;
  }
  return { unreported };
}
