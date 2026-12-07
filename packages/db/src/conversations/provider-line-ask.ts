import type { ConversationTurnId } from "@werft-ai/contracts";
import { type ProviderLineAnswer, providerCallGrade } from "@werft-ai/platform";
import { and, eq } from "drizzle-orm";
import {
  askProviderLine,
  conversationCallTurn,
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
    // A turn's call the provider answered 429 leaves its try one that waited
    // on the provider; `askedAgain` when the proxy kept the answer from the
    // engine and asks the call again, which the turn's count then leaves out.
    recordThrottle: async (
      report: ProviderThrottleReport & { askedAgain?: boolean },
    ) => {
      const kept = await recordProviderThrottle(db, report);
      if ("conversationCallId" in report.call) {
        const turnId = await conversationCallTurn(db, {
          callId: report.call.conversationCallId,
          askedAgain: report.askedAgain === true,
        });
        if (turnId !== null) await turnWaitsOnProvider(db, turnId);
      }
      return kept;
    },
    askProviderLine: (
      asker: ProviderLineAsker,
      exchangeId: string,
      uncachedBytes?: number,
    ) => askProviderLineFor(db, asker, exchangeId, uncachedBytes),
    providerCallAnswered: (exchangeId: string) =>
      providerCallAnswered(db, exchangeId),
    /** The provider answered a turn's call that it was too large for it. */
    callTooLarge: async (conversationCallId: string) => {
      const turnId = await conversationCallTurn(db, {
        callId: conversationCallId,
        askedAgain: false,
      });
      if (turnId !== null) await turnCallTooLarge(db, turnId);
    },
  };
}

/**
 * The line's answer (askProviderLine) for a model call as its rows read now,
 * with the grade the call stands in when it may go. The row it stands in is
 * its turn's: a session call's by the turn its attempt runs, so the engine's
 * next send of the call finds it; a conversation turn's by its input, so the
 * input's next try does. A call whose connection or model cannot be told
 * goes, in no grade. It sits here, not in limits, since limits may not read
 * the conversation turn queue.
 */
export async function askProviderLineFor(
  db: Database,
  asker: ProviderLineAsker,
  exchangeId: string,
  uncachedBytes?: number,
): Promise<ProviderLineAnswer> {
  if ("sessionId" in asker) {
    const target = await sessionCallTargetOf(db, asker.sessionId);
    if (!target?.connectionId || !target.model) return { go: true };
    const turn = await runningTurnPersonFlags(db, asker);
    const grade = providerCallGrade({ call: "session", turn });
    const answer = await askProviderLine(db, {
      connectionId: target.connectionId,
      model: target.model,
      key: turn === null ? `attempt:${asker.attemptId}` : `turn:${turn.id}`,
      grade,
      exchangeId,
      uncachedBytes,
    });
    return answer.go ? { go: true, grade } : answer;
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
  const grade = providerCallGrade({
    call: "conversation",
    callClass: "m2",
    priorityClass: permit.priorityClass,
  });
  const answer = await askProviderLine(db, {
    connectionId: permit.connectionId,
    model: permit.model,
    key: `input:${permit.inputId ?? permit.turnId}`,
    grade,
    exchangeId,
    uncachedBytes,
  });
  if (answer.go) return { go: true, grade };
  if ("tooLarge" in answer) await turnCallTooLarge(db, permit.turnId);
  else await turnWaitsOnProvider(db, permit.turnId);
  return answer;
}

/**
 * Marks the turn's try as one waiting on its provider, until a call of it
 * goes (authorizeTurnCallAtomic): ended so, it was no try of its input
 * (countedTries).
 */
async function turnWaitsOnProvider(db: Database, turnId: ConversationTurnId) {
  const p = conversationTurnPermits;
  await db
    .update(p)
    .set({ waitedOnProvider: true })
    .where(and(eq(p.turnId, turnId), eq(p.waitedOnProvider, false)));
}

/**
 * Marks the turn's try as ended on a call no wait lets through: a try of
 * its input like any that failed, and its last.
 */
async function turnCallTooLarge(db: Database, turnId: ConversationTurnId) {
  const p = conversationTurnPermits;
  await db
    .update(p)
    .set({ callTooLarge: true, waitedOnProvider: false })
    .where(eq(p.turnId, turnId));
}
