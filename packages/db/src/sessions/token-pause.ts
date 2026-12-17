import { randomUUID } from "node:crypto";
import {
  parseSessionId,
  type ReceiptActor,
  type SessionId,
} from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  budgetExceeded,
  type InputLimitsSource,
  inputLimitsOf,
  publicStatus,
  type SessionBudget,
  UNMETERED_PAUSE_EVERY_TOKENS,
} from "@werft-ai/platform";
import { and, eq, type SQL, sql } from "drizzle-orm";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { sessions, turns } from "../schema.ts";
import { PAUSE } from "./drain.ts";
import { type ContinuationSources, wakeLapsedPark } from "./parked-group.ts";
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

/** A session's tokens so far, and where its last heavy token use pause counted from. */
export type SessionTokenSpend = Pick<
  SessionRow,
  "providerTokens" | "tokenPauseBase"
>;

/**
 * The routines domain's part in the heavy token use pause: read once per
 * pause check, whether a routine run open in the session has used the tokens
 * its routine allows one run, at a given spend. A session with no such run,
 * or whose routine sets no maximum, is never due.
 */
export type RoutineRunTokensParticipation = {
  routineRunTokensDue(
    tx: Database,
    sessionId: string,
  ): Promise<(spend: SessionTokenSpend) => boolean>;
};

/** A session's provider tokens as a value in another table's SQL; null for none. */
export function sessionProviderTokens(sessionId: SQL): SQL {
  return sql`(SELECT "provider_tokens" FROM "sessions" WHERE "id" = ${sessionId})`;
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
 * due a heavy token use pause, or holding a routine run past its routine's
 * tokens for one run, goes `pausing` as the platform's pause, with the
 * tokens it paused at as the base the next one counts from, so lifting it
 * never pauses it again at once and gives the run another allowance. Its
 * worker is handed `pause` by pendingControl and the release settles it
 * `paused`; nothing it ran fails.
 * A session whose checkpoint does not cover its last turn is left to the
 * next turn's end, said in `logger`, which a poll leaves out so that an idle
 * worker's every poll does not say it again. True when it opened the pause.
 */
async function pauseForTokensIfDue(
  tx: Database,
  routines: RoutineRunTokensParticipation,
  { session }: { session: SessionRow },
  { budget }: { budget: SessionBudget },
  now: Date,
  logger?: StructuredLogger,
): Promise<boolean> {
  // A session at its limits is not paused: the limit already stops it.
  const pausable = (read: Spending) =>
    read.admissionState === "active" && !budgetExceeded(read, budget);
  const runSpent = pausable(session)
    ? await routines.routineRunTokensDue(tx, session.id)
    : () => false;
  const due = (read: SessionRow) =>
    tokenPauseDue(read, budget) || (pausable(read) && runSpent(read));
  if (!due(session)) return false;
  // What the caller read may predate its own checkpoint write.
  const [fresh] = await tx
    .select()
    .from(sessions)
    .where(eq(sessions.id, session.id))
    .limit(1);
  if (!fresh || !due(fresh)) return false;
  const blocked = await pauseBlocker(tx, fresh);
  if (blocked !== null) {
    logger?.info("Heavy token use pause left to a later turn end", {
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
      updatedAt: now,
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
    now,
  });
  return true;
}

/** pauseForTokensIfDue with the routines' part bound, as a worker's side calls it. */
export function pauseForTokensWith(routines: RoutineRunTokensParticipation) {
  return (
    tx: Database,
    fenced: { session: SessionRow },
    input: { budget: SessionBudget },
    now: Date,
    logger?: StructuredLogger,
  ) => pauseForTokensIfDue(tx, routines, fenced, input, now, logger);
}

/**
 * What a stored input did to its session, as its response says it:
 * `resumed`, it woke the session; `held_by`, a person's input to a session
 * paused for heavy token use stays queued because the session's spend is
 * past its cost or token limit. Neither: it only waits.
 */
export type InputWake = { resumed?: true; held_by?: "session_limit" };

/**
 * The input turn just stored (`sequence`), when a person sent it, to a
 * session paused for heavy token use and within its limits: the session
 * goes `resuming`, as their resume would take it, and the input runs once
 * it is active. Past its limits it stays paused, and says so (`held_by`).
 * A bot's, a key's or the platform's input only waits queued, as does any
 * input while the pause still drains or the workspace is reclaimed. The
 * caller holds the session row lock.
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
): Promise<InputWake> {
  const [session] = await tx
    .select()
    .from(sessions)
    .where(eq(sessions.id, input.sessionId))
    .limit(1);
  if (
    session?.admissionState !== "paused" ||
    session.pauseReason !== HEAVY_TOKEN_USE ||
    session.workspaceReclaimId !== null
  ) {
    return {};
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
  if (turn?.byPerson !== true) return {};
  if (tokenPauseHeld(session, input.budget)) {
    // Limits that cannot be read say nothing of the spend: it only waits.
    return input.budget === undefined ? {} : { held_by: "session_limit" };
  }
  await moveToResuming(tx, session, {
    now: await dbNow(tx),
    answeredBy: input.actor,
    requestId: input.requestId,
  });
  return { resumed: true };
}

/**
 * What a person's input wakes: a park whose requests all lapsed unanswered
 * (wakeLapsedPark), or a heavy token use pause (wakeTokenPause). A bot's, an
 * agent key's or the platform's input waits with either.
 */
export async function wakeForInput(
  tx: Database,
  woke: {
    sessionId: string;
    sequence: number;
    actor: ReceiptActor | null;
    requestId: string | null;
  },
  sources: ContinuationSources,
  limits: InputLimitsSource,
): Promise<InputWake> {
  if (await wakeLapsedPark(tx, woke, sources)) return { resumed: true };
  return wakeTokenPause(tx, {
    ...woke,
    sessionId: parseSessionId(woke.sessionId),
    budget: inputLimitsOf(limits).budget,
  });
}
