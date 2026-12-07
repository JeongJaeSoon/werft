import { type ProviderLineAnswer, providerCallGrade } from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import {
  askProviderLine,
  type ProviderThrottleReport,
  providerCallAnswered,
  recordProviderThrottle,
} from "../limits/index.ts";
import type { Database } from "../queries.ts";
import { conversationTurnPermits, conversationTurnQueue } from "../schema.ts";
import {
  runningTurnPersonFlags,
  sessionCallTargetOf,
} from "../sessions/index.ts";

/** Whose model call asks the line: a session's attempt, or a turn's permit. */
export type ProviderLineAsker =
  | { sessionId: string; attemptId: string }
  | { turnPermitTokenHash: Uint8Array };

/** What the egress authorizer is handed of the provider's line. */
export function createProviderLine(db: Database) {
  return {
    recordThrottle: (report: ProviderThrottleReport) =>
      recordProviderThrottle(db, report),
    askProviderLine: (asker: ProviderLineAsker, exchangeId: string) =>
      askProviderLineFor(db, asker, exchangeId),
    providerCallAnswered: (exchangeId: string) =>
      providerCallAnswered(db, exchangeId),
  };
}

/**
 * The line's answer (askProviderLine) for a model call as its rows read now.
 * The row it stands in is its turn's: a session call's by the turn its
 * attempt runs, so the engine's next send of the call finds it; a
 * conversation turn's by its input, so the input's next try does. A call
 * whose connection or model cannot be told goes. It sits here, not in
 * limits, since limits may not read the conversation turn queue.
 */
export async function askProviderLineFor(
  db: Database,
  asker: ProviderLineAsker,
  exchangeId: string,
): Promise<ProviderLineAnswer> {
  if ("sessionId" in asker) {
    const target = await sessionCallTargetOf(db, asker.sessionId);
    if (!target?.connectionId || !target.model) return { go: true };
    const turn = await runningTurnPersonFlags(db, asker);
    return await askProviderLine(db, {
      connectionId: target.connectionId,
      model: target.model,
      key: turn === null ? `attempt:${asker.attemptId}` : `turn:${turn.id}`,
      grade: providerCallGrade({ call: "session", turn }),
      exchangeId,
    });
  }
  const [permit] = await db
    .select({
      turnId: conversationTurnPermits.turnId,
      connectionId: conversationTurnPermits.connectionId,
      model: conversationTurnPermits.model,
      inputId: conversationTurnQueue.inputId,
      priorityClass: conversationTurnQueue.priorityClass,
    })
    .from(conversationTurnPermits)
    .leftJoin(
      conversationTurnQueue,
      eq(conversationTurnQueue.turnId, conversationTurnPermits.turnId),
    )
    .where(eq(conversationTurnPermits.tokenHash, asker.turnPermitTokenHash))
    .limit(1);
  // No permit's token: the grant's own check refuses it.
  if (!permit) return { go: true };
  return await askProviderLine(db, {
    connectionId: permit.connectionId,
    model: permit.model,
    key: `input:${permit.inputId ?? permit.turnId}`,
    grade: providerCallGrade({
      call: "conversation",
      callClass: "m2",
      priorityClass: permit.priorityClass,
    }),
    exchangeId,
  });
}
