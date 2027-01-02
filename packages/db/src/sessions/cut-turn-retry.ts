import { randomUUID } from "node:crypto";
import {
  type PostSessionMessageResponse,
  requesterAuthSchema,
} from "@werft-ai/contracts";
import { launchRetryDelayMs, payloadHash } from "@werft-ai/platform";
import { and, arrayContains, eq, gt, max, ne, sql } from "drizzle-orm";
import {
  guestTurnClosed,
  submittedSessionsInShare,
  turnSubmitter,
} from "../access-control/index.ts";
import { findIdempotent, type IdempotencyScope } from "../control-shared.ts";
import { fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { agentReleases, agents, sessions, turns } from "../schema.ts";
import { usageOf } from "../usage/index.ts";
import { turnAnsweredUnsaved } from "./answered-cut-turn.ts";
import {
  routineTurnClosed,
  turnRequesterKindOf,
} from "./attempt-requesters.ts";
import {
  type CutTurnTrace,
  cutRequestAfterRetrySince,
  cutRequestTokenHeld,
  cutRequestTrace,
} from "./cut-turn-trace.ts";
import { enqueueWithin } from "./enqueue.ts";
import type { SessionRow } from "./fence.ts";
import { textAuthorsAgain } from "./post-authors-since.ts";
import { APPEND_MESSAGE } from "./postgres-unit-of-work.ts";
import { carriedTurnQueue } from "./queue-keys.ts";
import { insertAcceptance, systemReceipt } from "./receipt-writes.ts";
import { standingRequesterOf } from "./request-places.ts";
import { turnStoppedBy } from "./session-rest.ts";
import type { RoutineRunTokensParticipation } from "./token-pause.ts";

type TurnRow = typeof turns.$inferSelect;

/**
 * How many times one request runs when each run is cut off with no trace of
 * having reached outside: the first and two more, as a mention turn and a
 * failing startup are tried. It ends the platform's own runs and refuses
 * nothing: a person's [Continue] and new input are taken whatever the count.
 */
export const CUT_TURN_RUNS = 3;

/**
 * What became of a cut-off turn's input: run again by itself, or not, after
 * the turn that was itself such a run (`gave_up`), or as that turn had given
 * its last answer already (`answered`).
 */
export type CutTurnRetry = "again" | "gave_up" | "answered";

/** Why a cut-off turn's input was not run again: the first check it failed. */
export type CutTurnPassedOver =
  | "request_denied"
  | "stop_asked"
  | "answered"
  | "runs_used"
  | "not_active"
  | "turn_behind"
  | "continued"
  | "before_since"
  | "token_not_held"
  | CutTurnTrace
  | "requester_gone";

/**
 * The routines domain's part in judging a cut-off turn's requester: whether
 * the routine a turn names still runs, for that agent in that workspace.
 * Read, not locked, as the rest of requesterStands.
 */
export type CutTurnRequesterParticipation = {
  routineOn(
    tx: Database,
    routine: { id: string; workspaceId: string; agentId: string },
  ): Promise<boolean>;
};

/** The routines domain's parts a worker's side of a session reads through. */
export type RoutinesParticipation = CutTurnRequesterParticipation &
  RoutineRunTokensParticipation;

export type CutTurnSession = Pick<
  SessionRow,
  | "id"
  | "ownerId"
  | "workspaceId"
  | "agentReleaseId"
  | "admissionState"
  | "executionRevokedAt"
>;

/**
 * Runs a cut-off turn's input again by itself when nothing says a run of that
 * request reached outside (cutRequestTrace: no mark of a call let out on the
 * turn or its attempt, no accepted call_mcp receipt) and the input has run fewer than CUT_TURN_RUNS times.
 * Not when a person denied a call of it or a stop of it was asked for, which
 * stopped it however its worker went; not when it had given its last answer,
 * and only its save was lost (answered-cut-turn.ts); not when a turn already waits behind it, which goes on from it
 * (cut-off-input.ts); not under an admission other than active; not for a
 * requester, agent or routine that could not ask for it now; not for a turn
 * or attempt that began before every control-host marked what a turn let
 * out (cutRequestAfterRetrySince); not for an attempt whose calls may have
 * gone out without its token (cutRequestTokenHeld). A turn passed
 * over is left to a person's [Continue], as every cut-off turn was before.
 * Who started the session is not read: only the turn row and what it names.
 *
 * The new turn copies the cut-off one, and is
 * the one continuation a person's [Continue] of that turn would queue: it
 * takes that continuation's key, so a press answers with it. Its launch
 * waits out the startup backoff, on the column the launch gate reads; the
 * failure count stays as it is, so no startup failure is reported.
 */
export async function retryCutTurn(
  tx: Database,
  input: {
    session: CutTurnSession;
    turnRowId: number;
    requesters: CutTurnRequesterParticipation;
  },
): Promise<{
  retry: CutTurnRetry | null;
  passedOver: CutTurnPassedOver | null;
}> {
  const { session } = input;
  const [cut] = await tx
    .select()
    .from(turns)
    .where(eq(turns.id, input.turnRowId))
    .limit(1);
  if (cut === undefined) return { retry: null, passedOver: null };
  const runs = await cutTurnRuns(tx, cut);
  const continuation: IdempotencyScope = {
    principal: session.ownerId,
    actor: null,
    requestId: null,
    operation: APPEND_MESSAGE,
    resource: `${session.id}:continue`,
    key: String(cut.sequence),
  };
  const passedOver = await passOver(tx, {
    session,
    cut,
    runs,
    continuation,
    requesters: input.requesters,
  });
  if (passedOver === "answered") return { retry: "answered", passedOver };
  if (passedOver !== null) {
    const stopped =
      passedOver === "request_denied" || passedOver === "stop_asked";
    return { retry: runs > 1 && !stopped ? "gave_up" : null, passedOver };
  }
  const [last] = await tx
    .select({ sequence: max(turns.sequence) })
    .from(turns)
    .where(eq(turns.sessionId, session.id));
  const sequence = (last?.sequence ?? cut.sequence) + 1;
  const [turn] = await tx
    .insert(turns)
    .values({
      sessionId: session.id,
      sequence,
      message: cut.message,
      ownMessageLength: cut.ownMessageLength,
      status: "queued",
      createdAt: sql`clock_timestamp()`,
      actorId: cut.actorId,
      channel: cut.channel,
      // The Slack message stays the cut-off turn's: the new one is no reply to it.
      slackMessage: null,
      traceContext: cut.traceContext,
      timeZone: cut.timeZone,
      usageBasis: cut.usageBasis,
      usageTeamId: cut.usageTeamId,
      requesterKind: cut.requesterKind,
      requesterId: cut.requesterId,
      requesterAuth: cut.requesterAuth,
      callerChannel: cut.callerChannel ?? cut.slackMessage?.channel_id ?? null,
      callerLimitDigest: cut.callerLimitDigest,
      sources: cut.sources,
      textAuthors: textAuthorsAgain(cut),
      prependedTurn: cut.sequence,
      prependSkipReason: "retry",
      askedSequence: cut.askedSequence ?? cut.sequence,
      sentByPerson: cut.sentByPerson,
      fromPersonMessage: cut.fromPersonMessage,
      ...(await carriedTurnQueue(tx, session.id, cut)),
    })
    .returning({ id: turns.id });
  if (!turn) throw new Error("Failed to insert turn");
  await enqueueWithin(tx, {
    sessionId: session.id,
    turnId: turn.id,
    payload: { message: cut.message },
  });
  const receiptId = randomUUID();
  const response: PostSessionMessageResponse = {
    turn_id: String(sequence),
    receipt_id: receiptId,
    receipt_status: "accepted",
  };
  await insertAcceptance(
    tx,
    systemReceipt({
      id: receiptId,
      ownerId: session.ownerId,
      operation: APPEND_MESSAGE,
      targetRef: {
        session_id: session.id,
        turn_id: String(sequence),
        request_id: null,
      },
      result: response,
      requestId: null,
    }),
    {
      principal: continuation.principal,
      operation: continuation.operation,
      resource: continuation.resource,
      key: continuation.key,
      payloadHash: payloadHash({ continue_turn: cut.sequence }),
    },
  );
  await tx
    .update(sessions)
    .set({ restoreRetryAt: fromDbNow(launchRetryDelayMs(runs)) })
    .where(eq(sessions.id, session.id));
  return { retry: "again", passedOver: null };
}

/** The checks of retryCutTurn in order, each read only after those before it pass. */
async function passOver(
  tx: Database,
  input: {
    session: CutTurnSession;
    cut: TurnRow;
    runs: number;
    continuation: IdempotencyScope;
    requesters: CutTurnRequesterParticipation;
  },
): Promise<CutTurnPassedOver | null> {
  const { session, cut } = input;
  const stopped = await turnStoppedBy(tx, cut);
  if (stopped !== null) {
    return stopped === "denied" ? "request_denied" : "stop_asked";
  }
  if (await turnAnsweredUnsaved(tx, cut)) return "answered";
  if (input.runs >= CUT_TURN_RUNS) return "runs_used";
  if (session.admissionState !== "active") return "not_active";
  if (await turnBehind(tx, cut)) return "turn_behind";
  if ((await findIdempotent(tx, input.continuation)) !== undefined) {
    return "continued";
  }
  // The runs before a person's [Continue] too: this one may have left none
  // where an earlier one of the same request did.
  if (!(await cutRequestAfterRetrySince(tx, cut))) return "before_since";
  if (!(await cutRequestTokenHeld(tx, cut))) return "token_not_held";
  const trace = await cutRequestTrace(tx, cut);
  if (trace !== null) return trace;
  if (!(await requesterStands(tx, session, cut, input.requesters))) {
    return "requester_gone";
  }
  return null;
}

/** How many runs of one input the cut-off turn ends: it and the runs before it. */
export async function cutTurnRuns(
  tx: Database,
  cut: Pick<TurnRow, "sessionId" | "prependedTurn" | "prependSkipReason">,
): Promise<number> {
  let runs = 1;
  let at = cut;
  while (
    runs < CUT_TURN_RUNS &&
    at.prependSkipReason === "retry" &&
    at.prependedTurn !== null
  ) {
    const [before] = await tx
      .select({
        sessionId: turns.sessionId,
        prependedTurn: turns.prependedTurn,
        prependSkipReason: turns.prependSkipReason,
      })
      .from(turns)
      .where(
        and(
          eq(turns.sessionId, cut.sessionId),
          eq(turns.sequence, at.prependedTurn),
        ),
      )
      .limit(1);
    if (before === undefined) break;
    runs += 1;
    at = before;
  }
  return runs;
}

/** A turn after the cut-off one that goes on from it, as [Continue] reads it. */
async function turnBehind(
  tx: Database,
  cut: Pick<TurnRow, "sessionId" | "sequence">,
): Promise<boolean> {
  const [later] = await tx
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, cut.sessionId),
        gt(turns.sequence, cut.sequence),
        ne(turns.status, "cancelled"),
      ),
    )
    .limit(1);
  return later !== undefined;
}

/**
 * Whether whoever the cut-off turn ran for could ask for it now: the
 * session's agent is active, and the person (their user and membership),
 * the key, the routine or the Slack bot the turn names is still there and
 * may use the agent; and no turn goes on from a routine's run the guest
 * setting now keeps from running. A turn that carries a request on, a push
 * follow-up or one a wait woke, is judged by who asked first. Read, not
 * locked: the session row is held, and these
 * rows come before it in the lock order a revocation takes them in. A turn
 * with no requester of its own (the platform's, or a session with no
 * workspace) asks for nothing beyond the agent.
 */
export async function requesterStands(
  tx: Database,
  session: Pick<SessionRow, "id" | "workspaceId" | "agentReleaseId">,
  turn: SubmittedTurn,
  requesters: CutTurnRequesterParticipation,
): Promise<boolean> {
  const cut = standingRequesterOf(turn);
  const [agent] =
    session.agentReleaseId === null
      ? []
      : await tx
          .select({ id: agents.id, status: agents.status })
          .from(agentReleases)
          .innerJoin(agents, eq(agents.id, agentReleases.agentId))
          .where(eq(agentReleases.id, session.agentReleaseId))
          .limit(1);
  if (session.agentReleaseId !== null && agent?.status !== "active") {
    return false;
  }
  const workspaceId = session.workspaceId;
  const id = cut.requesterId;
  const kind = cut.requesterKind;
  if (workspaceId !== null && (await routineTurnClosed(tx, workspaceId, cut))) {
    return false;
  }
  if (
    kind === "user" ||
    kind === "api_key" ||
    (kind === null && cut.actorId !== null)
  ) {
    return submitterStands(tx, session, agent?.id ?? null, cut);
  }
  // A turn that kept only how its request came in, and not who made it, is
  // held to the guest setting by that; submitterStands holds those it names.
  if (
    workspaceId !== null &&
    (await guestTurnClosed(
      tx,
      workspaceId,
      await turnRequesterKindOf(tx, workspaceId, turn),
    ))
  ) {
    return false;
  }
  if (kind === null || id === null) return kind === null;
  if (workspaceId === null || agent === undefined) return false;
  if (kind === "routine") {
    return requesters.routineOn(tx, { id, workspaceId, agentId: agent.id });
  }
  if (kind === "slack_bot") {
    const [allows] = await tx
      .select({ id: agents.id })
      .from(agents)
      .where(
        and(
          eq(agents.id, agent.id),
          arrayContains(agents.slackAllowedBotUserIds, [id]),
        ),
      )
      .limit(1);
    return allows !== undefined;
  }
  // The agent's own turn, with no one's request behind it: the agent is all
  // it needs.
  return kind === "agent";
}

/**
 * requesterStands for a turn a person or a key asked for, whatever the
 * agent's own state: they and the credential they used are still good, the
 * session is still shared with them, and they may still use the agent.
 */
export async function submitterStands(
  tx: Database,
  { id: sessionId, workspaceId }: Pick<SessionRow, "id" | "workspaceId">,
  agentId: string | null,
  turn: SubmittedTurn,
): Promise<boolean> {
  const standing = await submitterStandsIn(tx, workspaceId, turn, [
    { sessionId, agentId },
  ]);
  return standing.has(sessionId);
}

export type SubmittedTurn = Pick<
  TurnRow,
  "actorId" | "requesterKind" | "requesterId" | "requesterAuth"
>;

/**
 * The same for turns `submitterStandsIn` judges as one submitter's: it leaves
 * out what a credential holds of its own turn, which no judgement reads.
 */
export function submitterKey(workspaceId: string | null, turn: SubmittedTurn) {
  const auth = requesterAuthSchema.safeParse(turn.requesterAuth).data;
  return JSON.stringify([
    workspaceId,
    turn.requesterKind,
    turn.requesterId ?? turn.actorId,
    auth
      ? {
          ...auth,
          carried_from: undefined,
          via: undefined,
          undoes: undefined,
          web_session_id: undefined,
        }
      : turn.requesterAuth,
  ]);
}

/**
 * Which of one submitter's sessions they stand in, each fact read once: of a
 * turn that carries a request on, whoever asked first.
 */
export async function submitterStandsIn(
  tx: Database,
  workspaceId: string | null,
  submitted: SubmittedTurn,
  asked: ReadonlyArray<{ sessionId: string; agentId: string | null }>,
): Promise<Set<string>> {
  const turn = standingRequesterOf(submitted);
  const byKey = turn.requesterKind === "api_key";
  const who = await turnSubmitter(
    tx,
    workspaceId,
    byKey ? null : (turn.requesterId ?? turn.actorId),
    byKey ? turn.requesterId : null,
    turn.requesterAuth,
  );
  if (!who) return new Set();
  const own = asked.filter(
    ({ agentId }) => !who.keyAgentId || who.keyAgentId === agentId,
  );
  const ids = own.map(({ sessionId }) => sessionId);
  if (workspaceId === null) return new Set(ids);
  const standing = await submittedSessionsInShare(tx, workspaceId, ids, who);
  const shared = own.filter(({ sessionId }) => standing.has(sessionId));
  for (const agentId of new Set(shared.map((one) => one.agentId))) {
    if (agentId === null) continue;
    const usage = await usageOf(tx, { workspaceId, agentId, who, lock: false });
    if (usage.allowed) continue;
    for (const one of shared) {
      if (one.agentId === agentId) standing.delete(one.sessionId);
    }
  }
  return standing;
}
