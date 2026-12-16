import type { ConversationTurnId } from "@werft-ai/contracts";
import {
  leaseRequester,
  type ProviderLineAnswer,
  providerCallGrade,
} from "@werft-ai/platform";
import { and, eq } from "drizzle-orm";
import {
  askProviderLine,
  conversationCallLineFacts,
  conversationCallTurn,
  type ProviderThrottleReport,
  providerCallAnswered,
  recordProviderThrottle,
} from "../limits/index.ts";
import type { Database } from "../queries.ts";
import { conversationTurnPermits, conversationTurnQueue } from "../schema.ts";
import {
  createJudgmentExchangeLedger,
  runningTurnPersonFlags,
  sessionCallTargetOf,
} from "../sessions/index.ts";
import { providerCallGradeOf } from "./provider-call-grade.ts";

/**
 * Whose model call asks the line: a session's attempt, a turn's permit, or
 * a one-call conversation call (a judgment's or a summary's).
 */
export type ProviderLineAsker =
  | { sessionId: string; attemptId: string }
  | { turnPermitTokenHash: Uint8Array }
  | { conversationCallTokenHash: Uint8Array };

/**
 * What the egress authorizer is handed of the provider's line, and the ledger
 * of a judgment's calls.
 */
export function createProviderLine(db: Database) {
  return {
    judgmentExchanges: createJudgmentExchangeLedger(db),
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
      ownerKey: turn?.queueOwner ?? null,
      exchangeId,
      uncachedBytes,
    });
    return answer.go ? { go: true, grade } : answer;
  }
  if ("conversationCallTokenHash" in asker) {
    return await conversationCallAsks(db, asker, exchangeId, uncachedBytes);
  }
  const [permit] = await db
    .select({
      turnId: conversationTurnPermits.turnId,
      connectionId: conversationTurnPermits.connectionId,
      model: conversationTurnPermits.model,
      inputId: conversationTurnQueue.inputId,
      priorityClass: conversationTurnQueue.priorityClass,
      requesterKind: conversationTurnQueue.requesterKind,
      requesterId: conversationTurnQueue.requesterId,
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
    // The requester the conversation turn queue orders by.
    ownerKey:
      permit.requesterKind == null || permit.requesterId == null
        ? null
        : leaseRequester(permit.requesterKind, permit.requesterId),
    exchangeId,
    uncachedBytes,
  });
  if (answer.go) return { go: true, grade };
  if ("tooLarge" in answer) await turnCallTooLarge(db, permit.turnId);
  else await turnWaitsOnProvider(db, permit.turnId);
  return answer;
}

/**
 * A one-call conversation call in the line, in its grade
 * (providerCallGradeOf), as one row of its key, so its caller's next
 * attempt finds the place the first stood in. A call of no class, as an
 * image from before the class was kept issues, stands in no line. One no
 * wait lets through goes as it always went: its caller waits out the
 * provider's 429s and drops no judgment for it.
 */
async function conversationCallAsks(
  db: Database,
  asker: { conversationCallTokenHash: Uint8Array },
  exchangeId: string,
  uncachedBytes: number | undefined,
): Promise<ProviderLineAnswer> {
  const call = await conversationCallLineFacts(
    db,
    asker.conversationCallTokenHash,
  );
  // No such call: the grant's own check refuses it.
  if (!call || call.callClass === null) return { go: true };
  const grade = await providerCallGradeOf(db, { conversationCallId: call.id });
  const answer = await askProviderLine(db, {
    connectionId: call.connectionId,
    model: call.model,
    key: `call:${call.callKey ?? call.id}`,
    grade,
    // No one asked for it: the agent's, as the slots key an agent's own work.
    ownerKey: `agent:${call.agentId}`,
    exchangeId,
    uncachedBytes,
  });
  if (answer.go) return { go: true, grade };
  return "tooLarge" in answer ? { go: true } : answer;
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
