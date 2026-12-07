import type { ConversationCallId } from "@werft-ai/contracts";
import { eq, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { conversationCalls, providerThrottles } from "../schema.ts";
import { sessionConnectionId } from "../sessions/index.ts";
import { lockProviderLine, providerCallHeldBack } from "./provider-line.ts";

export type ProviderThrottleReport = {
  /** Whose call the provider answered: a session's or a conversation call's. */
  call: { sessionId: string } | { conversationCallId: string };
  /** The model the call named. */
  model: string;
  retryAfterSeconds: number;
  /** The proxy's exchange the call was; its row in the line waits again. */
  exchangeId?: string | undefined;
  /** All the input tokens a minute the 429 said the provider gives, if it did. */
  minuteInputTokens?: number | undefined;
};

/**
 * Keeps a provider's 429 on its connection and model: until when it said to
 * wait, measured on the database's clock, never brought earlier by a shorter
 * one that follows. A call whose connection cannot be told keeps nothing.
 */
export async function recordProviderThrottle(
  db: Database,
  report: ProviderThrottleReport,
): Promise<"recorded" | "unknown_call"> {
  const connectionId =
    "sessionId" in report.call
      ? await sessionConnectionId(db, report.call.sessionId)
      : await callConnectionId(db, report.call.conversationCallId);
  if (connectionId === null) return "unknown_call";
  await keepProviderThrottle(db, { ...report, connectionId });
  return "recorded";
}

/** recordProviderThrottle once the call's connection is told. */
export async function keepProviderThrottle(
  db: Database,
  report: Omit<ProviderThrottleReport, "call"> & { connectionId: string },
): Promise<void> {
  const now = sql`clock_timestamp()`;
  const { connectionId, exchangeId } = report;
  await db.transaction(async (tx) => {
    await lockProviderLine(tx, { connectionId, model: report.model });
    const [kept] = await tx
      .insert(providerThrottles)
      .values({
        connectionId,
        model: report.model,
        throttledUntil: sql`clock_timestamp() + make_interval(secs => ${report.retryAfterSeconds}::int)`,
        lastThrottledAt: now,
        throttledCount: 1,
        firstThrottledAt: now,
        minuteInputTokens: report.minuteInputTokens ?? null,
      })
      .onConflictDoUpdate({
        target: [providerThrottles.connectionId, providerThrottles.model],
        set: {
          throttledUntil: sql`GREATEST(${providerThrottles.throttledUntil}, excluded.throttled_until)`,
          lastThrottledAt: sql`excluded.last_throttled_at`,
          throttledCount: sql`${providerThrottles.throttledCount} + 1`,
          // The line goes again from its head once this wait is over.
          probeOutAt: null,
          minuteInputTokens: sql`COALESCE(excluded.minute_input_tokens, ${providerThrottles.minuteInputTokens})`,
        },
      })
      .returning({ until: providerThrottles.throttledUntil });
    if (exchangeId !== undefined && kept !== undefined) {
      await providerCallHeldBack(
        tx,
        exchangeId,
        sql`${kept.until.toISOString()}::timestamptz`,
      );
    }
  });
}

async function callConnectionId(
  db: Database,
  callId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ connectionId: conversationCalls.connectionId })
    .from(conversationCalls)
    .where(eq(conversationCalls.id, callId as ConversationCallId));
  return row?.connectionId ?? null;
}

/**
 * Whether the provider's last 429 on `connection` and `model` still says to
 * wait, on the database's clock.
 */
export function providerThrottledNow({
  connection,
  model,
}: {
  connection: SQL;
  model: SQL;
}): SQL {
  return sql`EXISTS (SELECT 1 FROM ${providerThrottles} pt
    WHERE pt.connection_id = ${connection} AND pt.model = ${model}
      AND pt.throttled_until > clock_timestamp())`;
}

export type ProviderThrottleRow = {
  connectionId: string;
  model: string;
  /** Whether the database's clock is still before `throttled_until`. */
  throttled: boolean;
  count: number;
  firstAt: Date;
};

/** Every connection and model a provider ever answered 429, for the metrics. */
export async function readProviderThrottles(
  db: Database,
): Promise<ProviderThrottleRow[]> {
  return await db
    .select({
      connectionId: providerThrottles.connectionId,
      model: providerThrottles.model,
      throttled: sql<boolean>`${providerThrottles.throttledUntil} > clock_timestamp()`,
      count: providerThrottles.throttledCount,
      firstAt: providerThrottles.firstThrottledAt,
    })
    .from(providerThrottles);
}
