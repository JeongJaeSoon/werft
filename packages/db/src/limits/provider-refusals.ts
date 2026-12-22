import type { ConversationCallId } from "@werft-ai/contracts";
import { and, eq, inArray, lt, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  achievementJudgmentExchanges,
  achievementJudgments,
  conversationCalls,
  providerExchanges,
  providerRefusals,
  sessions,
  workspaces,
} from "../schema.ts";
import { secretChangedAt } from "../secrets/index.ts";
import { sessionConnectionId } from "../sessions/index.ts";

/**
 * How long after a connection's key was replaced a refusal still says nothing
 * of the new one: another replica may send the old key until it has read the
 * settings again.
 */
export const PROVIDER_KEY_SETTLE_MS = 60_000;
/** How long a connection's provider is not asked of its key again. */
export const PROVIDER_KEY_ASK_INTERVAL_MS = 10 * 60_000;

/** The row that stands for every model of a connection. */
const WHOLE_CONNECTION = "";

/** A model call that ended, by what its report names it with. */
type EndedProviderCall =
  | { conversationCallId: string }
  | { exchangeId: string; sessionId: string }
  | { exchangeId: string; judgmentId: string };

/**
 * Where a call went and when it started, as its own rows say: never what a
 * report names. Null once those rows are gone.
 */
async function callSent(
  db: Database,
  call: EndedProviderCall,
): Promise<{ connectionId: string; model: string; startedAt: Date } | null> {
  if ("conversationCallId" in call) {
    const [row] = await db
      .select({
        connectionId: conversationCalls.connectionId,
        model: conversationCalls.model,
        startedAt: conversationCalls.startedAt,
      })
      .from(conversationCalls)
      .where(
        eq(conversationCalls.id, call.conversationCallId as ConversationCallId),
      );
    return row?.startedAt ? { ...row, startedAt: row.startedAt } : null;
  }
  if ("sessionId" in call) {
    const [row] = await db
      .select({
        connectionId: sql<
          string | null
        >`${sessions.runtimeSpec} -> 'connection' ->> 'id'`,
        model: sql<string>`${providerExchanges.reserve} ->> 'model'`,
        startedAt: providerExchanges.openedAt,
      })
      .from(providerExchanges)
      .innerJoin(sessions, eq(sessions.id, providerExchanges.sessionId))
      .where(
        and(
          eq(providerExchanges.exchangeId, call.exchangeId),
          eq(providerExchanges.sessionId, call.sessionId),
        ),
      );
    return row?.connectionId
      ? { ...row, connectionId: row.connectionId }
      : null;
  }
  const [row] = await db
    .select({
      connectionId: sql<
        string | null
      >`${workspaces.settings} -> 'achievement_judge' ->> 'connection_id'`,
      model: sql<string>`${achievementJudgmentExchanges.reserve} ->> 'model'`,
      startedAt: achievementJudgmentExchanges.openedAt,
    })
    .from(achievementJudgmentExchanges)
    .innerJoin(
      achievementJudgments,
      eq(achievementJudgments.id, achievementJudgmentExchanges.judgmentId),
    )
    .innerJoin(workspaces, eq(workspaces.id, achievementJudgments.workspaceId))
    .where(
      and(
        eq(achievementJudgmentExchanges.exchangeId, call.exchangeId),
        eq(achievementJudgmentExchanges.judgmentId, call.judgmentId),
      ),
    );
  return row?.connectionId ? { ...row, connectionId: row.connectionId } : null;
}

/**
 * What the egress authorizer hands a provider's refusals to. A 401 stands for
 * the whole connection, a 403 for the call's model alone, when the platform
 * itself wrote the request: a conversation's, a judgment's. What runs in a
 * session writes its own, and could have its provider refuse one at will, so
 * its 403 says nothing and its 401 only has `keyRefused` ask the provider
 * with the connection's key, once in PROVIDER_KEY_ASK_INTERVAL_MS a
 * connection however often a session is refused.
 */
export function createProviderRefusals(
  db: Database,
  keyRefused: (connectionId: string) => Promise<boolean>,
) {
  const askedAt = new Map<string, number>();
  return {
    async recordRefusal(refusal: {
      call: EndedProviderCall;
      status: 401 | 403;
    }): Promise<void> {
      const { call, status } = refusal;
      if (!("sessionId" in call)) {
        const sent = await callSent(db, call);
        if (sent !== null) await keepProviderRefusal(db, { ...sent, status });
        return;
      }
      if (status !== 401) return;
      const connectionId = await sessionConnectionId(db, call.sessionId);
      if (connectionId === null) return;
      const startedAt = new Date();
      const last = askedAt.get(connectionId);
      if (
        (last !== undefined &&
          startedAt.getTime() - last < PROVIDER_KEY_ASK_INTERVAL_MS) ||
        (await providerRefused(db, { connectionId, model: WHOLE_CONNECTION }))
      ) {
        return;
      }
      askedAt.set(connectionId, startedAt.getTime());
      if (await keyRefused(connectionId)) {
        await keepProviderRefusal(db, {
          connectionId,
          model: WHOLE_CONNECTION,
          status,
          startedAt,
        });
      }
    },
    providerCallWorked: (call: EndedProviderCall) =>
      providerCallWorked(db, call),
  };
}

async function keepProviderRefusal(
  db: Database,
  refusal: {
    connectionId: string;
    model: string;
    status: 401 | 403;
    startedAt: Date;
  },
): Promise<void> {
  const { connectionId, status } = refusal;
  await db.transaction(async (tx) => {
    // Held to the end, so a key being replaced either is read here or finds
    // the row to delete.
    const changedAt = await secretChangedAt(tx, {
      kind: "connection",
      id: connectionId,
    });
    if (
      changedAt !== null &&
      refusal.startedAt.getTime() < changedAt.getTime() + PROVIDER_KEY_SETTLE_MS
    ) {
      return;
    }
    const now = sql`clock_timestamp()`;
    await tx
      .insert(providerRefusals)
      .values({
        connectionId,
        model: status === 401 ? WHOLE_CONNECTION : refusal.model,
        status,
        firstRefusedAt: now,
        lastRefusedAt: now,
      })
      .onConflictDoUpdate({
        target: [providerRefusals.connectionId, providerRefusals.model],
        set: { lastRefusedAt: now },
      });
  });
}

/**
 * Ends what a call the provider answered disproves: its key works, and may
 * use its model. Only a refusal from before the call started; one that came
 * while it ran is the newer word. Asked before the report settles the call,
 * which deletes the row that says when it started.
 */
async function providerCallWorked(
  db: Database,
  call: EndedProviderCall,
): Promise<void> {
  // Nearly always: no refusal stands, and the call need not be looked up.
  const standing = await db
    .select({ connectionId: providerRefusals.connectionId })
    .from(providerRefusals)
    .limit(1);
  if (standing.length === 0) return;
  const sent = await callSent(db, call);
  if (sent === null) return;
  await db
    .delete(providerRefusals)
    .where(
      and(
        eq(providerRefusals.connectionId, sent.connectionId),
        inArray(providerRefusals.model, [WHOLE_CONNECTION, sent.model]),
        lt(providerRefusals.lastRefusedAt, sent.startedAt),
      ),
    );
}

/** Ends every refusal of the connection: a new key, or an admin's word. */
export async function clearProviderRefusals(
  tx: Database,
  connectionId: string,
): Promise<void> {
  await tx
    .delete(providerRefusals)
    .where(eq(providerRefusals.connectionId, connectionId));
}

/** The refusals (alias `pr`) that stand for a call on `connection` and `model`. */
export const providerRefusalsOf = (connection: SQL, model: SQL): SQL =>
  sql`SELECT 1 FROM provider_refusals pr
    WHERE pr.connection_id = ${connection}
      AND pr.model IN (${WHOLE_CONNECTION}, ${model})`;

/** Whether a call nobody asked for may not go out on the connection and model. */
export async function providerRefused(
  db: Database,
  { connectionId, model }: { connectionId: string; model: string },
): Promise<boolean> {
  const [row] = await db
    .select({ connectionId: providerRefusals.connectionId })
    .from(providerRefusals)
    .where(
      and(
        eq(providerRefusals.connectionId, connectionId),
        inArray(providerRefusals.model, [WHOLE_CONNECTION, model]),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** Every standing refusal; `model` null for the connection's key itself. */
export async function readProviderRefusals(
  db: Database,
): Promise<{ connectionId: string; model: string | null; since: Date }[]> {
  const rows = await db
    .select({
      connectionId: providerRefusals.connectionId,
      model: providerRefusals.model,
      since: providerRefusals.firstRefusedAt,
    })
    .from(providerRefusals)
    .orderBy(providerRefusals.connectionId, providerRefusals.model);
  return rows.map((row) => ({
    ...row,
    model: row.model === WHOLE_CONNECTION ? null : row.model,
  }));
}
