import type { ConversationCallId } from "@werft-ai/contracts";
import { eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { conversationCalls, providerThrottles } from "../schema.ts";
import { sessionConnectionId } from "../sessions/index.ts";

export type ProviderThrottleReport = {
  /** Whose call the provider answered: a session's or a conversation call's. */
  call: { sessionId: string } | { conversationCallId: string };
  /** The model the call named. */
  model: string;
  retryAfterSeconds: number;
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
  const now = sql`clock_timestamp()`;
  await db
    .insert(providerThrottles)
    .values({
      connectionId,
      model: report.model,
      throttledUntil: sql`clock_timestamp() + make_interval(secs => ${report.retryAfterSeconds}::int)`,
      lastThrottledAt: now,
      throttledCount: 1,
      firstThrottledAt: now,
    })
    .onConflictDoUpdate({
      target: [providerThrottles.connectionId, providerThrottles.model],
      set: {
        throttledUntil: sql`GREATEST(${providerThrottles.throttledUntil}, excluded.throttled_until)`,
        lastThrottledAt: sql`excluded.last_throttled_at`,
        throttledCount: sql`${providerThrottles.throttledCount} + 1`,
      },
    });
  return "recorded";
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
