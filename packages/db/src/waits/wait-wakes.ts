import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  type InboundDropReason,
  type PushRoot,
  type RequesterAuth,
  type TurnStatus,
  UNFINISHED_TURN_STATUSES,
  WAIT_TARGET_KIND_VALUES,
  type WaitHeldCause,
  type WaitId,
  type WaitNotice,
  type WaitSeen,
  type WorkspaceId,
} from "@werft-ai/contracts";
import {
  budgetHeldNextCheckAt,
  budgetHeldVerdict,
  budgetTakesAgentWork,
  type DueWait,
  type InboundEvent,
  inboundDedupeKey,
  nextFailureShapes,
  outcomeSeenIn,
  pushFailureShape,
  pushStands,
  sessionWorkClosed,
  WAIT_AUTHOR_CHECK_OVERDUE_MS,
  WAIT_AUTHOR_CHECKS,
  WAIT_PUSH_LOOK_EVERY_MS,
  type WaitReadStore,
  waitExpired,
  waitLength,
  waitTurnInput,
  wakeVerdict,
  wokenTurnsFailed,
} from "@werft-ai/platform";
import { and, eq, gt, max, type SQL, sql } from "drizzle-orm";
import {
  createPostgresSessionShareStore,
  turnRowPlace,
  workspaceStopHolds,
  workspaceStoppedOf,
} from "../access-control/index.ts";
import { sessionPushOf } from "../action/index.ts";
import { transactionWithBindingRetry } from "../control-shared.ts";
import { newTurnSources } from "../conversations/index.ts";
import { dbNow } from "../db-clock.ts";
import { createPostgresInboundEventStore } from "../inbound/index.ts";
import { budgetNextMonthStart } from "../limits/index.ts";
import type { Database } from "../queries.ts";
import { agents, sessions, turns } from "../schema.ts";
import {
  type AskerKindParticipation,
  askerNow,
  budgetRefusedOnTurn,
  type CutTurnRequesterParticipation,
  carryingOnNeedsPerson,
  enqueueWithin,
  newTurnQueue,
  personWaitsOnTurn,
  requesterRootOf,
  requesterStands,
  sessionCleanedUpAt,
  turnAwaitsInput,
  turnCallerRefusal,
} from "../sessions/index.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { heldCauseOf } from "./held-cause.ts";
import { nextCallRefused } from "./next-call.ts";
import {
  cancelWait,
  dropOpenEvent,
  isSessionWait,
  moveWait,
  recordOf,
  type SessionWait,
  timestamp,
  type WaitNotices,
  type WaitRow,
} from "./wait-store.ts";

// What reads and wakes the waits armed in sessions. A wait read as happened
// is `waiting` with an event `received` and nothing more to check
// (next_check_at null) until the reconciler's pass judges it.

/** What a wait asks other domains to judge a wake. */
export type WaitWakeParts = CutTurnRequesterParticipation &
  AskerKindParticipation & {
    /** The agent's own budget as it stands, null for none. */
    budgetOf(
      tx: Database,
      workspaceId: string,
      agentId: string,
    ): Promise<Parameters<typeof budgetTakesAgentWork>[0]>;
    tell: WaitNotices;
  };

type SessionRow = typeof sessions.$inferSelect;

/** The turn that armed the wait, by the session it is of. */
async function armingTurnOf(db: Database, wait: SessionWait) {
  const [turn] = await db
    .select()
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, wait.place.sessionId),
        eq(turns.sequence, wait.place.armedTurnSequence),
      ),
    );
  if (turn === undefined) throw new Error(`wait ${wait.id} has no arming turn`);
  return turn;
}

async function agentActive(tx: Database, agentId: string): Promise<boolean> {
  const [agent] = await tx
    .select({ status: agents.status })
    .from(agents)
    .where(eq(agents.id, agentId));
  return agent?.status === "active";
}

/**
 * Whether the person who asked could have the agent carry on now: the root
 * of the turn that armed the wait, as a cut-off turn's requester is judged,
 * and as the caller limits would take an input of theirs. No one stands
 * while the agent is paused, which says nothing of them. `root` is who they
 * are now, for the turn that carries their request on.
 */
async function askerStands(
  tx: Database,
  wait: SessionWait,
  session: Pick<SessionRow, "id" | "workspaceId" | "agentReleaseId">,
  armedBy: typeof turns.$inferSelect,
  parts: WaitWakeParts,
): Promise<{ stands: "yes" | "no" | "agent_paused"; root: PushRoot }> {
  const { root, judged } = await askerNow(
    tx,
    session.workspaceId,
    requesterRootOf(armedBy),
    parts,
  );
  const stands = await requesterStands(
    tx,
    session,
    {
      actorId: null,
      requesterKind: judged.requester_kind,
      requesterId: judged.requester_id,
      requesterAuth: judged.requester_auth,
    },
    parts,
  );
  if (!stands) {
    const active = await agentActive(tx, wait.agentId);
    return { stands: active ? "no" : "agent_paused", root };
  }
  const place = await turnRowPlace(tx, async () => [], armedBy.id);
  const refused = await turnCallerRefusal(
    tx,
    session.id,
    String(armedBy.sequence),
    place?.requesterUserId ?? null,
  );
  return { stands: refused === null ? "yes" : "no", root };
}

/** Locks the wait while it is open; null when it has ended or is not there. */
async function lockOpenWait(
  tx: Database,
  workspaceId: WorkspaceId,
  id: WaitId,
): Promise<SessionWait | null> {
  const [row] = rowsOf<WaitRow>(
    await tx.execute(sql`
      SELECT * FROM agent_waits
      WHERE workspace_id = ${workspaceId}::uuid AND id = ${id}::uuid
        AND state <> 'ended'
      FOR UPDATE`),
  );
  const wait = row === undefined ? null : recordOf(row);
  return wait !== null && isSessionWait(wait) ? wait : null;
}

const EVENT_DROPPED_AT_END: Readonly<
  Record<
    "expired" | "push_cancelled" | "place_gone" | "asker_gone" | "needs_person",
    InboundDropReason
  >
> = {
  expired: "expired",
  push_cancelled: "target_ended",
  place_gone: "target_ended",
  asker_gone: "asker_gone",
  needs_person: "needs_person",
};

/** Tells the person who asked that the wait goes no further for now. */
async function tellStopped(
  tx: Database,
  wait: SessionWait,
  notice: WaitNotice,
  parts: WaitWakeParts,
  now: Date,
): Promise<void> {
  await tx.execute(sql`
    UPDATE agent_waits SET told_at = ${timestamp(now)}
    WHERE id = ${wait.id}::uuid`);
  await parts.tell(tx, wait, notice, now);
}

async function callRefusedNow(
  tx: Database,
  sessionId: SessionWait["place"]["sessionId"],
): Promise<boolean> {
  const [row] = rowsOf<{ refused: boolean }>(
    await tx.execute(
      sql`SELECT ${nextCallRefused(sql`${sessionId}::uuid`)} AS refused`,
    ),
  );
  return row?.refused === true;
}

/** What the woken turns of a wait stopped now were refused, if anything. */
async function refusedCause(
  tx: Database,
  wait: SessionWait,
  now: Date,
): Promise<WaitHeldCause | null> {
  const { sessionId } = wait.place;
  const [row] = rowsOf<{ cause: WaitHeldCause | null }>(
    await tx.execute(
      sql`SELECT ${heldCauseOf(sql`${sessionId}::uuid`, timestamp(now))} AS cause`,
    ),
  );
  return row?.cause ?? null;
}

/** What came for the wait, as its line says it. */
function seenOf({ kind, facts }: InboundEvent): WaitSeen {
  if ("push_failure" in facts) return "push_failed";
  if (kind === "pr_checks") return "checks";
  if (kind === "pr_review") return "review";
  return facts.merged === true ? "merged" : "closed";
}

/** What the line of an expired wait says of it, as it stood till then. */
async function expiredNotice(
  tx: Database,
  wait: SessionWait,
): Promise<WaitNotice> {
  if (wait.heldReason === "budget" && wait.state === "held" && wait.heldAt) {
    return { is: "expired", while: "budget", heldAt: wait.heldAt };
  }
  // Something it has not carried on from leaves it nothing more to check.
  const waiting = wait.state === "waiting" && wait.nextCheckAt !== null;
  if (!waiting) {
    const refused =
      wait.state === "waiting" &&
      (await callRefusedNow(tx, wait.place.sessionId));
    return { is: "expired", while: refused ? "connection" : "unfinished" };
  }
  const opened = wait.target.pullRequestNumber !== null;
  return { is: "expired", while: opened ? "waiting" : "not_opened" };
}

/**
 * Ends the wait, and with it the event it had not carried on from. One done
 * is told by its last turn's reply, one whose push was cancelled by the line
 * the push has of its own, and one whose session closed by no one.
 */
async function endWait(
  tx: Database,
  wait: SessionWait,
  reason: keyof typeof EVENT_DROPPED_AT_END | "done",
  parts: WaitWakeParts,
  now: Date,
): Promise<void> {
  await moveWait(tx, wait.workspaceId, wait.id, { to: "ended", reason, now });
  if (reason === "expired") {
    await tellStopped(tx, wait, await expiredNotice(tx, wait), parts, now);
  }
  if (reason === "asker_gone") {
    await tellStopped(tx, wait, { is: "asker_gone" }, parts, now);
  }
  if (reason === "needs_person") {
    const events = createPostgresInboundEventStore(tx);
    const { open } = await events.ofWait(wait.workspaceId, wait.id);
    if (open === null) throw new Error(`wait ${wait.id} has no event to tell`);
    const notice = { is: "needs_person", seen: seenOf(open) } as const;
    await tellStopped(tx, wait, notice, parts, now);
  }
  if (reason === "done") return;
  await dropOpenEvent(
    tx,
    wait.workspaceId,
    wait.id,
    EVENT_DROPPED_AT_END[reason],
    now,
  );
}

type Leased = Pick<DueWait, "id" | "workspaceId" | "sessionId" | "leasedUntil">;

export function createPostgresWaitReadStore(
  db: Database,
  parts: WaitWakeParts,
  /** One wait that could not be claimed: the others due with it are. */
  onError: (waitId: WaitId, error: unknown) => void,
): WaitReadStore {
  const shares = createPostgresSessionShareStore(db);

  async function leaseDue(
    limit: number,
    leaseMs: number,
  ): Promise<{ waits: SessionWait[]; leasedUntil: Date }> {
    return db.transaction(async (tx) => {
      const now = await dbNow(tx);
      const leasedUntil = new Date(now.getTime() + leaseMs);
      const due = rowsOf<{ id: string }>(
        await tx.execute(sql`
          SELECT w.id FROM agent_waits w
          JOIN agents a ON a.id = w.agent_id
          WHERE w.state = 'waiting' AND w.next_check_at <= ${timestamp(now)}
            AND w.expires_at > ${timestamp(now)}
            AND w.session_id IS NOT NULL
            AND a.status = 'active'
            AND NOT ${workspaceStoppedOf(sql`w.workspace_id`)}
          ORDER BY w.next_check_at
          LIMIT ${limit}
          FOR UPDATE OF w SKIP LOCKED`),
      );
      if (due.length === 0) return { waits: [], leasedUntil };
      const leased = rowsOf<WaitRow>(
        await tx.execute(sql`
          UPDATE agent_waits SET next_check_at = ${timestamp(leasedUntil)}
          WHERE id IN (${sql.join(
            due.map(({ id }) => sql`${id}::uuid`),
            sql`, `,
          )})
          RETURNING *`),
      );
      return { waits: leased.map(recordOf).filter(isSessionWait), leasedUntil };
    });
  }

  /** The session before its waits, as whoever arms or judges one locks them. */
  const lockSession = (tx: Database, sessionId: string) =>
    tx
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.id, sessionId))
      .for("update");

  /** The wait as this lease holds it, locked, or null once it does not. */
  async function lockLeased(
    tx: Database,
    due: Leased,
  ): Promise<SessionWait | null> {
    const wait = await lockOpenWait(tx, due.workspaceId, due.id);
    return wait?.state === "waiting" &&
      wait.nextCheckAt?.getTime() === due.leasedUntil.getTime()
      ? wait
      : null;
  }

  const endLeased = (due: Leased, reason: "asker_gone" | "push_cancelled") =>
    db.transaction(async (tx) => {
      // What it tells the thread holds the session too.
      await lockSession(tx, due.sessionId);
      const wait = await lockLeased(tx, due);
      if (wait === null) return;
      await endWait(tx, wait, reason, parts, await dbNow(tx));
    });

  /**
   * Gives the wait the number its pull request got. Where the session has
   * another open one for it, the one armed later stays and the other ends
   * with no word. False when this one is not open under the lease any more.
   */
  const numbered = (due: Leased, number: number) =>
    db.transaction(async (tx) => {
      await lockSession(tx, due.sessionId);
      const wait = await lockLeased(tx, due);
      if (wait === null) return false;
      const [row] = rowsOf<WaitRow>(
        await tx.execute(sql`
          SELECT * FROM agent_waits
          WHERE session_id = ${due.sessionId}::uuid AND state <> 'ended'
            AND target_kind = ${wait.target.kind}
            AND repository_id = ${wait.target.repositoryId}
            AND pull_request_number = ${number}
          FOR UPDATE`),
      );
      const other = row === undefined ? null : recordOf(row);
      const otherIsLater =
        other !== null &&
        isSessionWait(other) &&
        (other.place.armedTurnSequence - wait.place.armedTurnSequence ||
          other.createdAt.getTime() - wait.createdAt.getTime()) > 0;
      const replaced = otherIsLater ? wait : other;
      if (replaced !== null) {
        const now = await dbNow(tx);
        const { workspaceId, id } = replaced;
        await cancelWait(tx, workspaceId, id, "agent", now);
        await dropOpenEvent(tx, workspaceId, id, "superseded", now);
      }
      if (otherIsLater) return false;
      await tx.execute(sql`
        UPDATE agent_waits SET pull_request_number = ${number}
        WHERE id = ${wait.id}::uuid`);
      return true;
    });

  /** What to read of the wait now, or null when it went no further. */
  async function lookOf(
    due: Leased,
    { target, baseline }: SessionWait,
  ): Promise<DueWait["look"] | null> {
    const { kind, repositoryId } = target;
    const readOf = (pullRequestNumber: number) => ({
      at: "github" as const,
      target: { kind, repositoryId, pullRequestNumber },
      baseline,
    });
    if (!target.push) return readOf(target.pullRequestNumber);
    const { intentId, branch } = target.push;
    const { sessionId } = due;
    const pushed = await sessionPushOf(db, { sessionId, intentId });
    if (pushed === null) throw new Error(`wait ${due.id} has no push`);
    const stands = pushStands(target.pullRequestNumber, pushed);
    switch (stands.next) {
      case "later":
        return {
          at: "push",
          reading: { kind: "unread", againInMs: WAIT_PUSH_LOOK_EVERY_MS },
        };
      case "end":
        await endLeased(due, "push_cancelled");
        return null;
      case "failed":
        return {
          at: "push",
          reading: {
            kind: "push_failed",
            pushIntentId: intentId,
            facts: {
              ...(target.pullRequestNumber === null
                ? {}
                : { pull_request_number: target.pullRequestNumber }),
              branch,
              push_failure: stands.code,
              failure_shape: pushFailureShape(stands.code),
            },
          },
        };
      case "read":
        return target.pullRequestNumber !== null ||
          (await numbered(due, stands.pullRequestNumber))
          ? readOf(stands.pullRequestNumber)
          : null;
    }
  }

  /** A leased wait as it is to be read, or null when it went no further. */
  async function claimedOf(
    wait: SessionWait,
    leasedUntil: Date,
  ): Promise<DueWait | null> {
    const { sessionId } = wait.place;
    const [session] = await db
      .select()
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    if (session === undefined) return null;
    const armedBy = await armingTurnOf(db, wait);
    const place = await turnRowPlace(
      db,
      (owner, id) => shares.privateChannels(owner, id),
      armedBy.id,
    );
    const claimed = {
      id: wait.id,
      workspaceId: wait.workspaceId,
      agentId: wait.agentId,
      sessionId,
      leasedUntil,
      asker: place?.requesterUserId
        ? {
            userId: place.requesterUserId,
            channelIds: place.channels.map(({ channelId }) => channelId),
          }
        : null,
    };
    const { stands } = await askerStands(db, wait, session, armedBy, parts);
    if (stands === "no") await endLeased(claimed, "asker_gone");
    if (stands !== "yes") return null;
    const look = await lookOf(claimed, wait);
    return look === null ? null : { ...claimed, look };
  }

  return {
    async claimDue({ limit, leaseMs }) {
      const due: DueWait[] = [];
      const { waits, leasedUntil } = await leaseDue(limit, leaseMs);
      for (const wait of waits) {
        try {
          const claimed = await claimedOf(wait, leasedUntil);
          if (claimed !== null) due.push(claimed);
        } catch (error) {
          onError(wait.id, error);
        }
      }
      return due;
    },

    endAskerGone: (due) => endLeased(due, "asker_gone"),

    record: (due, reading) =>
      db.transaction(async (tx) => {
        const wait = await lockLeased(tx, due);
        if (wait === null) return;
        const now = await dbNow(tx);
        const next = async (nextCheckAt: Date | null, baseline?: object) => {
          await tx.execute(sql`
            UPDATE agent_waits
            SET next_check_at = ${nextCheckAt === null ? null : timestamp(nextCheckAt)},
              baseline = ${JSON.stringify(baseline ?? wait.baseline)}::jsonb
            WHERE id = ${wait.id}::uuid`);
        };
        if (reading.kind === "unread") {
          return next(new Date(now.getTime() + reading.againInMs));
        }
        const events = createPostgresInboundEventStore(tx);
        const { open, ended } = await events.ofWait(wait.workspaceId, wait.id);
        const record = async (
          seen: Parameters<typeof inboundDedupeKey>[0],
          facts: Record<string, unknown>,
        ) => {
          const event = await events.record({
            id: randomUUID(),
            workspaceId: wait.workspaceId,
            agentId: wait.agentId,
            source: seen.source,
            kind: wait.target.kind,
            dedupeKey: inboundDedupeKey(seen),
            target: { kind: "wait", id: wait.id },
            originRef: null,
            facts,
            now,
          });
          if (event === null) throw new Error(`wait ${wait.id}: event refused`);
          return event;
        };
        const ignored = reading.kind === "push_failed" ? [] : reading.ignored;
        for (const { reviewId, reason, facts } of ignored) {
          const event = await record(
            {
              source: "github_read",
              armNumber: ended,
              seen: { kind: "pr_review", reviewId },
            },
            facts,
          );
          await events.settle(wait.workspaceId, event.id, {
            state: "dropped",
            reason,
            now,
          });
        }
        if (reading.kind === "not_yet") {
          return next(
            new Date(now.getTime() + reading.againInMs),
            reading.baseline,
          );
        }
        // Held and read again: the same thing is the same event, going on;
        // anything else takes its place.
        const same =
          open !== null && isDeepStrictEqual(open.facts, reading.facts);
        if (open !== null && !same) {
          await events.settle(wait.workspaceId, open.id, {
            state: "dropped",
            reason: "superseded",
            now,
          });
        }
        const armNumber = ended + (open === null ? 0 : 1);
        if (reading.kind === "push_failed") {
          const { pushIntentId, facts } = reading;
          if (!same) {
            await record(
              { source: "werft_push", armNumber, pushIntentId },
              facts,
            );
          }
          return next(null);
        }
        if (!same) {
          await record(
            { source: "github_read", armNumber, seen: reading.seen },
            reading.facts,
          );
        }
        return next(null, reading.baseline);
      }),
  };
}

/** A turn of the outer `w`'s wait that has not ended yet, in its session. */
const wokenTurnUnfinished = sql`EXISTS (
  SELECT 1 FROM turns t WHERE t.session_id = w.session_id
    AND t.requester_auth ->> 'method' = 'wait'
    AND t.requester_auth ->> 'wait_id' = w.id::text
    AND t.status IN (${sqlLiterals(UNFINISHED_TURN_STATUSES)}))`;

/**
 * Whether the session (`s`) cannot take the turn now: it is not active, a
 * person has to act on it first, or its last turn was cut off. A person's
 * input taken back before it ran says nothing: the turn before it does. A
 * woken turn taken back, or a line a stop emptied, is a stop.
 */
const workStopped = sql<boolean>`(s.admission_state <> 'active'
  OR s.takeover_required_at IS NOT NULL OR s.source_deleted_at IS NOT NULL
  OR ${turnAwaitsInput(sql`s.id`)}
  OR coalesce((
    SELECT t.status IN ('interrupted', 'outcome_unknown', 'cancelled')
    FROM turns t WHERE t.session_id = s.id
      AND (t.status <> 'cancelled' OR t.terminal_reason = 'stop_requested'
        OR t.requester_auth ->> 'method' = 'wait')
    ORDER BY t.sequence DESC LIMIT 1), false))`;

const personWroteSinceHeld = sql`EXISTS (
  SELECT 1 FROM ${turns}
  WHERE ${turns.sessionId} = w.session_id AND ${turns.createdAt} > w.held_at
    AND ${personWaitsOnTurn})`;

/**
 * Whether the session has no turn left to end. What is under way does what it
 * can first, and a woken turn in line behind it would start after a stop.
 */
const sessionIdle = (sessionId: SQL) => sql<boolean>`NOT EXISTS (
  SELECT 1 FROM turns t WHERE t.session_id = ${sessionId}
    AND t.status IN (${sqlLiterals(UNFINISHED_TURN_STATUSES)}))`;

/**
 * The waits something is to be done with now. Only candidates: each is
 * judged again under its session's lock. While the agent is paused or the
 * workspace stopped a wait only ends; it is judged once they run again.
 */
async function waitsToJudge(db: Database, now: Date) {
  return rowsOf<{ id: WaitId; workspace_id: WorkspaceId; session_id: string }>(
    await db.execute(sql`
      SELECT w.id, w.workspace_id, w.session_id
      FROM agent_waits w
      JOIN sessions s ON s.id = w.session_id
      JOIN agents a ON a.id = w.agent_id
      WHERE w.state <> 'ended' AND (
        (w.expires_at <= ${timestamp(now)} AND w.state <> 'waking')
        OR s.admission_state IN ('closing', 'closed')
        OR s.source_deleted_at IS NOT NULL
        OR (w.state = 'waking' AND NOT ${wokenTurnUnfinished})
        OR (a.status = 'active' AND NOT ${workspaceStoppedOf(sql`w.workspace_id`)}
          AND ((w.state = 'waiting' AND w.next_check_at IS NULL
              AND (w.author_check_at IS NULL OR w.author_check_at
                <= ${timestamp(authorCheckOverdue(now))})
              AND (${sessionIdle(sql`s.id`)} OR ${workStopped}))
            OR (w.state = 'held' AND CASE w.held_reason
              WHEN 'budget' THEN w.next_check_at <= ${timestamp(now)}
              WHEN 'work_stopped' THEN ${sessionIdle(sql`s.id`)} AND NOT ${workStopped}
              ELSE ${sessionIdle(sql`s.id`)} AND ${personWroteSinceHeld} END))))
      ORDER BY w.created_at, w.id`),
  );
}

/** What was done with a wait: null when nothing was, for now. */
type WaitStep = "woken" | "held" | "ended" | "waiting" | null;

async function queueWokenTurn(
  tx: Database,
  wait: SessionWait,
  { armedBy, root }: { armedBy: typeof turns.$inferSelect; root: PushRoot },
  event: InboundEvent,
): Promise<number> {
  const { sessionId } = wait.place;
  const requesterAuth: RequesterAuth = {
    method: "wait",
    wait_id: wait.id,
    root,
    carried_from: { turn: String(armedBy.sequence), reason: "wait" },
  };
  // The agent's own turn: no person sent it.
  const requester = {
    requesterKind: "agent",
    requesterId: wait.agentId,
    requesterAuth,
  };
  const message = waitTurnInput(
    { ...wait.target, note: wait.note, createdAt: wait.createdAt },
    event,
  );
  const [last] = await tx
    .select({ sequence: max(turns.sequence) })
    .from(turns)
    .where(eq(turns.sessionId, sessionId));
  const sequence = (last?.sequence ?? 0) + 1;
  const [turn] = await tx
    .insert(turns)
    .values({
      sessionId,
      sequence,
      message,
      status: "queued",
      createdAt: sql`clock_timestamp()`,
      actorId: null,
      ...requester,
      ...(await newTurnQueue(tx, { ...requester, sessionId })),
      sources: await newTurnSources(tx, { sessionId, slackMessage: null }),
      textAuthors: [],
    })
    .returning({ id: turns.id });
  if (!turn) throw new Error("Failed to insert the woken turn");
  await enqueueWithin(tx, { sessionId, turnId: turn.id, payload: { message } });
  return sequence;
}

type WokenTurn = { sequence: number; status: TurnStatus; refused: boolean };

/**
 * The turn the wait last woke, or the one that went on with it: a woken turn
 * may arm a wait of its own beside the one that woke it.
 */
async function lastWokenTurn(
  tx: Database,
  wait: SessionWait,
): Promise<WokenTurn | undefined> {
  const [turn] = rowsOf<WokenTurn>(
    await tx.execute(sql`
      SELECT t.sequence, t.status,
        ${budgetRefusedOnTurn(sql`t.session_id`, sql`t.id`)} AS refused
      FROM turns t
      WHERE t.session_id = ${wait.place.sessionId}::uuid
        AND t.requester_auth ->> 'method' = 'wait'
        AND (t.requester_auth ->> 'wait_id' = ${wait.id}
          OR t.sequence = ${wait.place.armedTurnSequence})
      ORDER BY t.sequence DESC LIMIT 1`),
  );
  return turn;
}

/** Whether a woken turn that ended did none of its work, for any reason. */
const didNothing = ({ status, refused }: WokenTurn) =>
  status === "failed" || (status === "completed" && refused);

/**
 * The wait's shapes with what became of the woken turn that armed it:
 * arming it did not finish that turn's work.
 */
async function shapesSinceArmed(
  tx: Database,
  wait: SessionWait,
  shapes: readonly string[],
): Promise<readonly string[]> {
  const turn = await lastWokenTurn(tx, wait);
  if (turn?.sequence !== wait.place.armedTurnSequence) return shapes;
  return nextFailureShapes(shapes, {
    kind: didNothing(turn) ? "turn_failed" : "turn_done",
  });
}

/** Whether the session has work left to end, and whether it was stopped. */
async function workOf(tx: Database, sessionId: string) {
  const [work] = rowsOf<{ idle: boolean; stopped: boolean }>(
    await tx.execute(sql`
      SELECT ${sessionIdle(sql`s.id`)} AS idle, ${workStopped} AS stopped
      FROM sessions s WHERE s.id = ${sessionId}::uuid`),
  );
  if (work === undefined) throw new Error(`session ${sessionId} is not there`);
  return work;
}

/** A wait whose woken turn ended without arming it again. */
async function afterWokenTurn(
  tx: Database,
  wait: SessionWait,
  session: SessionRow,
  shapes: readonly string[],
  parts: WaitWakeParts,
  now: Date,
): Promise<WaitStep> {
  const turn = await lastWokenTurn(tx, wait);
  if (turn === undefined) throw new Error(`wait ${wait.id} has no woken turn`);
  switch (turn.status) {
    case "completed":
    case "failed": {
      if (!didNothing(turn)) {
        await endWait(tx, wait, "done", parts, now);
        return "ended";
      }
      // Read and judged again at once: the agent's budget holds the wait
      // there, and a third turn that did nothing stops it.
      await moveWait(tx, wait.workspaceId, wait.id, {
        to: "waiting",
        nextCheckAt: now,
        failureShapes: nextFailureShapes(shapes, { kind: "turn_failed" }),
      });
      return "waiting";
    }
    case "interrupted":
    case "cancelled":
    case "outcome_unknown": {
      const armedBy = await armingTurnOf(tx, wait);
      const { stands } = await askerStands(tx, wait, session, armedBy, parts);
      if (stands === "no") {
        await endWait(tx, wait, "asker_gone", parts, now);
        return "ended";
      }
      // Work still in line goes on after the stop: how that ends says whether
      // the session stopped.
      const { idle, stopped } = await workOf(tx, session.id);
      if (!stopped) {
        if (!idle) return null;
        await moveWait(tx, wait.workspaceId, wait.id, {
          to: "waiting",
          nextCheckAt: now,
        });
        return "waiting";
      }
      await moveWait(tx, wait.workspaceId, wait.id, {
        to: "held",
        reason: "work_stopped",
        now,
        nextCheckAt: null,
      });
      await tellStopped(
        tx,
        wait,
        { is: "held", reason: "work_stopped" },
        parts,
        now,
      );
      return "held";
    }
    default:
      return null;
  }
}

async function nextBudgetCheck(
  tx: Database,
  wait: SessionWait,
  now: Date,
): Promise<Date> {
  const [month] = rowsOf<{ starts_at: Date | string }>(
    await tx.execute(sql`
      SELECT next_month.starts_at
      FROM ${budgetNextMonthStart(timestamp(now))} AS next_month`),
  );
  if (month === undefined) throw new Error("the next budget month is unread");
  return budgetHeldNextCheckAt({
    nextBudgetMonthAt: new Date(month.starts_at),
    expiresAt: wait.expiresAt,
  });
}

const authorCheckOverdue = (now: Date) =>
  new Date(now.getTime() - WAIT_AUTHOR_CHECK_OVERDUE_MS);

/**
 * Leaves a wait that only writers Slack said nothing of keep from going on
 * to the role that may ask Slack again (`WaitAuthorStore`). False when anyone
 * else keeps it, or the asking is over.
 */
async function askAuthorsAgain(
  tx: Database,
  wait: SessionWait,
  root: PushRoot,
  now: Date,
): Promise<boolean> {
  if (wait.authorCheckAt !== null) {
    return wait.authorCheckAt > authorCheckOverdue(now);
  }
  const { sessionId } = wait.place;
  if (
    wait.authorChecks >= WAIT_AUTHOR_CHECKS ||
    (await carryingOnNeedsPerson(
      tx,
      { sessionId, root },
      "unconfirmed_writers",
    ))
  ) {
    return false;
  }
  await tx.execute(sql`
    UPDATE agent_waits SET author_check_at = ${timestamp(now)}
    WHERE id = ${wait.id}::uuid`);
  return true;
}

/** A held wait whose reason may have passed: back to waiting, read anew. */
async function resumeHeld(
  tx: Database,
  wait: SessionWait,
  parts: WaitWakeParts,
  now: Date,
): Promise<WaitStep> {
  if (wait.heldReason === "budget") {
    const verdict = budgetHeldVerdict({
      now,
      expiresAt: wait.expiresAt,
      budgetTakesAgentWork: budgetTakesAgentWork(
        await parts.budgetOf(tx, wait.workspaceId, wait.agentId),
      ),
    });
    if (verdict.outcome === "stay_held") {
      await tx.execute(sql`
        UPDATE agent_waits
        SET next_check_at = ${timestamp(await nextBudgetCheck(tx, wait, now))}
        WHERE id = ${wait.id}::uuid`);
      return null;
    }
    const armedBy = requesterRootOf(await armingTurnOf(tx, wait));
    const { root } = await askerNow(tx, wait.workspaceId, armedBy, parts);
    const { sessionId } = wait.place;
    if (
      wait.heldAt !== null &&
      !(await carryingOnNeedsPerson(tx, { sessionId, root }))
    ) {
      const resumed = { is: "resumed", heldAt: wait.heldAt, now } as const;
      await parts.tell(tx, wait, resumed, now);
    }
  }
  await moveWait(tx, wait.workspaceId, wait.id, {
    to: "waiting",
    nextCheckAt: now,
  });
  return "waiting";
}

/** A wait whose thing happened: wakes its session's agent, or says why not. */
async function judgeHappened(
  tx: Database,
  wait: SessionWait,
  session: SessionRow,
  parts: WaitWakeParts,
  shapes: readonly string[],
  now: Date,
): Promise<WaitStep> {
  const { workspaceId, agentId, id } = wait;
  const events = createPostgresInboundEventStore(tx);
  const { open: event } = await events.ofWait(workspaceId, id);
  if (event === null) throw new Error(`wait ${id} has no event to judge`);
  const facts = await workOf(tx, session.id);
  // The turn before it may do this one's work too: judged once it ended.
  if (!(facts.idle || facts.stopped)) return null;
  const armedBy = await armingTurnOf(tx, wait);
  const asker = await askerStands(tx, wait, session, armedBy, parts);
  if (asker.stands === "agent_paused") return null;
  const counted = await shapesSinceArmed(tx, wait, shapes);
  const seen = nextFailureShapes(
    counted,
    outcomeSeenIn(event.kind, event.facts),
  );
  const { sessionId } = wait.place;
  const place =
    asker.stands === "no"
      ? "asker_gone"
      : (await carryingOnNeedsPerson(tx, { sessionId, root: asker.root }))
        ? "needs_person"
        : facts.stopped
          ? "work_stopped"
          : "open";
  if (
    place === "needs_person" &&
    (await askAuthorsAgain(tx, wait, asker.root, now))
  ) {
    return null;
  }
  const verdict = wakeVerdict({
    now,
    expiresAt: wait.expiresAt,
    place,
    budgetTakesAgentWork: budgetTakesAgentWork(
      await parts.budgetOf(tx, workspaceId, agentId),
    ),
    failureShapes: seen,
    turnsFailed: wokenTurnsFailed(counted),
  });
  switch (verdict.outcome) {
    case "end": {
      const reason = place === "needs_person" ? place : "asker_gone";
      await endWait(tx, wait, reason, parts, now);
      return "ended";
    }
    case "hold": {
      // The event stays received, to be judged again with the shape it has.
      await moveWait(tx, workspaceId, id, {
        to: "held",
        reason: verdict.reason,
        now,
        nextCheckAt:
          verdict.reason === "budget"
            ? await nextBudgetCheck(tx, wait, now)
            : null,
        failureShapes: shapes,
      });
      await tellStopped(
        tx,
        wait,
        {
          is: "held",
          reason: verdict.reason,
          ...(verdict.reason === "same_failure"
            ? { cause: await refusedCause(tx, wait, now) }
            : {}),
        },
        parts,
        now,
      );
      return "held";
    }
    case "wake": {
      // No call nobody asked for goes there: the wait goes on with this same
      // event once the refusal is over, or ends on its date.
      if (await callRefusedNow(tx, wait.place.sessionId)) return null;
      const sequence = await queueWokenTurn(
        tx,
        wait,
        { armedBy, root: asker.root },
        event,
      );
      await events.settle(workspaceId, event.id, {
        state: "delivered",
        turn: { sessionId: wait.place.sessionId, sequence },
        now,
      });
      await moveWait(tx, workspaceId, id, {
        to: "waking",
        now,
        failureShapes: seen,
      });
      return "woken";
    }
  }
}

/** Judges one wait and does what it says, in one transaction. */
function judgeWait(
  db: Database,
  parts: WaitWakeParts,
  candidate: { id: WaitId; workspace_id: WorkspaceId; session_id: string },
): Promise<WaitStep> {
  return transactionWithBindingRetry(db, async (tx) => {
    // The workspace before the session, as its emergency stop locks them.
    const workspaceStopped = await workspaceStopHolds(
      tx,
      candidate.workspace_id,
      "share",
    );
    const [session] = await tx
      .select()
      .from(sessions)
      .where(eq(sessions.id, candidate.session_id))
      .for("update");
    if (session === undefined) return null;
    const wait = await lockOpenWait(tx, candidate.workspace_id, candidate.id);
    if (wait === null) return null;
    const now = await dbNow(tx);
    // Stopped for good, and its thread told so by the stop itself.
    if (session.sourceDeletedAt !== null) {
      await endWait(tx, wait, "place_gone", parts, now);
      return "ended";
    }
    if (wait.state !== "waking" && waitExpired(now, wait.expiresAt)) {
      await endWait(tx, wait, "expired", parts, now);
      return "ended";
    }
    if (sessionWorkClosed(session.admissionState)) {
      await endWait(tx, wait, "place_gone", parts, now);
      return "ended";
    }
    const [written] = await tx
      .select({ id: turns.id })
      .from(turns)
      .where(
        and(
          eq(turns.sessionId, session.id),
          gt(turns.createdAt, wait.wokenAt ?? wait.createdAt),
          personWaitsOnTurn,
        ),
      )
      .limit(1);
    // A person writing starts the count of failures over.
    const shapes = written === undefined ? wait.failureShapes : [];
    if (wait.state === "waking") {
      return afterWokenTurn(tx, wait, session, shapes, parts, now);
    }
    if (workspaceStopped || !(await agentActive(tx, wait.agentId))) return null;
    // Hidden by the cleanup: what happened stays until it is restored.
    if (await sessionCleanedUpAt(tx, session.ownerId, session.id)) return null;
    if (wait.state === "held") return resumeHeld(tx, wait, parts, now);
    if (wait.nextCheckAt !== null) return null;
    return judgeHappened(tx, wait, session, parts, shapes, now);
  });
}

export type WaitWakesApplied = Record<NonNullable<WaitStep>, number> & {
  failed: number;
};

/**
 * One pass over the waits armed in sessions: wakes each whose thing
 * happened, holds or ends those that may not go on, and settles those whose
 * woken turn ended. Two passes at once stand up one turn: a wait is judged
 * under its session's lock and its own. One that fails leaves the rest.
 */
export async function runWaitWakes(
  db: Database,
  parts: WaitWakeParts,
  onError: (waitId: WaitId, error: unknown) => void,
): Promise<WaitWakesApplied> {
  const applied = { woken: 0, held: 0, ended: 0, waiting: 0, failed: 0 };
  for (const candidate of await waitsToJudge(db, await dbNow(db))) {
    try {
      const step = await judgeWait(db, parts, candidate);
      if (step !== null) applied[step] += 1;
    } catch (error) {
      applied.failed += 1;
      onError(candidate.id, error);
    }
  }
  return applied;
}

/**
 * Has the agent's waits held for its budget judged now, not when the next
 * budget month starts: in the transaction that set a budget which takes the
 * agent's work again.
 */
export async function recheckBudgetHeldWaits(
  tx: Database,
  workspaceId: string,
  agentId: string,
): Promise<void> {
  await tx.execute(sql`
    UPDATE agent_waits SET next_check_at = clock_timestamp()
    WHERE workspace_id = ${workspaceId}::uuid AND agent_id = ${agentId}::uuid
      AND state = 'held' AND held_reason = 'budget'`);
}

/**
 * The last end date among a session's short waits still waiting, so its
 * worker can stay for them; null when it has none.
 */
export async function shortWaitUntil(
  db: Database,
  sessionId: string,
): Promise<Date | null> {
  const short = WAIT_TARGET_KIND_VALUES.filter(
    (kind) => waitLength(kind) === "short",
  );
  const [row] = rowsOf<{ until: Date | string | null }>(
    await db.execute(sql`
      SELECT max(expires_at) AS until FROM agent_waits
      WHERE session_id = ${sessionId}::uuid AND state = 'waiting'
        AND target_kind IN (${sqlLiterals(short)})`),
  );
  return row?.until ? new Date(row.until) : null;
}

/**
 * Whether session `s` has a wait open: its work goes on once the wait does,
 * so a merged pull request does not close it before.
 */
export const sessionHasOpenWait = (session: "s"): SQL<boolean> =>
  sql<boolean>`EXISTS (
    SELECT 1 FROM agent_waits w
    WHERE w.session_id = ${sql.raw(session)}.id AND w.state <> 'ended'
      AND w.expires_at > now())`;
