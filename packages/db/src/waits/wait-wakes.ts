import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type {
  InboundDropReason,
  PushRoot,
  RequesterAuth,
  TurnStatus,
  WaitEndReason,
  WaitHeldCause,
  WaitHeldReason,
  WaitId,
  WaitNotice,
  WorkspaceId,
} from "@werft-ai/contracts";
import {
  budgetExceeded,
  budgetHeldNextCheckAt,
  budgetHeldVerdict,
  budgetTakesAgentWork,
  type DueWait,
  followedTurnInput,
  hasReview,
  type InboundEvent,
  inboundDedupeKey,
  nextFailureShapes,
  outcomeSeenIn,
  PUSH_FAILED_SHAPE,
  type SessionBudget,
  sessionWorkClosed,
  WAIT_AUTHOR_CHECK_OVERDUE_MS,
  WAIT_AUTHOR_CHECKS,
  type WaitReadStore,
  type WaitRefusal,
  type WaitSubject,
  waitExpired,
  waitTurnInput,
  wakeVerdict,
  wokenTurnsFailed,
} from "@werft-ai/platform";
import { and, eq, gt, inArray, max, type SQL, sql } from "drizzle-orm";
import {
  createPostgresSessionShareStore,
  turnRowPlace,
  workspaceStopHolds,
  workspaceStoppedOf,
} from "../access-control/index.ts";
import { transactionWithBindingRetry } from "../control-shared.ts";
import { newTurnSources } from "../conversations/index.ts";
import { dbNow } from "../db-clock.ts";
import { createPostgresInboundEventStore } from "../inbound/index.ts";
import { budgetNextMonthStart } from "../limits/index.ts";
import type { Database } from "../queries.ts";
import {
  agents,
  budgetLimits,
  installationConfig,
  sessions,
  turns,
} from "../schema.ts";
import {
  type AskerKindParticipation,
  askerNow,
  type CutTurnRequesterParticipation,
  carryingOnNeedsPerson,
  enqueueWithin,
  heldWithTurn,
  leftUnknown,
  newTurnQueue,
  personWaitsOnTurn,
  requesterRootOf,
  requesterStands,
  sessionCleanedUpAt,
  takesSetAside,
  timeWaitsForWord,
  turnAwaitsInput,
  turnCallerRefusal,
  turnStopsWait,
  withinBudget,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  endFollowed,
  followedLookOf,
  followedStands,
  followedUnread,
  recordFollowed,
} from "./followed-waits.ts";
import {
  heldCauseOf,
  type WokenTurnCause,
  wokenTurnCause,
} from "./held-cause.ts";
import { nextCallRefused } from "./next-call.ts";
import {
  heldByStop,
  mayGoOnAfterStop,
  sessionGoneOnSinceStop,
} from "./stop-holds.ts";
import { followLeftOver, type WaitArmParts } from "./wait-arm.ts";
import {
  dropOpenEvent,
  isSessionWait,
  isTopicWait,
  isUnasked,
  moveWait,
  nextLookColumns,
  ofNoPerson,
  pullRequestOf,
  recordOf,
  type SessionWait,
  seenOf,
  type TopicWait,
  timestamp,
  type WaitNotices,
  type WaitRow,
} from "./wait-store.ts";
import {
  sessionIdle,
  wokenSessionTurns,
  wokenTurnUnfinished,
} from "./woken-session-turns.ts";

// What reads the waits on pull requests, and wakes those armed in sessions. A
// wait read as happened is `waiting` with an event `received` and nothing more
// to check (next_check_at null) until a pass judges it: the reconciler's, or
// the Slack role's for one armed in a conversation (topic-wakes.ts).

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
type PlacedWait = SessionWait | TopicWait;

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

/**
 * Whose request a wake carries on: the arming turn's, or that of the person
 * who armed the wait again after a restart.
 */
const rootOfWait = (
  wait: SessionWait,
  armedBy: Parameters<typeof requesterRootOf>[0],
): PushRoot => wait.askerRoot ?? requesterRootOf(armedBy);

/** That person's user id, from the place of the arming turn. */
const askerUserIdOf = (
  wait: SessionWait,
  place: Awaited<ReturnType<typeof turnRowPlace>>,
): string | null =>
  wait.askerRoot === null
    ? (place?.requesterUserId ?? null)
    : wait.askerRoot.requester_id;

async function agentActive(tx: Database, agentId: string): Promise<boolean> {
  const [agent] = await tx
    .select({ status: agents.status })
    .from(agents)
    .where(eq(agents.id, agentId));
  return agent?.status === "active";
}

/**
 * Whether the person who asked could have the agent carry on now: the root
 * of the wait (`rootOfWait`), as a cut-off turn's requester is judged,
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
    rootOfWait(wait, armedBy),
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
    askerUserIdOf(wait, place),
  );
  return { stands: refused === null ? "yes" : "no", root };
}

/** Locks the wait while it is open; null when it has ended or is not there. */
export async function lockOpenWait(
  tx: Database,
  workspaceId: WorkspaceId,
  id: WaitId,
): Promise<PlacedWait | null> {
  const [row] = rowsOf<WaitRow>(
    await tx.execute(sql`
      SELECT * FROM agent_waits
      WHERE workspace_id = ${workspaceId}::uuid AND id = ${id}::uuid
        AND state <> 'ended'
      FOR UPDATE`),
  );
  const wait = row === undefined ? null : recordOf(row);
  return wait !== null && (isSessionWait(wait) || isTopicWait(wait))
    ? wait
    : null;
}

const EVENT_DROPPED_AT_END: Readonly<
  Record<
    Exclude<
      WaitEndReason,
      "done" | "restarted" | "cancelled_by_person" | "cancelled_by_agent"
    >,
    InboundDropReason
  >
> = {
  expired: "expired",
  push_cancelled: "target_ended",
  place_gone: "target_ended",
  channel_shared: "target_ended",
  repository_gone: "target_ended",
  asker_gone: "asker_gone",
  needs_person: "needs_person",
};

/**
 * Tells the person who asked that the wait goes no further for now. Of a time
 * that waits for their words nothing is said: its row says how it stands.
 */
async function tellStopped(
  tx: Database,
  wait: PlacedWait,
  notice: WaitNotice,
  parts: Pick<WaitWakeParts, "tell">,
  now: Date,
): Promise<void> {
  if (isSessionWait(wait) && (await waitsForWords(tx, wait))) return;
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

/** What the line of an expired wait says of it, as it stood till then. */
async function expiredNotice(
  tx: Database,
  wait: PlacedWait,
): Promise<WaitNotice> {
  const { state, heldReason, heldAt } = wait;
  if (
    state === "held" &&
    heldAt !== null &&
    (heldReason === "budget" || heldReason === "session_limit")
  ) {
    return { is: "expired", while: heldReason, heldAt };
  }
  // Something it has not carried on from leaves it nothing more to check.
  const waiting = wait.state === "waiting" && wait.nextCheckAt !== null;
  if (!waiting) {
    const refused =
      wait.state === "waiting" &&
      isSessionWait(wait) &&
      (await callRefusedNow(tx, wait.place.sessionId));
    return { is: "expired", while: refused ? "connection" : "unfinished" };
  }
  const pullRequest = pullRequestOf(wait.target);
  const opened =
    pullRequest === null ||
    pullRequest.pullRequestNumber !== null ||
    pullRequest.commitSha != null;
  return { is: "expired", while: opened ? "waiting" : "not_opened" };
}

/**
 * Ends the wait, and with it the event it had not carried on from. One done
 * is told by its last turn's reply, one whose push was cancelled by the line
 * the push has of its own, and one whose session closed, that rests on a
 * deleted post or in a channel the agent is out of, or whose end date passed
 * while an emergency stop held it or no person had asked for it, by no one.
 */
export async function endWait(
  tx: Database,
  wait: PlacedWait,
  reason: keyof typeof EVENT_DROPPED_AT_END | "done",
  parts: Pick<WaitWakeParts, "tell">,
  now: Date,
): Promise<void> {
  await moveWait(tx, wait.workspaceId, wait.id, { to: "ended", reason, now });
  if (reason === "expired" && !heldByStop(wait)) {
    const notice = await expiredNotice(tx, wait);
    // No person asked for it and nothing was left undone: its line says so.
    const quiet =
      isUnasked(wait) && notice.is === "expired" && notice.while === "waiting";
    if (!quiet) await tellStopped(tx, wait, notice, parts, now);
  }
  if (
    reason === "asker_gone" ||
    reason === "channel_shared" ||
    reason === "repository_gone"
  ) {
    await tellStopped(tx, wait, { is: reason }, parts, now);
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

type Leased = Pick<DueWait, "id" | "workspaceId" | "leasedUntil"> & {
  sessionId: SessionWait["place"]["sessionId"];
};

export function createPostgresWaitReadStore(
  db: Database,
  parts: WaitWakeParts & WaitArmParts,
  /** One wait or session that failed: the others due with it go on. */
  onError: (id: string, error: unknown) => void,
  /** Without it, what happened waits for the reconciler's pass to judge it. */
  sessionBudget?: () => Promise<SessionBudget>,
): WaitReadStore {
  const shares = createPostgresSessionShareStore(db);

  async function leaseDue(
    limit: number,
    leaseMs: number,
  ): Promise<{ waits: PlacedWait[]; leasedUntil: Date }> {
    return db.transaction(async (tx) => {
      const now = await dbNow(tx);
      const leasedUntil = new Date(now.getTime() + leaseMs);
      const due = rowsOf<{ id: string }>(
        await tx.execute(sql`
          SELECT w.id FROM agent_waits w
          JOIN LATERAL (
            SELECT row_number() OVER (PARTITION BY due.agent_id
              ORDER BY coalesce(due.due_check_at, due.next_check_at)) AS turn, due.id
            FROM agent_waits due JOIN agents a ON a.id = due.agent_id
            WHERE due.state = 'waiting'
              AND (due.next_check_at <= ${timestamp(now)}
                OR (due.due_at IS NOT NULL AND due.next_check_at IS NOT NULL
                  AND due.due_check_at <= ${timestamp(now)}))
              -- A reply is no reading of GitHub's (topic-wakes.ts).
              AND (due.target_kind <> 'slack_reply' OR due.due_at IS NOT NULL)
              AND due.expires_at > ${timestamp(now)}
              AND a.status = 'active'
              AND NOT ${workspaceStoppedOf(sql`due.workspace_id`)}
          ) in_line ON in_line.id = w.id
          -- One of each agent's before the second of any: no agent's many
          -- keep another's waiting. Seen again once locked, as it may be
          -- another reader's by then.
          WHERE w.state = 'waiting' AND coalesce(w.due_check_at, w.next_check_at)
            <= ${timestamp(now)}
          ORDER BY in_line.turn, coalesce(w.due_check_at, w.next_check_at)
          LIMIT ${limit}
          FOR UPDATE OF w SKIP LOCKED`),
      );
      if (due.length === 0) return { waits: [], leasedUntil };
      const leased = rowsOf<WaitRow>(
        await tx.execute(sql`
          UPDATE agent_waits SET ${nextLookColumns(leasedUntil)}
          WHERE id IN (${sql.join(
            due.map(({ id }) => sql`${id}::uuid`),
            sql`, `,
          )})
          RETURNING *`),
      );
      return {
        waits: leased
          .map(recordOf)
          .filter((wait) => isSessionWait(wait) || isTopicWait(wait)),
        leasedUntil,
      };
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
    due: Omit<Leased, "sessionId">,
  ): Promise<PlacedWait | null> {
    const wait = await lockOpenWait(tx, due.workspaceId, due.id);
    return wait?.state === "waiting" &&
      wait.nextCheckAt?.getTime() === due.leasedUntil.getTime()
      ? wait
      : null;
  }

  const endAskerGone = (due: Leased) =>
    db.transaction(async (tx) => {
      // What it tells the thread holds the session too.
      await lockSession(tx, due.sessionId);
      const wait = await lockLeased(tx, due);
      if (wait === null) return;
      await endWait(tx, wait, "asker_gone", parts, await dbNow(tx));
    });

  /** What to read of the wait now. */
  async function lookOf(wait: SessionWait): Promise<DueWait["look"]> {
    const { target, baseline } = wait;
    if (target.kind === "time") {
      return { at: "time", reading: { kind: "due", dueAt: target.dueAt } };
    }
    const { kind, repositoryId } = target;
    const followed = await followedLookOf(db, wait);
    const readAt = (subject: WaitSubject) => ({
      at: "github" as const,
      target: { kind, repositoryId, ...subject },
      baseline,
      followed,
    });
    if (target.commitSha) return readAt({ commitSha: target.commitSha });
    if (target.pullRequestNumber !== null) {
      return readAt({ pullRequestNumber: target.pullRequestNumber });
    }
    // An earlier version's, whose push the update ended.
    return {
      at: "push",
      reading: {
        kind: "push_failed",
        waitId: wait.id,
        facts: {
          branch: target.branch,
          push_failure: "server_updated",
          failure_shape: PUSH_FAILED_SHAPE,
        },
      },
    };
  }

  /** A leased wait as it is to be read, or null when it went no further. */
  async function claimedOf(
    wait: PlacedWait,
    leasedUntil: Date,
  ): Promise<DueWait | null> {
    if (!isSessionWait(wait)) {
      const { target } = wait;
      if (target.kind === "slack_reply" || target.pullRequestNumber === null) {
        throw new Error(`wait ${wait.id} of a thread has no number`);
      }
      const { kind, repositoryId, pullRequestNumber } = target;
      // The person and the channel are judged where it wakes, in the Slack
      // role: what is read here goes nowhere else.
      return {
        id: wait.id,
        workspaceId: wait.workspaceId,
        agentId: wait.agentId,
        sessionId: null,
        leasedUntil,
        asker: null,
        look: {
          at: "github",
          target: { kind, repositoryId, pullRequestNumber },
          baseline: wait.baseline,
          followed: null,
        },
      };
    }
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
    const userId = askerUserIdOf(wait, place);
    const claimed = {
      id: wait.id,
      workspaceId: wait.workspaceId,
      agentId: wait.agentId,
      sessionId,
      leasedUntil,
      asker:
        place && userId
          ? {
              userId,
              // Not its code channel: the thread it left is still heard.
              channelIds: place.channels.flatMap((channel) =>
                channel.openedFromChannelId === undefined
                  ? [channel.channelId]
                  : [],
              ),
            }
          : null,
    };
    const { stands } = await askerStands(db, wait, session, armedBy, parts);
    if (stands === "no") await endAskerGone(claimed);
    if (stands !== "yes") return null;
    return { ...claimed, look: await lookOf(wait) };
  }

  return {
    armLeftOver: () => followLeftOver(db, parts, onError),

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

    async endAskerGone({ sessionId, ...due }) {
      if (sessionId === null) throw new Error("no channel was asked of it");
      await endAskerGone({ ...due, sessionId });
    },

    async record(due, reading) {
      let happened = false;
      await db.transaction(async (tx) => {
        // What it may tell the thread holds the session too.
        if (due.sessionId !== null) await lockSession(tx, due.sessionId);
        const wait = await lockLeased(tx, due);
        if (wait === null) return;
        const now = await dbNow(tx);
        const next = async (nextCheckAt: Date | null, baseline?: object) => {
          happened = nextCheckAt === null;
          await tx.execute(sql`
            UPDATE agent_waits
            SET ${nextLookColumns(nextCheckAt)},
              baseline = ${JSON.stringify(baseline ?? wait.baseline)}::jsonb
            WHERE id = ${wait.id}::uuid`);
        };
        if (reading.kind === "unread") {
          if (isSessionWait(wait)) await followedUnread(tx, wait);
          return next(new Date(now.getTime() + reading.againInMs));
        }
        if (reading.kind === "followed") {
          if (!isSessionWait(wait)) throw new Error("no session follows it");
          const kept = await recordFollowed(tx, wait, reading, parts.tell, now);
          return kept.is === "elsewhere"
            ? endWait(tx, wait, "place_gone", parts, now)
            : next(kept.nextCheckAt, kept.baseline);
        }
        if (reading.kind === "refused") {
          return endWait(tx, wait, "repository_gone", parts, now);
        }
        if (reading.kind === "over") {
          const { workspaceId, id } = wait;
          await dropOpenEvent(tx, workspaceId, id, "target_ended", now);
          if (isSessionWait(wait)) {
            await endFollowed(tx, wait, reading.merged === true, now);
          }
          return endWait(tx, wait, "done", parts, now);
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
        if (reading.kind === "due") {
          const { dueAt } = reading;
          // Held and let go on: the same time is the same event, going on.
          if (open === null) {
            await record(
              { source: "werft_clock", armNumber: ended, dueAt },
              { due_at: dueAt.toISOString() },
            );
          }
          return next(null);
        }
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
          const { waitId, facts } = reading;
          if (!same) {
            await record({ source: "werft_push", armNumber, waitId }, facts);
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
      });
      if (!happened || due.sessionId === null || !sessionBudget) return;
      await judgeWait(db, await sessionBudget(), parts, {
        id: due.id,
        workspace_id: due.workspaceId,
        session_id: due.sessionId,
      });
    },
  };
}

/**
 * Whether the session (`s`) cannot take the turn of the wait now: it is not
 * active, a person has to act on it first, or its last turn was cut off or
 * taken back in a way that stops the wait (`turnStopsWait`). One that rests
 * takes it, to be set aside for the word that ends that. One that does
 * not says nothing: the turn before it does. What a restart stopped is no
 * stop: a person asked for the session to go on without it. Nor is a turn
 * of unknown outcome it went on from its last save without. A stop of the
 * turn that armed the wait, and of nothing else, holds it though others go on.
 * One for a time that waits for a person's words is no such: it starts nothing,
 * and goes with those. Reads `time_rule` (`timeRule`). Read when asked, as what
 * follows.
 */
const workStopped = (
  db: Database,
  waitId: SQL,
) => sql<boolean>`(NOT time_rule.waits AND (
  (NOT time_rule.timed AND EXISTS (
    SELECT 1 FROM agent_waits aw WHERE aw.id = ${waitId}
    AND ${heldWithTurn(db, sql`s.id`, sql`aw.armed_turn_sequence`)}))
  OR s.takeover_required_at IS NOT NULL OR s.source_deleted_at IS NOT NULL
  OR (NOT ${takesAside()} AND (s.admission_state <> 'active'
  OR ${turnAwaitsInput(sql`s.id`)}
  OR coalesce((
    SELECT t.status IN ('interrupted', 'cancelled')
      OR (t.status = 'outcome_unknown' AND NOT ${leftUnknown("t")})
    FROM turns t WHERE t.session_id = s.id
      AND (s.context_restart_requested_at IS NULL
        OR t.created_at > s.context_restart_requested_at)
      AND ${turnStopsWait(waitId)}
    ORDER BY t.sequence DESC LIMIT 1), false)))))`;

// Read when asked: `surface` may load this module before `sessions` is.
const personWroteSinceHeld = () => sql`EXISTS (
  SELECT 1 FROM ${turns}
  WHERE ${turns.sessionId} = w.session_id AND ${turns.createdAt} > w.held_at
    AND ${personWaitsOnTurn})`;

/**
 * What a statement about the wait reads as `time_rule`: whether it is for a
 * time, and whether it then waits for a person's words, looked at where `asked`
 * holds. Kept apart (`OFFSET 0`), so the rule is planned and read once.
 */
const timeRule = (db: Database, waitId: SQL, asked: SQL) => sql`LATERAL (
  SELECT tw.due_at IS NOT NULL AS timed, tw.due_at IS NOT NULL AND ${asked}
    AND ${timeWaitsForWord(db, sql`tw.id`)} AS waits
  FROM agent_waits tw WHERE tw.id = ${waitId} OFFSET 0) time_rule`;

/** The same of a wait known to be for anything else. */
const NO_TIME = sql`(SELECT false AS timed, false AS waits) time_rule`;

/**
 * Whether the turn of the wait would be set aside in session `s`, for the words
 * it goes with: one for a time by its own rule, any other as the session rests.
 */
const takesAside = () => sql<boolean>`(CASE WHEN time_rule.timed
  THEN time_rule.waits ELSE ${takesSetAside("s")} END)`;

/** Whether the session `s` takes the wait's turn now: none runs before it. */
const takesWokenTurn = () =>
  sql<boolean>`(${sessionIdle(sql`s.id`)} OR ${takesAside()})`;

const sessionWithinLimit = (budget: SessionBudget) => sql`EXISTS (
  SELECT 1 FROM ${sessions} WHERE ${sessions.id} = w.session_id
    AND ${withinBudget(budget)})`;

/**
 * Whether the limit that holds `w` was raised for it. A call can be refused
 * for what it would cost while the session is still within its limit, so one
 * within it goes on only where the limit was saved since the refused turn was
 * woken: once for each save, or a refusal would wake it over and over.
 */
const sessionLimitLifted = (budget: SessionBudget) => sql`(
  ${sessionWithinLimit(budget)} AND (w.woken_at IS NULL OR EXISTS (
    SELECT 1 FROM ${installationConfig}
    WHERE ${inArray(installationConfig.key, [
      "session_cost_limit_usd",
      "session_token_limit",
    ])} AND ${installationConfig.updatedAt} > w.woken_at)))`;

/**
 * The waits something is to be done with now. Only candidates: each is
 * judged again under its session's lock. While the agent is paused or the
 * workspace stopped a wait only ends; it is judged once they run again.
 */
async function waitsToJudge(
  db: Database,
  sessionBudget: SessionBudget,
  now: Date,
) {
  return rowsOf<{ id: WaitId; workspace_id: WorkspaceId; session_id: string }>(
    await db.execute(sql`
      SELECT w.id, w.workspace_id, w.session_id
      FROM agent_waits w
      JOIN sessions s ON s.id = w.session_id
      JOIN agents a ON a.id = w.agent_id
      CROSS JOIN ${timeRule(db, sql`w.id`, sql`(w.next_check_at IS NULL OR w.state = 'held')`)}
      WHERE w.state <> 'ended' AND (
        (w.expires_at <= ${timestamp(now)} AND w.state <> 'waking')
        OR s.admission_state IN ('closing', 'closed')
        OR s.source_deleted_at IS NOT NULL
        OR (w.state = 'waking' AND NOT ${wokenTurnUnfinished()})
        OR (a.status = 'active' AND NOT ${workspaceStoppedOf(sql`w.workspace_id`)}
          AND ((w.state = 'waiting' AND w.next_check_at IS NULL
              AND (w.author_check_at IS NULL OR w.author_check_at
                <= ${timestamp(authorCheckOverdue(now))})
              AND (${takesWokenTurn()} OR${workStopped(db, sql`w.id`)}
                OR NOT ${sessionWithinLimit(sessionBudget)}))
            OR (w.state = 'held' AND CASE w.held_reason
              WHEN 'budget' THEN w.next_check_at <= ${timestamp(now)}
              WHEN 'session_limit' THEN ${sessionLimitLifted(sessionBudget)}
              WHEN 'work_stopped' THEN ${takesWokenTurn()} AND NOT ${workStopped(db, sql`w.id`)}
              WHEN 'emergency_stopped' THEN ${sessionIdle(sql`s.id`)}
                AND NOT ${workStopped(db, sql`w.id`)} AND ${sessionGoneOnSinceStop()}
              ELSE ${sessionIdle(sql`s.id`)} AND ${personWroteSinceHeld()} END))))
      ORDER BY w.created_at, w.id`),
  );
}

/** What was done with a wait: null when nothing was, for now. */
type WaitStep = "woken" | "held" | "ended" | "waiting" | null;

async function queueWokenTurn(
  tx: Database,
  wait: SessionWait,
  { armedBy, root }: { armedBy: typeof turns.$inferSelect; root: PushRoot },
  events: readonly InboundEvent[],
): Promise<number> {
  const { sessionId } = wait.place;
  const requesterAuth: RequesterAuth = {
    method: "wait",
    wait_id: wait.id,
    root,
    // What a person asked of the reviews asks for nothing else.
    ...(ofNoPerson(wait) || (wait.followsReviews && !hasReview(events))
      ? { unasked: true as const }
      : {}),
    carried_from: { turn: String(armedBy.sequence), reason: "wait" },
  };
  // The agent's own turn: no person sent it.
  const requester = {
    requesterKind: "agent",
    requesterId: wait.agentId,
    requesterAuth,
  };
  const [event] = events;
  if (event === undefined) throw new Error(`wait ${wait.id} has no event`);
  const repositoryId = pullRequestOf(wait.target)?.repositoryId ?? null;
  const message =
    wait.followsReviews && repositoryId !== null
      ? followedTurnInput({ ...wait, repositoryId }, events)
      : waitTurnInput({ ...wait, repositoryId }, event);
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

type WokenTurn = {
  sequence: number;
  status: TurnStatus;
  /** Why it did none of its work; null for one that worked. */
  cause: WokenTurnCause | null;
  /** Whether it is a person's, that took along what woke none. */
  taken_along: boolean;
  createdAt: Date;
};

/**
 * The turn the wait last woke, or the one that went on with it: a woken turn
 * may arm a wait of its own beside the one that woke it. The turn that armed
 * one a person armed again after a restart is no part of it.
 */
async function lastWokenTurn(
  tx: Database,
  wait: SessionWait,
): Promise<WokenTurn | undefined> {
  const [turn] = rowsOf<
    Omit<WokenTurn, "createdAt"> & { created_at: Date | string }
  >(
    await tx.execute(sql`
      SELECT t.sequence, t.status, t.created_at, t.taken_along,
        ${wokenTurnCause} AS cause
      FROM ${wokenSessionTurns()} t
      WHERE t.session_id = ${wait.place.sessionId}::uuid
        AND (t.requester_auth ->> 'wait_id' = ${wait.id}
          OR (${wait.askerRoot === null}
            AND t.sequence = ${wait.place.armedTurnSequence}))
      ORDER BY t.sequence DESC LIMIT 1`),
  );
  return turn && { ...turn, createdAt: new Date(turn.created_at) };
}

/**
 * The refusal that kept a woken turn from its work and passes once an amount
 * is raised. A model of unknown price is none: no amount lets it through.
 */
function refusalOf(turn: WokenTurn | undefined): WaitRefusal | null {
  switch (turn?.cause) {
    case "budget":
    case "limits":
      return "budget";
    case "session_limit":
      return "session_limit";
    default:
      return null;
  }
}

/**
 * The wait's shapes with what became of the woken turn that armed it:
 * arming it did not finish that turn's work.
 */
function shapesSinceArmed(
  wait: SessionWait,
  turn: WokenTurn | undefined,
  shapes: readonly string[],
): readonly string[] {
  if (turn?.sequence !== wait.place.armedTurnSequence || refusalOf(turn)) {
    return shapes;
  }
  return nextFailureShapes(shapes, {
    kind: turn.cause === null ? "turn_done" : "turn_failed",
  });
}

/** Whether the agent's budget was set anew since the wait last woke a turn. */
async function budgetSetSinceWoken(
  tx: Database,
  { workspaceId, agentId, wokenAt }: PlacedWait,
): Promise<boolean> {
  if (wokenAt === null) return false;
  const [set] = await tx
    .select({ at: budgetLimits.updatedAt })
    .from(budgetLimits)
    .where(
      and(
        eq(budgetLimits.workspaceId, workspaceId),
        eq(budgetLimits.subject, "agent"),
        eq(budgetLimits.subjectId, agentId),
        gt(budgetLimits.updatedAt, wokenAt),
      ),
    );
  return set !== undefined;
}

/**
 * Holds the wait and tells the person who asked. `cause` is what refused its
 * turns the model, where something did.
 */
export async function holdWait(
  tx: Database,
  wait: PlacedWait,
  { reason, cause }: { reason: WaitHeldReason; cause: WaitHeldCause | null },
  shapes: readonly string[],
  parts: Pick<WaitWakeParts, "tell">,
  now: Date,
): Promise<"held"> {
  let nextCheckAt: Date | null = null;
  if (reason === "budget") {
    // Raised while the turn it refused still ran: no later save looks at it.
    nextCheckAt =
      cause !== null && (await budgetSetSinceWoken(tx, wait))
        ? now
        : await nextBudgetCheck(tx, wait, now);
  }
  await moveWait(tx, wait.workspaceId, wait.id, {
    to: "held",
    reason,
    now,
    nextCheckAt,
    failureShapes: shapes,
  });
  await tellStopped(tx, wait, { is: "held", reason, cause }, parts, now);
  return "held";
}

/**
 * Whether its session has work left to end, takes a woken turn now, and was
 * stopped for the wait, and whether that is for a time and waits for a
 * person's words.
 */
async function workOf(tx: Database, { id, place, target }: SessionWait) {
  const { sessionId } = place;
  const waitId = sql`${id}::uuid`;
  const rule =
    target.kind === "time" ? timeRule(tx, waitId, sql`true`) : NO_TIME;
  const [work] = rowsOf<{
    idle: boolean;
    takes: boolean;
    stopped: boolean;
    waits: boolean;
  }>(
    await tx.execute(sql`
      SELECT ${sessionIdle(sql`s.id`)} AS idle,
        ${takesWokenTurn()} AS takes,
        ${workStopped(tx, waitId)} AS stopped, time_rule.waits
      FROM sessions s, ${rule} WHERE s.id = ${sessionId}::uuid`),
  );
  if (work === undefined) throw new Error(`session ${sessionId} is not there`);
  return work;
}

const waitsForWords = async (tx: Database, wait: SessionWait) =>
  wait.target.kind === "time" && (await workOf(tx, wait)).waits;

/** A wait whose event was told: over, or on to the next review. */
async function dealtWith(
  tx: Database,
  wait: SessionWait,
  shapes: readonly string[],
  parts: WaitWakeParts,
  now: Date,
): Promise<WaitStep> {
  if (!wait.followsReviews) {
    await endWait(tx, wait, "done", parts, now);
    return "ended";
  }
  // The next review, read now: one may have come while this one was dealt with.
  await moveWait(tx, wait.workspaceId, wait.id, {
    to: "waiting",
    nextCheckAt: now,
    dealtWith: true,
    failureShapes: nextFailureShapes(shapes, { kind: "turn_done" }),
  });
  return "waiting";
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
      if (turn.cause === null) return dealtWith(tx, wait, shapes, parts, now);
      const refusal = refusalOf(turn);
      if (refusal !== null) {
        const held = { reason: refusal, cause: refusal };
        return holdWait(tx, wait, held, shapes, parts, now);
      }
      // Read and judged again at once: a third turn that failed stops it.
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
      // A person's own words had it with them, and it was those they stopped.
      if (turn.status === "interrupted" && turn.taken_along) {
        return dealtWith(tx, wait, shapes, parts, now);
      }
      const armedBy = await armingTurnOf(tx, wait);
      const { stands } = await askerStands(tx, wait, session, armedBy, parts);
      if (stands === "no") {
        await endWait(tx, wait, "asker_gone", parts, now);
        return "ended";
      }
      // Work still in line goes on after the stop: how that ends says whether
      // the session stopped.
      const { takes, stopped } = await workOf(tx, wait);
      if (!stopped) {
        if (!takes) return null;
        await moveWait(tx, wait.workspaceId, wait.id, {
          to: "waiting",
          nextCheckAt: now,
        });
        return "waiting";
      }
      const held = { reason: "work_stopped", cause: null } as const;
      return holdWait(tx, wait, held, wait.failureShapes, parts, now);
    }
    default:
      return null;
  }
}

async function nextBudgetCheck(
  tx: Database,
  wait: PlacedWait,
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

/**
 * Whether a wait held for the budget stays so, looked at again when the next
 * budget month starts.
 */
export async function staysHeldForBudget(
  tx: Database,
  wait: PlacedWait,
  budgetTakesWork: boolean,
  now: Date,
): Promise<boolean> {
  const verdict = budgetHeldVerdict({
    now,
    expiresAt: wait.expiresAt,
    budgetTakesAgentWork: budgetTakesWork,
  });
  if (verdict.outcome !== "stay_held") return false;
  await tx.execute(sql`
    UPDATE agent_waits
    SET next_check_at = ${timestamp(await nextBudgetCheck(tx, wait, now))}
    WHERE id = ${wait.id}::uuid`);
  return true;
}

/** A held wait whose reason may have passed: back to waiting, read anew. */
async function resumeHeld(
  tx: Database,
  wait: SessionWait,
  sessionBudget: SessionBudget,
  parts: WaitWakeParts,
  now: Date,
): Promise<WaitStep> {
  const { heldReason } = wait;
  if (heldReason === "emergency_stopped") {
    const { idle, stopped } = await workOf(tx, wait);
    if (!idle || stopped || !(await mayGoOnAfterStop(tx, wait))) return null;
    // Read anew as things stand now, its failures counted from the start.
    await moveWait(tx, wait.workspaceId, wait.id, {
      to: "waiting",
      nextCheckAt: now,
      failureShapes: [],
    });
    return "waiting";
  }
  if (heldReason === "budget") {
    const takes = budgetTakesAgentWork(
      await parts.budgetOf(tx, wait.workspaceId, wait.agentId),
    );
    if (await staysHeldForBudget(tx, wait, takes, now)) return null;
  }
  if (heldReason === "session_limit") {
    // Two passes may both have found it lifted: the first took it on.
    const [lifted] = rowsOf(
      await tx.execute(sql`
        SELECT 1 FROM agent_waits w WHERE w.id = ${wait.id}::uuid
          AND ${sessionLimitLifted(sessionBudget)}`),
    );
    if (lifted === undefined) return null;
  }
  if (heldReason === "budget" || heldReason === "session_limit") {
    const armedBy = rootOfWait(wait, await armingTurnOf(tx, wait));
    const { root } = await askerNow(tx, wait.workspaceId, armedBy, parts);
    const { sessionId } = wait.place;
    if (
      wait.heldAt !== null &&
      !(await waitsForWords(tx, wait)) &&
      !(await carryingOnNeedsPerson(tx, { sessionId, root }))
    ) {
      const { heldAt } = wait;
      const resumed = { is: "resumed", from: heldReason, heldAt, now } as const;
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
  sessionBudget: SessionBudget,
  parts: WaitWakeParts,
  shapes: readonly string[],
  now: Date,
): Promise<WaitStep> {
  const { workspaceId, agentId, id } = wait;
  const events = createPostgresInboundEventStore(tx);
  const { open: event, allOpen } = await events.ofWait(workspaceId, id);
  if (event === null) throw new Error(`wait ${id} has no event to judge`);
  const facts = await workOf(tx, wait);
  // Past its limit nothing of the session is launched, what is in line included.
  const overLimit = budgetExceeded(session, sessionBudget);
  // The turn before it may do this one's work too: judged once it ended.
  if (!(facts.takes || facts.stopped || overLimit)) return null;
  const stands = await followedStands(tx, wait, event, parts.tell, now);
  if (stands === "gone") {
    await endWait(tx, wait, "place_gone", parts, now);
    return "ended";
  }
  if (stands === "fix_limit" || stands === "commit_limit") {
    await dropOpenEvent(tx, workspaceId, id, stands, now);
    await endWait(tx, wait, "done", parts, now);
    return "ended";
  }
  if (stands === "read_again") {
    await tx.execute(sql`
      UPDATE agent_waits SET ${nextLookColumns(now)} WHERE id = ${id}::uuid`);
    return "waiting";
  }
  const armedBy = await armingTurnOf(tx, wait);
  const asker = await askerStands(tx, wait, session, armedBy, parts);
  if (asker.stands === "agent_paused") return null;
  const woken = await lastWokenTurn(tx, wait);
  const refusal = refusalOf(woken);
  const counted = shapesSinceArmed(wait, woken, shapes);
  // What a refused turn was woken for was counted then, and nothing was done
  // about it since.
  const seen =
    refusal === null
      ? nextFailureShapes(
          counted,
          // Of its own pull request the failed fixes are counted by its work.
          wait.followsReviews
            ? { kind: "happened" }
            : outcomeSeenIn(event.kind, event.facts),
        )
      : counted;
  // One that armed the wait before it was refused has not held it for that.
  const armedRefused =
    woken?.sequence === wait.place.armedTurnSequence &&
    (wait.heldAt === null || wait.heldAt < woken.createdAt);
  const refusedBy = overLimit ? "session_limit" : armedRefused ? refusal : null;
  const { sessionId } = wait.place;
  const place =
    asker.stands === "no"
      ? "asker_gone"
      : !facts.waits &&
          (await carryingOnNeedsPerson(tx, { sessionId, root: asker.root }))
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
  // One that goes with a person's words starts nothing, so what a turn of its
  // own needs is not asked.
  const verdict =
    facts.waits && place === "open"
      ? ({ outcome: "wake" } as const)
      : wakeVerdict({
          now,
          expiresAt: wait.expiresAt,
          place,
          budgetTakesAgentWork: budgetTakesAgentWork(
            await parts.budgetOf(tx, workspaceId, agentId),
          ),
          refusedBy,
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
      const { reason } = verdict;
      const cause =
        reason === "same_failure"
          ? await refusedCause(tx, wait, now)
          : reason === refusedBy
            ? refusedBy
            : null;
      // The event stays received, to be judged again with the shape it has.
      return holdWait(tx, wait, { reason, cause }, shapes, parts, now);
    }
    case "wake": {
      // No call nobody asked for goes there: the wait goes on with this same
      // event once the refusal is over, or ends on its date.
      if (!facts.waits && (await callRefusedNow(tx, wait.place.sessionId))) {
        return null;
      }
      const sequence = await queueWokenTurn(
        tx,
        wait,
        { armedBy, root: asker.root },
        allOpen,
      );
      for (const { id: eventId } of allOpen) {
        await events.settle(workspaceId, eventId, {
          state: "delivered",
          turn: { sessionId: wait.place.sessionId, sequence },
          now,
        });
      }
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
  sessionBudget: SessionBudget,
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
    if (wait === null || !isSessionWait(wait)) return null;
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
    if (wait.state === "held") {
      return resumeHeld(tx, wait, sessionBudget, parts, now);
    }
    if (wait.nextCheckAt !== null) return null;
    return judgeHappened(tx, wait, session, sessionBudget, parts, shapes, now);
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
  sessionBudget: SessionBudget,
  parts: WaitWakeParts,
  onError: (waitId: WaitId, error: unknown) => void,
): Promise<WaitWakesApplied> {
  const applied = { woken: 0, held: 0, ended: 0, waiting: 0, failed: 0 };
  const candidates = await waitsToJudge(db, sessionBudget, await dbNow(db));
  for (const candidate of candidates) {
    try {
      const step = await judgeWait(db, sessionBudget, parts, candidate);
      if (step !== null) applied[step] += 1;
    } catch (error) {
      applied.failed += 1;
      onError(candidate.id, error);
    }
  }
  return applied;
}
