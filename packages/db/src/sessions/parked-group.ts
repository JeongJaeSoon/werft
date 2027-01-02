import {
  type ADMISSION_STATE_VALUES,
  type CarriedFrom,
  MESSAGE_MAX_BYTES,
  type ParkedDelivery,
  type PendingQuestion,
  type PostSessionAnswerRequest,
  quotedText,
  type ReceiptActor,
  WORKSPACE_ROOT,
  writesToAgent,
} from "@werft-ai/contracts";
import {
  type CallerLimitDimension,
  REQUEST_CANCELLED_BY_LOST_PLACE,
  REQUEST_CANCELLED_BY_SHARING,
  REQUEST_CANCELLED_BY_TEAM_CHANGE,
  type WorkerFence,
} from "@werft-ai/platform";
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  sql,
} from "drizzle-orm";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  pendingRequests,
  permissionGrants,
  receipts,
  sessions,
  turnContinuations,
  turns,
} from "../schema.ts";
import { enqueueWithin } from "./enqueue.ts";
import {
  carryingSequence,
  carryingSince,
  queueBehind,
  uncontinued,
} from "./park-order.ts";
import { cancelParkedRequests } from "./pending-requests.ts";
import { carriedTurnQueue } from "./queue-keys.ts";
import { moveToResuming } from "./resume-control.ts";
import { recordInputWaitStage } from "./session-events.ts";
import { goesOnFromHold } from "./session-rest.ts";
import type { SessionSourceParticipation } from "./source-participation.ts";
import type { SessionThreadNotices } from "./thread-notices.ts";
import {
  callerLimitedReceiptError,
  carriedTurnRefusal,
} from "./turn-caller-limit.ts";
import { turnStopAccepted } from "./turn-interrupts.ts";
import { allowFolder } from "./unspent-grants.ts";

type SessionRow = typeof sessions.$inferSelect;
type GroupRow = typeof pendingRequests.$inferSelect;

/**
 * What a carried-on turn is stored with, from the surface's part, and the
 * thread that hears of what carrying it on ended.
 */
export type ContinuationSources = Pick<
  SessionSourceParticipation,
  "continuedSources"
> & { notices: SessionThreadNotices };

/**
 * Who closes a parked group. `answer`, `input` (a person's new input),
 * `interrupt` (another group cancelled), `expiry` and `execution_gone` are
 * the platform undoing its own park, so they resume only a session the park
 * still holds; `resume` is a person with control rights, who may carry on a
 * pause they took over; `close` ends the group unresumed.
 */
export type ParkedGroupCaller =
  | "answer"
  | "input"
  | "interrupt"
  | "expiry"
  | "execution_gone"
  | "resume"
  | "close";

export type ParkedGroupResult =
  | {
      outcome: "ok";
      resumed: boolean;
      waitingFor: number;
      // What a caller limit refused a turn this call would have carried on.
      refused?: CallerLimitDimension;
      // The parked turns whose group lapsed unanswered under a system park
      // and stays paused, for a person to answer or write to.
      expiredHeld?: number[];
      // Every parked turn the system park still holds paused after this
      // call: a lapsed request of it still takes an answer.
      held?: number[];
    }
  | { outcome: "pending_requests_open"; waitingFor: number };

export type ParkExpiryFacts = {
  admission: (typeof ADMISSION_STATE_VALUES)[number];
  pauseReason: string | null;
  // `waiting`: a request of the group can still be answered. `answered`:
  // none can and one was. `expired`: none can and none was.
  group: "waiting" | "answered" | "expired";
  // A person acted on the session: an answer, or their new input.
  woken?: boolean;
  // Every request of it asks to write to another agent (`asksOnlyToWrite`).
  onlyToWrite?: boolean;
};

/**
 * Whether all the parked turn waits for is to write to another agent, which
 * its own agent does without: unanswered, nothing is sent and it goes on.
 */
export const asksOnlyToWrite = (rows: readonly { payload: unknown }[]) =>
  rows.every(({ payload }) =>
    writesToAgent((payload as { tool?: string }).tool ?? ""),
  );

/**
 * What the platform closing its own park (an answer, a person's input, an
 * expiry, an interrupt, the execution gone) does with one group: `carry_on`
 * queues the turn that goes on with its answers and denials, `hold` leaves
 * it paused. A drain park (the session stayed active) carries any closed
 * group on. A system park carries on a group a person answered, and an
 * all-expired one only once a person acts on the session: until then it
 * stays paused, its requests still answerable, holding no execution slot.
 * One that asked only to write to another agent goes on without it at once.
 * A person's pause, or any other state, holds.
 */
export function parkExpiryOutcome(facts: ParkExpiryFacts): "carry_on" | "hold" {
  if (facts.group === "waiting") return "hold";
  if (facts.admission === "active") return "carry_on";
  if (
    !(facts.admission === "paused" && facts.pauseReason === "awaiting_input")
  ) {
    return "hold";
  }
  return facts.group === "answered" ||
    facts.woken === true ||
    facts.onlyToWrite === true
    ? "carry_on"
    : "hold";
}

/**
 * The session's parked turns still waiting to be carried on, oldest first,
 * each with its rows. A drain-parked turn can stay open while a later one
 * parks too, and an answer to either closes its own.
 */
async function openParkedGroups(
  tx: Database,
  sessionId: string,
): Promise<{ turnRowId: number; rows: GroupRow[] }[]> {
  const open = await tx
    .selectDistinct({ turnId: pendingRequests.turnId })
    .from(pendingRequests)
    .where(uncontinued(sessionId))
    .orderBy(asc(pendingRequests.turnId));
  const groups = [];
  for (const { turnId } of open) {
    const rows = await tx
      .select()
      .from(pendingRequests)
      .where(
        and(
          eq(pendingRequests.sessionId, sessionId),
          eq(pendingRequests.turnId, turnId),
          isNotNull(pendingRequests.parkedAt),
        ),
      )
      .orderBy(asc(pendingRequests.createdAt), asc(pendingRequests.requestId))
      .for("update");
    groups.push({ turnRowId: turnId, rows });
  }
  return groups;
}

function waitingIn(rows: GroupRow[], at: Date): number {
  return rows.filter(
    (row) =>
      row.answeredAt === null &&
      row.resolvedAt === null &&
      row.expiresAt.getTime() > at.getTime(),
  ).length;
}

/**
 * Parked requests whose deadline passed unanswered, closed and settled as
 * expired: the request ids of each parked turn. Nobody is left to settle
 * them otherwise; the caller records the `input_wait` stage that says what
 * became of them.
 */
async function settleLapsedParked(
  tx: Database,
  input: { sessionId: string; turnRowId?: number; at: Date },
): Promise<Map<number, string[]>> {
  const expired = await tx
    .update(pendingRequests)
    .set({
      resolvedAt: input.at,
      settledAt: input.at,
      settledOutcome: "expired",
    })
    .where(
      and(
        eq(pendingRequests.sessionId, input.sessionId),
        input.turnRowId === undefined
          ? undefined
          : eq(pendingRequests.turnId, input.turnRowId),
        isNotNull(pendingRequests.parkedAt),
        isNull(pendingRequests.answeredAt),
        isNull(pendingRequests.resolvedAt),
        lte(pendingRequests.expiresAt, input.at),
      ),
    )
    .returning({
      requestId: pendingRequests.requestId,
      turnId: pendingRequests.turnId,
    });
  const lapsed = new Map<number, string[]>();
  for (const row of expired) {
    lapsed.set(row.turnId, [...(lapsed.get(row.turnId) ?? []), row.requestId]);
  }
  return lapsed;
}

/**
 * The `input_wait` record of lapsed requests: `expired` when they count as
 * declined, `held` when the system park keeps the session paused on them
 * and they still take an answer.
 */
async function recordLapsed(
  tx: Database,
  input: {
    sessionId: string;
    lapsed: Map<number, string[]>;
    stage: "expired" | "held";
    at: Date;
  },
) {
  const turnIds = [...input.lapsed.keys()];
  await recordInputWaitStage(tx, {
    sessionId: input.sessionId,
    stage: input.stage,
    requestIds: [...input.lapsed.values()].flat().sort(),
    turnRowId: turnIds.length === 1 ? (turnIds[0] ?? null) : null,
    now: input.at,
  });
}

/** The surface's line that a turn ended on a request that expired, once per turn. */
export type ExpiredWaitLine = {
  tellWaitEnded(
    tx: Database,
    turn: { sessionId: string; turnRowId: number },
  ): Promise<unknown>;
};

/** A turn its worker ended on a request that expired live: recorded and told. */
export async function endExpiredWait(
  tx: Database,
  surface: ExpiredWaitLine,
  turn: { sessionId: string; turnRowId: number },
  now: Date,
) {
  const expired = await tx
    .select({ id: pendingRequests.requestId })
    .from(pendingRequests)
    .where(
      and(
        eq(pendingRequests.sessionId, turn.sessionId),
        eq(pendingRequests.turnId, turn.turnRowId),
        isNull(pendingRequests.answeredAt),
        sql`${pendingRequests.expiresAt} <= statement_timestamp()`,
      ),
    );
  await recordInputWaitStage(tx, {
    ...turn,
    stage: "ended",
    requestIds: expired.map(({ id }) => id),
    now,
  });
  await surface.tellWaitEnded(tx, turn);
}

/** Lapsed requests of a turn carried on: settled and recorded as declined. */
async function expireLapsedParked(
  tx: Database,
  input: { sessionId: string; turnRowId: number; at: Date },
) {
  await recordLapsed(tx, {
    sessionId: input.sessionId,
    lapsed: await settleLapsedParked(tx, input),
    stage: "expired",
    at: input.at,
  });
}

/**
 * The one place a parked group closes. Once none of its requests is still
 * open and at least one was answered, the turn that carries on with the
 * answers is queued behind what the session already holds (turns run in
 * sequence order, which checkpoint coverage relies on), its allows become
 * grants, and a session the park paused goes `resuming` once no group is
 * left. A group that only expired under a system park stays paused, unless it
 * only asked to write to another agent, until a person answers it, writes to
 * the session or resumes it, and then carries on with the denials; under a
 * pause a person took over it stays until they resume it (parkExpiryOutcome).
 * A person's input wakes only a park nothing of which is still open. The
 * caller holds the session row lock.
 */
export async function closeParkedGroup(
  tx: Database,
  session: Pick<SessionRow, "id">,
  input: { by: "close"; at: Date },
): Promise<ParkedGroupResult>;
export async function closeParkedGroup(
  tx: Database,
  session: SessionRow,
  input: {
    by: Exclude<ParkedGroupCaller, "close">;
    at: Date;
    // Who the resume is recorded for: the answer's actor, or else whoever
    // answered last.
    actor?: ReceiptActor | null;
    // The request that brought `actor`; a resume recorded for whoever
    // answered last names none.
    requestId?: string | null;
  },
  sources: ContinuationSources,
): Promise<ParkedGroupResult>;
export async function closeParkedGroup(
  tx: Database,
  target: SessionRow | Pick<SessionRow, "id">,
  input: {
    by: ParkedGroupCaller;
    at: Date;
    actor?: ReceiptActor | null;
    requestId?: string | null;
  },
  sources?: ContinuationSources,
): Promise<ParkedGroupResult> {
  if (input.by === "close") {
    await cancelParkedRequests(tx, { sessionId: target.id }, input.at);
    return { outcome: "ok", resumed: false, waitingFor: 0 };
  }
  // Every other caller passes the whole row and the sources (the overloads
  // above).
  const session = target as SessionRow;
  const carryOn = sources as ContinuationSources;
  const groups = await openParkedGroups(tx, session.id);
  const waiting = groups.map((group) => waitingIn(group.rows, input.at));
  const waitingFor = waiting.reduce((sum, count) => sum + count, 0);
  if (input.by === "resume") {
    if (waitingFor > 0) return { outcome: "pending_requests_open", waitingFor };
    let resumed = false;
    let refused: CallerLimitDimension | undefined;
    for (const group of groups) {
      const carried = await continueParkedTurn(
        tx,
        session,
        group,
        input.at,
        carryOn,
      );
      if (carried === "continued") resumed = true;
      else refused ??= carried.refused;
    }
    return { outcome: "ok", resumed, waitingFor: 0, ...refusal(refused) };
  }
  const parkedBySystem =
    session.admissionState === "paused" &&
    session.pauseReason === "awaiting_input";
  // A drain park leaves no pause: the session stayed active and only needs
  // the turn. A person's pause, or one still draining, is not this call's
  // to end; the drain's own exit closes the group once it is paused.
  if (!(parkedBySystem || session.admissionState === "active")) {
    return { outcome: "ok", resumed: false, waitingFor };
  }
  // Input wakes a park that is all lapsed, or whose questions a stop took
  // back: one still waiting on an answer keeps it, as before, behind the turn
  // that answer carries on.
  if (input.by === "input" && (!parkedBySystem || waitingFor > 0)) {
    return { outcome: "ok", resumed: false, waitingFor };
  }
  const woken = input.by === "answer" || input.by === "input";
  let continued = 0;
  let refused = 0;
  let refusedBy: CallerLimitDimension | undefined;
  let lastAnswered: GroupRow | undefined;
  const expiredHeld: number[] = [];
  const held: number[] = [];
  for (const [index, group] of groups.entries()) {
    const answered = group.rows
      .filter((row) => row.answeredAt !== null)
      .sort((a, b) => (a.answerSequence ?? 0) - (b.answerSequence ?? 0));
    const state =
      waiting[index] !== 0
        ? "waiting"
        : answered.length > 0
          ? "answered"
          : "expired";
    const outcome = parkExpiryOutcome({
      admission: session.admissionState as ParkExpiryFacts["admission"],
      pauseReason: session.pauseReason,
      group: state,
      woken,
      onlyToWrite: asksOnlyToWrite(group.rows),
    });
    if (outcome === "hold") {
      if (parkedBySystem) held.push(group.turnRowId);
      if (parkedBySystem && state === "expired") {
        expiredHeld.push(group.turnRowId);
      }
      continue;
    }
    const carried = await continueParkedTurn(
      tx,
      session,
      group,
      input.at,
      carryOn,
    );
    if (carried !== "continued") {
      refused += 1;
      refusedBy ??= carried.refused;
      continue;
    }
    continued += 1;
    lastAnswered = answered.at(-1) ?? lastAnswered;
  }
  const lapsed = {
    ...(expiredHeld.length === 0 ? {} : { expiredHeld }),
    ...(held.length === 0 ? {} : { held }),
  };
  if (!parkedBySystem) {
    return {
      outcome: "ok",
      resumed: continued > 0,
      waitingFor,
      ...refusal(refusedBy),
    };
  }
  // The pause lifts only once no group it holds is left, and only for a
  // turn to carry on: the input itself, or one carried earlier, which may be
  // waiting on a group that a cancel, not an answer, took away.
  if (
    continued + refused < groups.length ||
    (continued === 0 &&
      input.by !== "input" &&
      !(await continuationQueued(tx, session.id)) &&
      // What it waited on was denied while its worker still saved.
      !(
        input.by === "execution_gone" &&
        groups.length === 0 &&
        (await goesOnFromHold(tx, session.id))
      ))
  ) {
    return {
      outcome: "ok",
      resumed: false,
      waitingFor,
      ...refusal(refusedBy),
      ...lapsed,
    };
  }
  await moveToResuming(tx, session, {
    now: input.at,
    ...(input.actor == null
      ? {
          answeredBy:
            (lastAnswered?.answeredBy as ReceiptActor | null | undefined) ??
            null,
          requestId: null,
        }
      : { answeredBy: input.actor, requestId: input.requestId ?? null }),
  });
  return {
    outcome: "ok",
    resumed: true,
    waitingFor,
    ...refusal(refusedBy),
    ...lapsed,
  };
}

/**
 * Carries on the parked turns that wait for nobody any more, in a session
 * that takes input. An answer stored before its turn was parked, or while a
 * pause stood that a resume then took back, closed no group: without this
 * they would rest until the worker goes.
 */
export const carryOnWhereActive = (
  tx: Database,
  session: SessionRow,
  at: Date,
  sources: ContinuationSources,
): Promise<ParkedGroupResult> =>
  closeParkedGroup(
    tx,
    { ...session, admissionState: "active" },
    { by: "answer", at },
    sources,
  );

/**
 * The input turn just stored (`sequence`), when a person sent it, to a
 * session the platform's park holds paused with nothing of it still open:
 * each group carries on, its lapsed requests as denials, ahead of the input,
 * and the session goes `resuming`. False for a bot's, a key's or the
 * platform's input, but for what goes on from a denial or a stop (goesOnFromHold),
 * and when the park still waits on an answer or its workspace is being
 * reclaimed. The caller holds the session row lock.
 */
export async function wakeLapsedPark(
  tx: Database,
  input: {
    sessionId: string;
    sequence: number;
    actor: ReceiptActor | null;
    requestId: string | null;
  },
  sources: ContinuationSources,
): Promise<boolean> {
  const [session] = await tx
    .select()
    .from(sessions)
    .where(eq(sessions.id, input.sessionId))
    .limit(1);
  if (
    session?.admissionState !== "paused" ||
    session.pauseReason !== "awaiting_input" ||
    session.workspaceReclaimId !== null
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
  if (turn?.byPerson !== true && !(await goesOnFromHold(tx, input.sessionId))) {
    return false;
  }
  const woke = await closeParkedGroup(
    tx,
    session,
    {
      by: "input",
      at: await dbNow(tx),
      actor: input.actor,
      requestId: input.requestId,
    },
    sources,
  );
  return woke.outcome === "ok" && woke.resumed;
}

/**
 * What came while the park held the session, and goes on from a denial or a
 * stop, runs now that nothing holds it: with no answer to carry the parked
 * turn on, nothing else would wake it.
 */
export async function goesOnWithWaiting(
  tx: Database,
  sessionId: string,
  by: { at: Date; actor: ReceiptActor | null; requestId: string | null },
  sources: ContinuationSources,
): Promise<boolean> {
  if (!(await goesOnFromHold(tx, sessionId))) return false;
  // The interrupt may have resumed it for another group's answer.
  const [session] = await tx
    .select()
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  if (session === undefined) return false;
  const woke = await closeParkedGroup(
    tx,
    session,
    { by: "input", ...by },
    sources,
  );
  return woke.outcome === "ok" && woke.resumed;
}

function refusal(dimension: CallerLimitDimension | undefined) {
  return dimension === undefined ? {} : { refused: dimension };
}

async function continuationQueued(
  tx: Database,
  sessionId: string,
): Promise<boolean> {
  const [queued] = await tx
    .select({ turnId: turnContinuations.turnId })
    .from(turnContinuations)
    .innerJoin(turns, eq(turns.id, turnContinuations.turnId))
    .where(and(eq(turns.sessionId, sessionId), eq(turns.status, "queued")))
    .limit(1);
  return queued !== undefined;
}

async function continueParkedTurn(
  tx: Database,
  session: SessionRow,
  group: { turnRowId: number; rows: GroupRow[] },
  at: Date,
  sources: ContinuationSources,
): Promise<"continued" | { refused?: CallerLimitDimension }> {
  // Stopped before it was parked: no answer takes it on.
  if (await turnStopAccepted(tx, group.turnRowId)) {
    await cancelParkedRequests(
      tx,
      { sessionId: session.id, turnRowId: group.turnRowId },
      at,
    );
    return {};
  }
  await expireLapsedParked(tx, {
    sessionId: session.id,
    turnRowId: group.turnRowId,
    at,
  });
  const message = continuationMessage(group.rows);
  const [parkedTurn] = await tx
    .select({
      sequence: turns.sequence,
      askedSequence: turns.askedSequence,
      actorId: turns.actorId,
      requesterKind: turns.requesterKind,
      requesterId: turns.requesterId,
      requesterAuth: turns.requesterAuth,
      channel: turns.channel,
      callerChannel: turns.callerChannel,
      slackMessage: turns.slackMessage,
      queueOwner: turns.queueOwner,
      queueSource: turns.queueSource,
    })
    .from(turns)
    .where(eq(turns.id, group.turnRowId));
  // A caller limit set since the park refuses the turn going on, as it
  // would refuse an input from its requester: the group ends unused.
  const limited = await carriedTurnRefusal(
    tx,
    sources.notices,
    session.id,
    group.turnRowId,
    group.rows[0]?.requestId ?? "",
  );
  if (limited !== null) {
    await cancelParkedRequests(
      tx,
      { sessionId: session.id, turnRowId: group.turnRowId },
      at,
      callerLimitedReceiptError(limited),
    );
    return { refused: limited };
  }
  const sequence = await carryingSequence(tx, session.id);
  const [turn] = await tx
    .insert(turns)
    .values({
      sessionId: session.id,
      sequence,
      message,
      status: "queued",
      createdAt: sql`clock_timestamp()`,
      // The continuation is the parked turn going on, so it keeps whoever
      // made that request; the person who answered did not.
      actorId: parkedTurn?.actorId ?? null,
      requesterKind: parkedTurn?.requesterKind ?? null,
      requesterId: parkedTurn?.requesterId ?? null,
      channel: parkedTurn?.channel ?? null,
      // A turn kept before every turn kept its channel has it in its Slack
      // message.
      callerChannel:
        parkedTurn?.callerChannel ??
        parkedTurn?.slackMessage?.channel_id ??
        null,
      requesterAuth:
        parkedTurn === undefined
          ? null
          : carriedAuth(parkedTurn.requesterAuth, {
              turn: String(parkedTurn.sequence),
              reason: "continuation",
            }),
      askedSequence: parkedTurn?.askedSequence ?? parkedTurn?.sequence ?? null,
      sources: await sources.continuedSources(tx, session.id),
      textAuthors: [],
      // Back from a person's answer, someone waits on it as on a message of
      // theirs; back from requests that only lapsed, no one does.
      sentByPerson: group.rows.some(answeredByPerson),
      ...(await carriedTurnQueue(
        tx,
        session.id,
        parkedTurn ?? { queueOwner: null, queueSource: null },
      )),
      queueSince: carryingSince(session.id, sequence),
    })
    .returning({ id: turns.id });
  if (!turn) throw new Error("Failed to insert the continuing turn");
  await tx
    .insert(turnContinuations)
    .values({ turnId: turn.id, parkedTurnId: group.turnRowId });
  await enqueueWithin(tx, {
    sessionId: session.id,
    turnId: turn.id,
    payload: { message },
  });
  await queueBehind(tx, session.id, sequence);
  const allows = group.rows.filter((row) => isAllow(row.answer));
  if (allows.length > 0) {
    await tx.insert(permissionGrants).values(
      allows.map((row) => ({
        requestId: row.requestId,
        sessionId: session.id,
        turnId: turn.id,
      })),
    );
  }
  return "continued";
}

function answeredByPerson(row: GroupRow): boolean {
  const by = row.answeredBy as { actor_user_id?: unknown } | null;
  return row.answeredAt !== null && typeof by?.actor_user_id === "string";
}

function isAllow(answer: unknown): boolean {
  const parsed = answer as PostSessionAnswerRequest | null;
  return parsed?.kind === "permission" && parsed.decision === "allow";
}

type StoredPayload =
  | {
      kind: "permission";
      tool: string;
      classifier?: unknown;
      subagent?: string;
    }
  | { kind: "question"; questions: PendingQuestion[] };

/**
 * The parked turn's credential record as it is, so a method this build does
 * not know is kept too, with `carried_from` written anew. A parked turn with
 * none leaves only `carried_from`, which reads as no record.
 */
export function carriedAuth(stored: unknown, from: CarriedFrom): object {
  const base =
    stored !== null && typeof stored === "object" && !Array.isArray(stored)
      ? stored
      : {};
  return { ...base, carried_from: from };
}

/**
 * What the turn that carries on is told. The engine's own wait was cut, so
 * the model learns the outcome from this and calls again; an allow is then
 * met by its grant. Built from the stored display copy: the arguments are
 * already in the engine's transcript and need no repeating. A subagent's call
 * is in that subagent's transcript alone, so the model is told to wake it.
 */
export function continuationMessage(rows: GroupRow[]): string {
  return [HEAD, ...carriedLines(rows), ...tailOf(rows)].join("\n");
}

/**
 * Whether the message tells every answer of the group whole: what it has no
 * room for of the requests nobody answered is only counted.
 */
export function answersFit(rows: GroupRow[]): boolean {
  const answers = linesOf(rows.filter(isAnswered)).map(told);
  const rest = rows.length - rows.filter(isAnswered).length;
  return (
    bytes([...answers, ...(rest === 0 ? [] : [expiredCut(rest)])].join("\n")) <=
    lineBudget(rows)
  );
}

const isAnswered = (row: GroupRow): boolean => row.answer !== null;

const expiredCut = (count: number) => `… ${count} more that nobody answered`;

function carriedLines(rows: GroupRow[]): string[] {
  const budget = lineBudget(rows);
  const lines = linesOf(rows);
  const whole = lines.map(told);
  if (bytes(whole.join("\n")) <= budget) return whole;
  if (!answersFit(rows)) return fitted(lines, budget);
  const answers = linesOf(rows.filter(isAnswered)).map(told);
  const expired = linesOf(rows.filter((row) => !isAnswered(row))).map(told);
  const left = budget - bytes(answers.join("\n")) - 1;
  return [...answers, ...dropped(expired, left, expiredCut)];
}

const HEAD =
  "Your previous turn was stopped while it waited for a person. Their answers to what it asked:";

const tailOf = (rows: GroupRow[]): string[] =>
  rows.some((row) => subagentOf(row) !== undefined) ? [WAKE_SUBAGENTS] : [];

const lineBudget = (rows: GroupRow[]): number =>
  MESSAGE_MAX_BYTES - bytes(["", HEAD, ...tailOf(rows)].join("\n"));

function linesOf(rows: GroupRow[]): AnswerLine[] {
  return rows.flatMap((row): AnswerLine | AnswerLine[] => {
    const payload = row.payload as StoredPayload;
    const answer = row.answer as PostSessionAnswerRequest | null;
    const tool = payload.kind === "permission" ? payload.tool : row.tool;
    const subagent = subagentOf(row);
    const call =
      subagent === undefined
        ? `- Your ${tool} call`
        : `- The ${tool} call of your subagent ${subagent}`;
    if (row.settledReason === REQUEST_CANCELLED_BY_SHARING) {
      return `${call}: people outside the company read that place now, so it is denied.`;
    }
    if (row.settledReason === REQUEST_CANCELLED_BY_LOST_PLACE) {
      return `${call}: it can no longer be posted there, so it is denied.`;
    }
    if (row.settledReason === REQUEST_CANCELLED_BY_TEAM_CHANGE) {
      return payload.kind === "permission"
        ? `${call}: the agent's managing team changed before anyone answered, so it is denied.`
        : "- Your question: the agent's managing team changed before anyone answered.";
    }
    if (answer === null) {
      return payload.kind === "permission"
        ? `${call}: nobody answered before it expired, so it is denied.`
        : "- Your question: nobody answered before it expired.";
    }
    if (answer.kind === "permission") {
      if (answer.decision !== "allow") {
        return answer.reason === undefined
          ? `${call}: denied.`
          : { lead: `${call}: denied. Reason: `, words: answer.reason };
      }
      // The shell that carries on starts at the top of the workspace.
      const folder = allowFolder(payload, answer);
      const there =
        typeof folder === "string" && folder !== WORKSPACE_ROOT
          ? ` The call was made in the folder ${JSON.stringify(folder)} of the workspace: go there first, as the answer is for that folder.`
          : "";
      // Auto mode's check reads this message too, and the answer may no
      // longer count by the time the call is made: it never says allowed.
      return payload.kind === "permission" && payload.classifier !== undefined
        ? `${call}, which auto mode refused: a person has answered. To go on, make the same call again with exactly the same input; the server checks the answer right before the call would run.${there}`
        : `${call}: allowed. The allow is used by the next identical call.${there}`;
    }
    const questions = payload.kind === "question" ? payload.questions : [];
    return answer.answers.map((item) => {
      const question = questions.find(
        (candidate) => candidate.question_id === item.question_id,
      );
      const chosen = item.selected_option_ids.map(
        (id) =>
          question?.options.find((option) => option.option_id === id)?.label ??
          id,
      );
      const asked = `- ${question?.prompt ?? item.question_id}: `;
      return item.free_text === undefined
        ? asked + chosen.join("; ")
        : {
            lead: asked + chosen.map((label) => `${label}; `).join(""),
            words: item.free_text,
          };
    });
  });
}

function subagentOf(row: GroupRow): string | undefined {
  const payload = row.payload as StoredPayload;
  return payload.kind === "permission" ? payload.subagent : undefined;
}

// Read by auto mode's check too: it says nothing of what was allowed.
const WAKE_SUBAGENTS =
  "Each subagent named above stopped where it waited and still has its whole conversation. Do not make its call yourself and do not start another subagent for its task. Call SendMessage once for each, with its id as `to`, and tell it everything the lines about it above say: after a call that may go on, it makes the same call again with exactly the same input; after a denied one, it goes on without that call. It reports to you when it is done. Only if SendMessage cannot reach it, finish its task yourself.";

/** One answer's line; `words` are the person's own, always quoted after it. */
type AnswerLine = string | { lead: string; words: string };

const told = (line: AnswerLine): string =>
  typeof line === "string" ? line : line.lead + quotedText(line.words);

const utf8 = new TextEncoder();

function bytes(text: string): number {
  return utf8.encode(text).length;
}

// An answer is refused when it would not fit, but answers stored before
// their turn parked were never judged: past the limit every line gets an
// equal share, so the group still carries on, the long answers cut.
function fitted(lines: AnswerLine[], budget: number): string[] {
  const whole = lines.map(told);
  const mark = " [cut to fit]";
  const share = Math.floor((budget - (lines.length - 1)) / lines.length);
  if (share <= bytes(mark))
    return dropped(whole, budget, (count) => `… ${count} more answers cut`);
  return lines.map((line, index) => {
    const text = whole[index] ?? "";
    if (bytes(text) <= share) return text;
    const room = share - bytes(mark);
    // The words are cut inside their quotes, which still close.
    const lead = typeof line === "string" ? line : line.lead;
    const left = room - bytes(lead) - 2;
    if (typeof line === "string" || left < 0) return cutTo(lead, room) + mark;
    const inQuotes = (char: string) => bytes(quotedText(char)) - 2;
    return lead + quotedText(cutTo(line.words, left, inQuotes)) + mark;
  });
}

function cutTo(text: string, room: number, size = bytes): string {
  let cut = "";
  let used = 0;
  for (const char of text) {
    used += size(char);
    if (used > room) break;
    cut += char;
  }
  return cut;
}

// So many lines that an equal share leaves no room even for the mark: whole
// lines are kept in order while they fit and the rest are counted on one
// closing line. The closing line is sized for the most it could count.
function dropped(
  lines: string[],
  budget: number,
  closing: (count: number) => string,
): string[] {
  let left = budget - bytes(closing(lines.length));
  const kept: string[] = [];
  for (const line of lines) {
    const size = bytes(line) + 1;
    if (size > left) continue;
    kept.push(line);
    left -= size;
  }
  return [...kept, closing(lines.length - kept.length)];
}

/**
 * The turn that carries on a park was handed to a worker: the answers its
 * input states (a question's, a denial, an expiry) have reached the engine,
 * and their receipts settle. An allow settles when its grant is spent or
 * left unused.
 */
export async function settleContinuationInputs(
  tx: Database,
  input: { parkedTurnRowId: number; at: Date },
) {
  const rows = await tx
    .select({
      requestId: pendingRequests.requestId,
      answer: pendingRequests.answer,
      receiptId: pendingRequests.answerReceiptId,
    })
    .from(pendingRequests)
    .where(
      and(
        eq(pendingRequests.turnId, input.parkedTurnRowId),
        isNotNull(pendingRequests.parkedAt),
        isNotNull(pendingRequests.answeredAt),
        isNull(pendingRequests.settledAt),
      ),
    )
    .for("update");
  const carried = rows.filter((row) => !isAllow(row.answer));
  if (carried.length === 0) return;
  await tx
    .update(pendingRequests)
    .set({ settledAt: input.at, settledOutcome: "answered" })
    .where(
      inArray(
        pendingRequests.requestId,
        carried.map((row) => row.requestId),
      ),
    );
  const receiptIds = carried.flatMap((row) =>
    row.receiptId === null ? [] : [row.receiptId],
  );
  if (receiptIds.length === 0) return;
  await tx
    .update(receipts)
    .set({ status: "succeeded", error: null, updatedAt: input.at })
    .where(
      and(inArray(receipts.id, receiptIds), eq(receipts.status, "accepted")),
    );
}

/**
 * The parked requests a delivery report may settle: those whose turn is
 * carried on by a turn the reporting attempt was handed, and no others.
 */
export async function lockDeliveredParked(
  tx: Database,
  input: { fence: WorkerFence; requestIds: string[] },
): Promise<GroupRow[]> {
  return tx
    .select({ row: pendingRequests })
    .from(pendingRequests)
    .innerJoin(
      turnContinuations,
      eq(turnContinuations.parkedTurnId, pendingRequests.turnId),
    )
    .innerJoin(turns, eq(turns.id, turnContinuations.turnId))
    .where(
      and(
        eq(pendingRequests.sessionId, input.fence.sessionId),
        inArray(pendingRequests.requestId, input.requestIds),
        isNotNull(pendingRequests.parkedAt),
        eq(turns.attemptId, input.fence.attemptId),
      ),
    )
    .orderBy(asc(pendingRequests.requestId))
    .for("update", { of: pendingRequests })
    .then((rows) => rows.map(({ row }) => row));
}

/**
 * What the turn carrying a park on reported of its answers. A spent grant
 * delivered the allow; one the turn ended without spending did nothing,
 * since the model never made that call again. The first word on a request
 * stands, so a resent report changes nothing. Returns the allows that did
 * nothing, as this report settled them.
 */
export async function settleParkedDeliveries(
  tx: Database,
  input: { rows: GroupRow[]; delivered: ParkedDelivery[]; at: Date },
): Promise<GroupRow[]> {
  const unused: GroupRow[] = [];
  const byId = new Map(input.rows.map((row) => [row.requestId, row]));
  for (const item of input.delivered) {
    const row = byId.get(item.request_id);
    if (!row || row.settledAt !== null || row.answeredAt === null) continue;
    const allow = isAllow(row.answer);
    if (item.outcome !== "input_delivered" && !allow) continue;
    await tx
      .update(pendingRequests)
      .set({
        settledAt: input.at,
        settledOutcome: "answered",
        settledAnswerResult:
          item.outcome === "grant_consumed" ? "applied" : null,
      })
      .where(eq(pendingRequests.requestId, row.requestId));
    row.settledAt = input.at;
    if (item.outcome === "grant_unused") unused.push(row);
    if (item.outcome === "grant_consumed") {
      await tx
        .update(permissionGrants)
        .set({ consumedAt: input.at })
        .where(
          and(
            eq(permissionGrants.requestId, row.requestId),
            isNull(permissionGrants.consumedAt),
          ),
        );
    }
    if (row.answerReceiptId === null) continue;
    await tx
      .update(receipts)
      .set({
        ...(item.outcome === "grant_unused"
          ? {
              status: "failed" as const,
              error: {
                code: "REQUEST_STALE",
                message: "the turn that resumed the park did not use the allow",
              },
            }
          : { status: "succeeded" as const, error: null }),
        updatedAt: input.at,
      })
      .where(
        and(
          eq(receipts.id, row.answerReceiptId),
          eq(receipts.status, "accepted"),
        ),
      );
  }
  return unused;
}

/**
 * The execution that ran the turn carrying a park on is gone without saying
 * whether it spent the allows it was handed: the call may have run, so
 * their receipts end unknown, as an undelivered answer's do.
 */
export async function abandonUndeliveredParked(
  tx: Database,
  sessionId: string,
  now: Date,
) {
  const rows = await tx
    .select({
      requestId: pendingRequests.requestId,
      receiptId: pendingRequests.answerReceiptId,
    })
    .from(pendingRequests)
    .innerJoin(
      turnContinuations,
      eq(turnContinuations.parkedTurnId, pendingRequests.turnId),
    )
    .innerJoin(turns, eq(turns.id, turnContinuations.turnId))
    .where(
      and(
        eq(pendingRequests.sessionId, sessionId),
        isNotNull(pendingRequests.parkedAt),
        isNotNull(pendingRequests.answeredAt),
        isNull(pendingRequests.settledAt),
        isNotNull(turns.attemptId),
      ),
    )
    .for("update", { of: pendingRequests });
  if (rows.length === 0) return;
  await tx
    .update(pendingRequests)
    .set({ settledAt: now, settledOutcome: "lost" })
    .where(
      inArray(
        pendingRequests.requestId,
        rows.map((row) => row.requestId),
      ),
    );
  const receiptIds = rows.flatMap((row) =>
    row.receiptId === null ? [] : [row.receiptId],
  );
  if (receiptIds.length === 0) return;
  await tx
    .update(receipts)
    .set({
      status: "unknown",
      error: {
        code: "REQUEST_STALE",
        message:
          "the execution ended before confirming whether the resumed turn used the allow",
      },
      updatedAt: now,
    })
    .where(
      and(inArray(receipts.id, receiptIds), eq(receipts.status, "accepted")),
    );
}

/**
 * The reconciler's pass over parked requests whose deadline passed with no
 * worker left to deny them: each is settled expired and its group closed,
 * which carries the turn on when another request of it was answered. A
 * group nobody answered under a system park stays paused, still
 * answerable; `tellExpired` writes its line in the same transaction.
 * Returns the sessions it touched.
 */
export async function expireParkedGroups(
  db: Database,
  sources: ContinuationSources,
  options: { limit: number; dryRun: boolean },
  tellExpired?: (
    tx: Database,
    input: { sessionId: string; turnRowId: number },
  ) => Promise<unknown>,
): Promise<string[]> {
  const candidates = await db
    .selectDistinct({ sessionId: pendingRequests.sessionId })
    .from(pendingRequests)
    .where(
      and(
        isNotNull(pendingRequests.parkedAt),
        isNull(pendingRequests.answeredAt),
        isNull(pendingRequests.resolvedAt),
        lte(pendingRequests.expiresAt, sql`statement_timestamp()`),
      ),
    )
    .limit(options.limit);
  if (options.dryRun) return candidates.map((row) => row.sessionId);
  const touched: string[] = [];
  for (const { sessionId } of candidates) {
    const expired = await db.transaction(async (tx) => {
      const [session] = await tx
        .select()
        .from(sessions)
        .where(eq(sessions.id, sessionId))
        .limit(1)
        .for("update");
      if (!session) return false;
      // Closing a group may resume the session onto the workspace GC is
      // removing. Nothing is written, so the requests stay candidates and a
      // pass after the claim settles expires them and carries the group on.
      if (
        session.admissionState === "paused" &&
        session.workspaceReclaimId !== null
      ) {
        return false;
      }
      const at = await dbNow(tx);
      const lapsed = await settleLapsedParked(tx, { sessionId, at });
      if (lapsed.size === 0) return false;
      const closed = await closeParkedGroup(
        tx,
        session,
        { by: "expiry", at },
        sources,
      );
      const held = new Set(closed.outcome === "ok" ? closed.held : []);
      for (const stage of ["expired", "held"] as const) {
        await recordLapsed(tx, {
          sessionId,
          lapsed: new Map(
            [...lapsed].filter(
              ([turn]) => held.has(turn) === (stage === "held"),
            ),
          ),
          stage,
          at,
        });
      }
      if (closed.outcome === "ok" && tellExpired !== undefined) {
        // A group held by an earlier pass was told then.
        for (const turnRowId of closed.expiredHeld ?? []) {
          if (!lapsed.has(turnRowId)) continue;
          await tellExpired(tx, { sessionId, turnRowId });
        }
      }
      return true;
    });
    if (expired) touched.push(sessionId);
  }
  return touched;
}
