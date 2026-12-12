import { randomUUID } from "node:crypto";
import type { ReceiptActor, SessionId } from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  budgetExceeded,
  publicStatus,
  type SessionBudget,
  UNMETERED_PAUSE_EVERY_TOKENS,
} from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { sessions, turns } from "../schema.ts";
import { PAUSE } from "./drain.ts";
import { pauseBlocker } from "./pause-control.ts";
import { awaitingInputAt } from "./pending-status.ts";
import { insertReceipt, systemReceipt } from "./receipt-writes.ts";
import { moveToResuming } from "./resume-control.ts";
import { recordStatus } from "./session-events.ts";

export const HEAVY_TOKEN_USE = "heavy_token_use";

type SessionRow = typeof sessions.$inferSelect;

type Spending = Pick<
  SessionRow,
  | "admissionState"
  | "unmetered"
  | "costUsd"
  | "providerTokens"
  | "tokenPauseBase"
>;

/**
 * Whether an active session that counts no cost has used another
 * UNMETERED_PAUSE_EVERY_TOKENS since it last paused for them. A session at
 * its limits is not paused: the limit already stops it, as a failure.
 */
export function tokenPauseDue(session: Spending, budget: SessionBudget) {
  return (
    session.admissionState === "active" &&
    session.unmetered &&
    !budgetExceeded(session, budget) &&
    session.providerTokens - session.tokenPauseBase >=
      UNMETERED_PAUSE_EVERY_TOKENS
  );
}

/**
 * Whether a session paused for heavy token use stays paused whoever asks it
 * to go on: its spend is past the session's limits, or they cannot be read.
 * A person's message and a resume both ask this.
 */
export function tokenPauseHeld(
  session: Pick<SessionRow, "costUsd" | "providerTokens">,
  budget: SessionBudget | undefined,
): boolean {
  return budget === undefined || budgetExceeded(session, budget);
}

/**
 * Between turns, under the session lock the caller's fence holds: a session
 * due a heavy token use pause goes `pausing` as the platform's pause, with
 * the tokens it paused at as the base the next one counts from, so lifting
 * it never pauses it again at once. Its worker is handed `pause` by
 * pendingControl and the release settles it `paused`; nothing it ran fails.
 * A session whose checkpoint does not cover its last turn is left to the
 * next turn's end. True when it opened the pause.
 */
export async function pauseForTokensIfDue(
  tx: Database,
  session: SessionRow,
  input: {
    budget: SessionBudget;
    now: Date;
    logger: StructuredLogger | undefined;
  },
): Promise<boolean> {
  if (!tokenPauseDue(session, input.budget)) return false;
  // What the caller read may predate its own checkpoint write.
  const [fresh] = await tx
    .select()
    .from(sessions)
    .where(eq(sessions.id, session.id))
    .limit(1);
  if (!fresh || !tokenPauseDue(fresh, input.budget)) return false;
  const blocked = await pauseBlocker(tx, fresh);
  if (blocked !== null) {
    input.logger?.info("Heavy token use pause left to a later turn end", {
      event: "session.token_pause_deferred",
      session_id: fresh.id,
      reason_code: blocked,
    });
    return false;
  }
  await tx
    .update(sessions)
    .set({
      revision: sql`${sessions.revision} + 1`,
      admissionState: "pausing",
      pauseReason: HEAVY_TOKEN_USE,
      tokenPauseBase: fresh.providerTokens,
      updatedAt: input.now,
    })
    .where(eq(sessions.id, fresh.id));
  await insertReceipt(
    tx,
    systemReceipt({
      id: randomUUID(),
      ownerId: fresh.ownerId,
      actor: null,
      requestId: null,
      operation: PAUSE,
      targetRef: { session_id: fresh.id, turn_id: null, request_id: null },
      status: "accepted",
      result: null,
      createdAt: sql`clock_timestamp()`,
      updatedAt: sql`clock_timestamp()`,
    }),
  );
  await recordStatus(tx, {
    sessionId: fresh.id,
    phase: publicStatus(
      fresh.status,
      await awaitingInputAt(tx, fresh.id, await dbNow(tx)),
    ),
    extra: { admission_state: "pausing", pause_reason: HEAVY_TOKEN_USE },
    turnRowId: null,
    now: input.now,
  });
  return true;
}

/**
 * The input turn just stored (`sequence`), when a person sent it, to a
 * session paused for heavy token use and within its limits: the session
 * goes `resuming`, as their resume would take it, and the input runs once
 * it is active. False for a bot's, a key's or the platform's input, which
 * only waits queued. The caller holds the session row lock.
 */
export async function wakeTokenPause(
  tx: Database,
  input: {
    sessionId: SessionId;
    sequence: number;
    actor: ReceiptActor | null;
    requestId: string | null;
    budget: SessionBudget | undefined;
  },
): Promise<boolean> {
  const [session] = await tx
    .select()
    .from(sessions)
    .where(eq(sessions.id, input.sessionId))
    .limit(1);
  if (
    session?.admissionState !== "paused" ||
    session.pauseReason !== HEAVY_TOKEN_USE ||
    session.workspaceReclaimId !== null ||
    tokenPauseHeld(session, input.budget)
  ) {
    return false;
  }
  const [turn] = await tx
    .select({ byPerson: turns.sentByPerson })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, input.sessionId),
        eq(turns.sequence, input.sequence),
      ),
    )
    .limit(1);
  if (turn?.byPerson !== true) return false;
  await moveToResuming(tx, session, {
    now: await dbNow(tx),
    answeredBy: input.actor,
    requestId: input.requestId,
  });
  return true;
}
