import type {
  AgentId,
  ConversationTopicId,
  ConversationTurnId,
  InboundDropReason,
  PushRoot,
  SessionId,
  WaitEndReason,
  WaitHeldReason,
  WaitId,
  WaitNotice,
  WaitSeen,
  WaitState,
  WorkspaceId,
} from "@werft-ai/contracts";
import {
  UNFINISHED_TURN_STATUSES,
  WAIT_STATE_VALUES,
} from "@werft-ai/contracts";
import {
  type InboundEvent,
  type PullRequestWaitKind,
  waitMoveAllowed,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  turnRepliesOff,
  turnSessionRepliesOff,
  type WorkedPullRequest,
} from "../github/index.ts";
import { createPostgresInboundEventStore } from "../inbound/index.ts";
import type { Database } from "../queries.ts";
import {
  type StoredWaitKind,
  storedWaitKind,
  textArrayLiteral,
} from "../schema-shared.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { didItsWork, lastWokenTurnOf } from "./held-cause.ts";
import { TIME_WAIT_NAMES } from "./schema.ts";
import { wokenSessionTurns } from "./woken-session-turns.ts";

type SessionPlace = { sessionId: SessionId; armedTurnSequence: number };
/** `sourceTs` is the mention in the thread the wait rests on. */
type TopicPlace = {
  topicId: ConversationTopicId;
  armedTurnId: ConversationTurnId;
  sourceTs: string;
};

/** A session or a conversation topic, with the turn that armed the wait there. */
export type WaitPlace = SessionPlace | TopicPlace;

/**
 * A commit whose checks are waited for has the number of its pull request
 * beside it, null for none; a review or a merge is of a number alone, a
 * thread is named by its key, and a time by itself. `branch` is of a wait an
 * earlier version armed on a push it was to send: with no number, none was
 * opened from there.
 */
export type WaitTarget =
  | PullRequestTarget
  | { kind: "slack_reply"; slackThreadKey: string }
  | { kind: "time"; dueAt: Date };

type PullRequestTarget = {
  kind: PullRequestWaitKind;
  repositoryId: string;
} & (
  | { pullRequestNumber: number; commitSha?: null; branch?: null }
  | { pullRequestNumber: number | null; commitSha: string; branch?: null }
  | { pullRequestNumber: number | null; commitSha?: null; branch: string }
);

/** What of the target is a pull request or a commit; null for any other. */
export const pullRequestOf = (target: WaitTarget): PullRequestTarget | null =>
  target.kind === "slack_reply" || target.kind === "time" ? null : target;

export type WaitAsker = { kind: "user" | "slack_user"; id: string };

export type WaitRecord = {
  id: WaitId;
  workspaceId: WorkspaceId;
  agentId: AgentId;
  place: WaitPlace;
  target: WaitTarget;
  baseline: Record<string, number>;
  note: string | null;
  /** Armed by the server on a pull request its session opened. */
  followsReviews: boolean;
  /** Armed by a turn that no person asked for (`ofNoPerson`). */
  unasked: boolean;
  state: WaitState;
  askedBy: WaitAsker;
  toldAt: Date | null;
  failureShapes: string[];
  heldReason: WaitHeldReason | null;
  heldAt: Date | null;
  expiresAt: Date;
  wakeCount: number;
  wokenAt: Date | null;
  /** When it is looked at next; null once what it waits for happened. */
  nextCheckAt: Date | null;
  authorCheckAt: Date | null;
  authorChecks: number;
  createdAt: Date;
  endedAt: Date | null;
  endReason: WaitEndReason | null;
  /** The wait a restart ended that a person armed again as this one. */
  rearmedFrom: WaitId | null;
  /** That person, whose request it carries on until a turn arms it again. */
  askerRoot: PushRoot | null;
};

/** One armed in a session, on a pull request or for a time. */
export type SessionWait = Omit<WaitRecord, "target"> & {
  place: SessionPlace;
  target: Exclude<WaitTarget, { kind: "slack_reply" }>;
};

/** One armed in a conversation's thread. */
export type TopicWait = Omit<WaitRecord, "target"> & {
  place: TopicPlace;
  target: Exclude<WaitTarget, { kind: "time" }>;
};

export const isSessionWait = (wait: WaitRecord): wait is SessionWait =>
  "sessionId" in wait.place && wait.target.kind !== "slack_reply";

export const isTopicWait = (wait: WaitRecord): wait is TopicWait =>
  "topicId" in wait.place && wait.target.kind !== "time";

/** Whether no person asked for what the wait waits for now. */
export const isUnasked = (
  wait: Pick<WaitRecord, "followsReviews" | "note">,
): boolean => wait.followsReviews && wait.note === null;

/**
 * Whether the turn the wait wakes is one no person asked for: Werft merges
 * nothing in it.
 */
export const ofNoPerson = (
  wait: Pick<WaitRecord, "followsReviews" | "note" | "unasked">,
): boolean => wait.unasked || isUnasked(wait);

/** The baseline of a wait for a reply: posts after `at` count. */
export const repliesSince = (at: Date) => ({ since: at.getTime() });

/** Tells the wait's place what became of it, in the transaction it did. */
export type WaitNotices = (
  tx: Database,
  wait: SessionWait | TopicWait,
  notice: WaitNotice,
  now: Date,
) => Promise<void>;

export type WaitRow = {
  id: WaitId;
  workspace_id: WorkspaceId;
  agent_id: AgentId;
  session_id: SessionId | null;
  armed_turn_sequence: number | null;
  topic_id: ConversationTopicId | null;
  armed_turn_id: ConversationTurnId | null;
  source_ts: string | null;
  /** A reply's for a time too (`due_at`). */
  target_kind: StoredWaitKind;
  repository_id: string | null;
  pull_request_number: number | null;
  commit_sha: string | null;
  push_branch: string | null;
  slack_thread_key: string | null;
  due_at: Date | string | null;
  due_check_at: Date | string | null;
  baseline: Record<string, number>;
  note: string | null;
  follows_reviews: boolean;
  unasked: boolean;
  state: WaitState;
  asked_by_kind: WaitAsker["kind"];
  asked_by_id: string;
  told_at: Date | string | null;
  asker_seen_at: Date | string | null;
  failure_shapes: string[];
  held_reason: WaitHeldReason | null;
  held_at: Date | string | null;
  expires_at: Date | string;
  wake_count: number;
  woken_at: Date | string | null;
  next_check_at: Date | string | null;
  author_check_at: Date | string | null;
  author_checks: number;
  created_at: Date | string;
  ended_at: Date | string | null;
  end_reason: WaitEndReason | null;
  rearmed_from: WaitId | null;
  asker_root: PushRoot | null;
};

const at = (value: Date | string) => new Date(value);
const atOrNull = (value: Date | string | null) =>
  value === null ? null : at(value);

function placeOf(row: WaitRow): WaitPlace {
  if (row.session_id !== null && row.armed_turn_sequence !== null) {
    return {
      sessionId: row.session_id,
      armedTurnSequence: row.armed_turn_sequence,
    };
  }
  const { topic_id: topicId, armed_turn_id: armedTurnId } = row;
  if (topicId === null || armedTurnId === null || row.source_ts === null) {
    throw new Error(`wait ${row.id} has no place`);
  }
  return { topicId, armedTurnId, sourceTs: row.source_ts };
}

function targetOf(row: WaitRow): WaitTarget {
  if (row.due_at !== null) return { kind: "time", dueAt: at(row.due_at) };
  if (row.target_kind === "slack_reply") {
    if (row.slack_thread_key === null) {
      throw new Error(`wait ${row.id} has no thread`);
    }
    return { kind: "slack_reply", slackThreadKey: row.slack_thread_key };
  }
  const { repository_id: repositoryId, commit_sha: commitSha } = row;
  const { push_branch: branch } = row;
  // 0 is a commit with no pull request (schema.ts).
  const number = row.pull_request_number || null;
  const target = repositoryId && { kind: row.target_kind, repositoryId };
  if (target && commitSha !== null) {
    return { ...target, pullRequestNumber: number, commitSha };
  }
  if (target && branch !== null) {
    return { ...target, pullRequestNumber: number, branch };
  }
  if (target && number !== null) {
    return { ...target, pullRequestNumber: number };
  }
  throw new Error(`wait ${row.id} has no pull request`);
}

export function recordOf(row: WaitRow): WaitRecord {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    agentId: row.agent_id,
    place: placeOf(row),
    target: targetOf(row),
    baseline: row.baseline,
    note: row.note,
    followsReviews: row.follows_reviews,
    unasked: row.unasked,
    state: row.state,
    askedBy: { kind: row.asked_by_kind, id: row.asked_by_id },
    toldAt: atOrNull(row.told_at),
    failureShapes: row.failure_shapes,
    heldReason: row.held_reason,
    heldAt: atOrNull(row.held_at),
    expiresAt: at(row.expires_at),
    wakeCount: row.wake_count,
    wokenAt: atOrNull(row.woken_at),
    // Held, one for a time is looked at again as any other (schema.ts).
    nextCheckAt: atOrNull(
      row.state === "waiting" && row.next_check_at !== null
        ? (row.due_check_at ?? row.next_check_at)
        : row.next_check_at,
    ),
    authorCheckAt: atOrNull(row.author_check_at),
    authorChecks: row.author_checks,
    createdAt: at(row.created_at),
    endedAt: atOrNull(row.ended_at),
    endReason: row.end_reason,
    rearmedFrom: row.rearmed_from,
    askerRoot: row.asker_root,
  };
}

export const timestamp = (value: Date) =>
  sql`${value.toISOString()}::timestamptz`;
const timestampOrNull = (value: Date | null) =>
  value === null ? sql`NULL::timestamptz` : timestamp(value);

/**
 * When a waiting wait is looked at next, in the columns its kind keeps it in:
 * one for a time never before that time.
 */
export const nextLookColumns = (nextCheckAt: Date | null) =>
  nextCheckAt === null
    ? sql`next_check_at = NULL, due_check_at = NULL`
    : sql`next_check_at = CASE WHEN due_at IS NULL
        THEN ${timestamp(nextCheckAt)} ELSE expires_at END,
      due_check_at = CASE WHEN due_at IS NOT NULL
        THEN greatest(due_at, ${timestamp(nextCheckAt)}) END`;

export type WaitArmInput = {
  id: WaitId;
  workspaceId: WorkspaceId;
  agentId: AgentId;
  place: WaitPlace;
  target: WaitTarget;
  baseline: Record<string, number>;
  note: string | null;
  /** What a new row starts with; one armed again keeps its own. */
  followsReviews?: boolean;
  /**
   * The arming turn is one no person asked for. What a person waits for stays
   * theirs, with their note: such a turn only moves it to another commit.
   */
  unasked?: boolean;
  askedBy: WaitAsker;
  /** The end date as armed; see `expiresAtOnArm` for what it is. */
  expiresAt: Date;
  /**
   * The arming turn is one a wait woke. Arming the same place and target
   * again then keeps the end date and who asked, and replaces the rest.
   */
  byWokenTurn: boolean;
  /** What a new row starts with; one armed again keeps its own. */
  failureShapes?: readonly string[];
  /** One for a time is looked at then, whatever this says. */
  nextCheckAt: Date | null;
  now: Date;
  /** Given by a person arming again a wait a restart ended. */
  rearmed?: { from: WaitId; askerRoot: PushRoot };
};

/** What `shape` reads of the last event (`e`) with `fact` a turn was woken with. */
const lastDelivered = (
  fact: string,
  shape: SQL,
  order: SQL,
  of: SQL,
) => sql`coalesce((
  SELECT ${shape} FROM inbound_events e
  WHERE e.target_id = agent_waits.id AND e.state = 'delivered' ${of}
    AND e.facts ->> ${sql.raw(`'${fact}'`)} IS NOT NULL
  ORDER BY e.settled_at DESC, ${order} DESC NULLS LAST LIMIT 1), '{}'::jsonb)`;

/**
 * What the row's wait woke a turn for last, of the events `of` keeps, as the
 * baseline what comes next is told from: the review, and of a session's own
 * pull request the comment and the failed checks. A review is told by when it
 * came where its event does not say when it was submitted, as an earlier
 * version wrote it.
 */
const newsDealtWith = (of: SQL) => sql`(agent_waits.baseline
  || ${lastDelivered(
    "review_id",
    sql`jsonb_build_object('review_id', (e.facts ->> 'review_id')::float8,
      'submitted_at', coalesce((e.facts ->> 'submitted_at')::float8,
        floor(extract(epoch FROM e.received_at) * 1000)))`,
    sql`(e.facts ->> 'submitted_at')::float8`,
    of,
  )}
  || ${lastDelivered(
    "comment_id",
    sql`jsonb_build_object('comment_id', (e.facts ->> 'comment_id')::float8,
      'commented_at', (e.facts ->> 'commented_at')::float8)`,
    sql`(e.facts ->> 'comment_id')::float8`,
    of,
  )}
  || ${lastDelivered(
    "checks",
    sql`jsonb_build_object('checks', (e.facts ->> 'checks')::float8)`,
    sql`e.received_at`,
    of,
  )})`;

export const reviewDealtWith = newsDealtWith(sql``);

/**
 * The same of the turns that did their work alone, for a wait that ended with
 * one still at it: what a stopped or failed turn was woken for comes again.
 * Built at each use, as an import cycle can load this file before
 * `held-cause.ts`.
 */
export const reviewWorkedThrough = () =>
  newsDealtWith(sql`AND EXISTS (
    SELECT 1 FROM ${wokenSessionTurns()} t
    WHERE t.session_id = e.turn_session_id AND t.sequence = e.turn_sequence
      AND (${didItsWork} OR (t.status = 'interrupted' AND t.taken_along)))`);

/**
 * The row's note once the turn it woke last is over with. What a person asked
 * of the reviews is done with by a turn that dealt with one; one woken for
 * comments or failed checks alone leaves it.
 */
export const noteAfterTurn = sql`CASE WHEN EXISTS (
    SELECT 1 FROM inbound_events e
    WHERE e.target_id = agent_waits.id AND e.state = 'delivered'
      AND e.facts ->> 'review_id' IS NOT NULL
      AND e.turn_sequence = (SELECT max(l.turn_sequence) FROM inbound_events l
        WHERE l.target_id = agent_waits.id AND l.state = 'delivered'))
  THEN NULL ELSE agent_waits.note END`;

/**
 * A wait that waits again is under no emergency stop's hold, and does not say
 * it was: one that says so and is over ended there.
 */
const LEAVES_STOP = sql`
  held_at = CASE WHEN agent_waits.held_reason = 'emergency_stopped'
    THEN NULL ELSE agent_waits.held_at END,
  held_reason = NULLIF(agent_waits.held_reason, 'emergency_stopped')`;

/**
 * Arms a wait. One open row stands for a place and a target, so a second
 * arming of the same two changes that row and puts it back to `waiting`:
 * the unique index decides it, not a read before the write, so two callers
 * at once leave one row. Null when the place is already another
 * workspace's: nothing of theirs is touched.
 */
export async function armWait(
  db: Database,
  input: WaitArmInput,
): Promise<WaitRecord | null> {
  const { place, target } = input;
  const session = "sessionId" in place ? place.sessionId : null;
  const sequence = "sessionId" in place ? place.armedTurnSequence : null;
  const topic = "topicId" in place ? place : null;
  const pullRequest = pullRequestOf(target);
  const dueAt = target.kind === "time" ? target.dueAt : null;
  const thread =
    target.kind === "slack_reply"
      ? target.slackThreadKey
      : dueAt && TIME_WAIT_NAMES.slackThreadKey;
  const repositoryId =
    pullRequest?.repositoryId ?? (dueAt && TIME_WAIT_NAMES.repositoryId);
  // 0 for a commit with no pull request (schema.ts).
  const number =
    pullRequest?.pullRequestNumber ?? (pullRequest?.commitSha ? 0 : null);
  const conflict =
    thread !== null
      ? sql`(coalesce(session_id, topic_id), slack_thread_key)
          WHERE state <> 'ended' AND slack_thread_key IS NOT NULL`
      : sql`(coalesce(session_id, topic_id), target_kind, repository_id, pull_request_number)
          WHERE state <> 'ended' AND repository_id IS NOT NULL`;
  const rows = rowsOf<WaitRow>(
    await db.execute(sql`
      INSERT INTO agent_waits (id, workspace_id, agent_id, session_id,
        armed_turn_sequence, topic_id, armed_turn_id, source_ts, target_kind, repository_id,
        pull_request_number, commit_sha, slack_thread_key, baseline, note, follows_reviews, unasked, state,
        asked_by_kind, asked_by_id, failure_shapes, expires_at, next_check_at,
        due_at, due_check_at, created_at, rearmed_from, asker_root)
      VALUES (${input.id}::uuid, ${input.workspaceId}::uuid,
        ${input.agentId}::uuid, ${session}::uuid, ${sequence}::integer,
        ${topic?.topicId ?? null}::uuid, ${topic?.armedTurnId ?? null}::uuid,
        ${topic?.sourceTs ?? null}, ${storedWaitKind(target.kind)}, ${repositoryId},
        ${number}::integer, ${pullRequest?.commitSha ?? null}, ${thread},
        ${JSON.stringify(input.baseline)}::jsonb, ${input.note}, ${input.followsReviews ?? false}, ${input.unasked ?? false}, 'waiting',
        ${input.askedBy.kind}, ${input.askedBy.id},
        ${textArrayLiteral(input.failureShapes ?? [])}, ${timestamp(input.expiresAt)},
        ${timestampOrNull(dueAt === null ? input.nextCheckAt : input.expiresAt)},
        ${timestampOrNull(dueAt)}, ${timestampOrNull(dueAt)},
        ${timestamp(input.now)},
        ${input.rearmed?.from ?? null}::uuid,
        ${input.rearmed ? JSON.stringify(input.rearmed.askerRoot) : null}::jsonb)
      ON CONFLICT ${conflict}
      DO UPDATE SET
        armed_turn_sequence = EXCLUDED.armed_turn_sequence,
        armed_turn_id = EXCLUDED.armed_turn_id,
        source_ts = EXCLUDED.source_ts,
        commit_sha = EXCLUDED.commit_sha,
        -- One that follows reviews passes over none: it goes on after the one
        -- its turn deals with, or before the one a turn left undone.
        baseline = CASE WHEN NOT agent_waits.follows_reviews THEN EXCLUDED.baseline
          WHEN agent_waits.state = 'waking' AND ${lastWokenTurnOf(
            sql.raw("agent_waits"),
            sql`t.status IN (${sqlLiterals(UNFINISHED_TURN_STATUSES)}) OR ${didItsWork}`,
          )} THEN ${reviewDealtWith}
          ELSE agent_waits.baseline END,
        follows_reviews = agent_waits.follows_reviews OR EXCLUDED.follows_reviews,
        -- What a person asked for stays as it is, whatever arms it by itself.
        note = CASE WHEN EXCLUDED.follows_reviews OR (EXCLUDED.unasked AND NOT agent_waits.unasked)
          THEN coalesce(agent_waits.note, EXCLUDED.note) ELSE EXCLUDED.note END,
        unasked = EXCLUDED.unasked AND (agent_waits.unasked OR agent_waits.note IS NULL),
        state = 'waiting', ${LEAVES_STOP},
        asked_by_kind = CASE WHEN ${input.byWokenTurn} THEN agent_waits.asked_by_kind ELSE EXCLUDED.asked_by_kind END,
        asked_by_id = CASE WHEN ${input.byWokenTurn} THEN agent_waits.asked_by_id ELSE EXCLUDED.asked_by_id END,
        expires_at = CASE WHEN ${input.byWokenTurn} THEN agent_waits.expires_at ELSE EXCLUDED.expires_at END,
        next_check_at = EXCLUDED.next_check_at,
        due_at = EXCLUDED.due_at,
        due_check_at = EXCLUDED.due_check_at,
        author_check_at = NULL,
        author_checks = 0,
        asker_root = EXCLUDED.asker_root
      WHERE agent_waits.workspace_id = EXCLUDED.workspace_id
      RETURNING *`),
  );
  const [row] = rows;
  return row === undefined ? null : recordOf(row);
}

/** A wait of the workspace, or null. */
export async function getWait(
  db: Database,
  workspaceId: WorkspaceId,
  id: WaitId,
): Promise<WaitRecord | null> {
  const [row] = rowsOf<WaitRow>(
    await db.execute(sql`
      SELECT * FROM agent_waits
      WHERE workspace_id = ${workspaceId}::uuid AND id = ${id}::uuid`),
  );
  return row === undefined ? null : recordOf(row);
}

/** The workspace's open waits of one place, oldest first. */
export async function listOpenWaitsOfPlace(
  db: Database,
  workspaceId: WorkspaceId,
  place: { sessionId: SessionId } | { topicId: ConversationTopicId },
): Promise<WaitRecord[]> {
  const of =
    "sessionId" in place
      ? sql`session_id = ${place.sessionId}::uuid`
      : sql`topic_id = ${place.topicId}::uuid`;
  return rowsOf<WaitRow>(
    await db.execute(sql`
      SELECT * FROM agent_waits
      WHERE workspace_id = ${workspaceId}::uuid AND ${of}
        AND state <> 'ended'
      ORDER BY created_at, id`),
  ).map(recordOf);
}

/**
 * What a wait moves to, with what the move writes beside the state. The
 * failure shapes stay as they are where none are given.
 */
export type WaitMove = { failureShapes?: readonly string[] } & (
  | { to: "waking"; now: Date }
  | {
      to: "waiting";
      nextCheckAt: Date | null;
      /** Its woken turn dealt with what was new, and it goes on with the next. */
      dealtWith?: true;
    }
  | {
      to: "held";
      reason: WaitHeldReason;
      now: Date;
      nextCheckAt: Date | null;
    }
  | { to: "ended"; reason: WaitEndReason; now: Date }
);

function moveColumns(move: WaitMove): SQL {
  switch (move.to) {
    case "waking":
      return sql`state = 'waking', wake_count = wake_count + 1,
        woken_at = ${timestamp(move.now)}, ${nextLookColumns(null)},
        author_check_at = NULL, author_checks = 0`;
    case "waiting":
      return sql`state = 'waiting', ${LEAVES_STOP},
        ${nextLookColumns(move.nextCheckAt)}
        ${
          move.dealtWith
            ? sql`, note = ${noteAfterTurn}, baseline = ${reviewDealtWith}`
            : sql``
        }`;
    case "held":
      return sql`state = 'held', held_reason = ${move.reason},
        held_at = ${timestamp(move.now)},
        next_check_at = ${timestampOrNull(move.nextCheckAt)}, due_check_at = NULL`;
    case "ended":
      // The note is the agent's words and lasts while the wait is open; one a
      // restart ended keeps it for whoever arms it again.
      return sql`state = 'ended', end_reason = ${move.reason},
        ended_at = ${timestamp(move.now)}, ${nextLookColumns(null)},
        author_check_at = NULL
        ${move.reason === "restarted" ? sql`` : sql`, note = NULL`}`;
  }
}

/**
 * Moves a wait along the moves its state allows (`WAIT_TRANSITIONS`). Null
 * when it is not the workspace's, or is not in a state that may make the
 * move: the statement writes nothing then.
 */
export async function moveWait(
  db: Database,
  workspaceId: WorkspaceId,
  id: WaitId,
  move: WaitMove,
): Promise<WaitRecord | null> {
  const from = WAIT_STATE_VALUES.filter((state) =>
    waitMoveAllowed(state, move.to),
  );
  if (from.length === 0) return null;
  const shapes =
    move.failureShapes === undefined
      ? sql``
      : sql`, failure_shapes = ${textArrayLiteral(move.failureShapes)}`;
  const [row] = rowsOf<WaitRow>(
    await db.execute(sql`
      UPDATE agent_waits SET ${moveColumns(move)}${shapes}
      WHERE workspace_id = ${workspaceId}::uuid AND id = ${id}::uuid
        AND state IN (${sql.join(
          from.map((state) => sql`${state}`),
          sql`, `,
        )})
      RETURNING *`),
  );
  return row === undefined ? null : recordOf(row);
}

/** Drops what a wait had not carried on from, if anything. */
export async function dropOpenEvent(
  tx: Database,
  workspaceId: WorkspaceId,
  id: WaitId,
  reason: InboundDropReason,
  now: Date,
): Promise<void> {
  const events = createPostgresInboundEventStore(tx);
  const { allOpen } = await events.ofWait(workspaceId, id);
  for (const event of allOpen) {
    await events.settle(workspaceId, event.id, {
      state: "dropped",
      reason,
      now,
    });
  }
}

/**
 * Takes back every open wait of the sessions and topics, as a person does, and
 * has none go on with its pull requests by itself: an owner hid them, and
 * bringing them back starts none again.
 */
export async function cancelWaitsOf(
  tx: Database,
  workspaceId: WorkspaceId,
  of: { sessionIds: readonly string[]; topicIds: readonly string[] },
  now: Date,
): Promise<void> {
  const open = rowsOf<{ id: WaitId }>(
    await tx.execute(sql`
      SELECT id FROM agent_waits
      WHERE workspace_id = ${workspaceId}::uuid AND state <> 'ended'
        AND (session_id = ANY(${`{${of.sessionIds.join(",")}}`}::uuid[])
          OR topic_id = ANY(${`{${of.topicIds.join(",")}}`}::uuid[]))
      ORDER BY created_at, id`),
  );
  for (const { id } of open) {
    await dropOpenEvent(tx, workspaceId, id, "target_ended", now);
    await cancelWait(tx, workspaceId, id, "person", now);
  }
  await turnSessionRepliesOff(tx, of.sessionIds, now);
}

/** Takes back every open wait of a session a person stopped; how many. */
export async function cancelSessionWaits(
  tx: Database,
  sessionId: string,
  now: Date,
): Promise<number> {
  const open = rowsOf<{ id: WaitId; workspace_id: WorkspaceId }>(
    await tx.execute(sql`
      SELECT id, workspace_id FROM agent_waits
      WHERE session_id = ${sessionId}::uuid AND state <> 'ended'
      ORDER BY id`),
  );
  let taken = 0;
  for (const wait of open) {
    if (await cancelWait(tx, wait.workspace_id, wait.id, "person", now)) {
      await dropOpenEvent(tx, wait.workspace_id, wait.id, "target_ended", now);
      taken += 1;
    }
  }
  return taken;
}

/** How many waits armed in the session are open. */
export async function openSessionWaits(
  tx: Database,
  sessionId: string,
): Promise<number> {
  const [row] = rowsOf<{ open: number }>(
    await tx.execute(sql`
      SELECT count(*)::integer AS open FROM agent_waits
      WHERE session_id = ${sessionId}::uuid AND state <> 'ended'`),
  );
  return row?.open ?? 0;
}

/**
 * Takes a wait back: the agent that armed it, or a person, ends it. One that
 * followed a pull request leaves the session's work not gone on with by itself.
 */
export async function cancelWait(
  db: Database,
  workspaceId: WorkspaceId,
  id: WaitId,
  by: "person" | "agent",
  now: Date,
): Promise<WaitRecord | null> {
  const wait = await moveWait(db, workspaceId, id, {
    to: "ended",
    reason: by === "person" ? "cancelled_by_person" : "cancelled_by_agent",
    now,
  });
  const followed = wait?.followsReviews ? workOf(wait) : null;
  if (followed !== null) await turnRepliesOff(db, followed, now);
  return wait;
}

/** What came for a wait, as its line says it. */
export function seenOf({ kind, facts }: InboundEvent): WaitSeen {
  if ("push_failure" in facts) return "push_failed";
  if (kind === "time") return "time";
  if (kind === "pr_checks") return "checks";
  if (kind === "pr_review") return "review";
  return facts.merged === true ? "merged" : "closed";
}

/** The pull request a session's wait is on, as its work is named. */
export function workOf({
  place,
  target,
}: Pick<WaitRecord, "place" | "target">): WorkedPullRequest | null {
  const { repositoryId, pullRequestNumber } = pullRequestOf(target) ?? {};
  return "sessionId" in place && repositoryId && pullRequestNumber
    ? { sessionId: place.sessionId, repositoryId, pullRequestNumber }
    : null;
}
