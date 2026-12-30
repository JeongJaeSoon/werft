import { randomUUID } from "node:crypto";
import {
  CONVERSATION_DELETE_AFTER_DAYS,
  type ConversationDeleteReason,
  type ConversationHideRequestState,
  type HiddenConversationReason,
  type HiddenConversationState,
  type HiddenSessionRelation,
  parseRequestId,
  parseWorkspaceId,
  relationHolds,
  TURN_CONVERSATION_HIDDEN_REASON,
} from "@werft-ai/contracts";
import {
  type ConversationHideAsks,
  type ConversationHidingStore,
  type ConversationReturnRecord,
  type ConversationWithdrawalRecord,
  type Deletion,
  type DeletionRecord,
  type DeletionRecords,
  type HiddenChange,
  type HiddenConversationRow,
  type HideResult,
  type HidingAct,
  type HidingReader,
  type HidingRef,
  REQUEST_CANCELLED_BY_HIDING,
  receiptActorOf,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  lockPeople,
  lockPrimaryOwner,
  onceProven,
  readRole,
  sessionVisibleTo,
} from "../access-control/index.ts";
import { transactionWithBindingRetry } from "../control-shared.ts";
import {
  cancelFollowUpsOfTopics,
  clearHiddenDeletion,
  deleteHiddenConversation,
  dropTopicSummariesOfTopics,
  endFloorsOf,
  insertHiddenConversation,
  insertHideRequest,
  lockThreadHiding,
  setHiddenDeletion,
  settleHideRequests,
  stopTopicConversationTurns,
  tellTalksOfTopics,
} from "../conversations/index.ts";
import {
  type CreatedAtCursor,
  decodeCreatedAtCursor,
  encodeCreatedAtCursor,
  rethrowCursorCastError,
} from "../cursors.ts";
import { dbNow } from "../db-clock.ts";
import {
  claimDeletionRecord,
  holdDeletionRecord,
  storePendingRecord,
} from "../deletion-records.ts";
import { giveUpWakesOfTurns, stopHiddenHandoffs } from "../handoffs/index.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import {
  bringBack,
  cancelWaitingRequests,
  failForksOf,
  insertPrincipalReceipt,
  insertRequestReceiptAs,
  lockSessionForControl,
  putAway,
  receiptExists,
  stopSessionsWork,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { cancelWaitsOf } from "../waits/index.ts";
import { agentSessionStopParts, cancelPostsOf } from "./channel-stop.ts";
import { postOfHidden } from "./hidden-threads.ts";
import {
  tellOfBooking,
  tellOfCancelling,
  tellOfHiding,
  tellOfRefusal,
  tellOfRequest,
} from "./hiding-notices.ts";
import {
  type HidingPlace,
  holdsAnything,
  inCodeChannel,
  leftUnsettled,
  placeOfRef,
  readPlace,
  type SeenPlace,
  sessionsMovedFrom,
  sessionsOfPlace,
  sessionsWhereItBegan,
  topicsAt,
  topicsWithCodeChannelsAt,
} from "./hiding-places.ts";
import { giveUpAnswers } from "./m1-judgments.ts";
import { noticesReachPrimaryOwner } from "./member-notices.ts";

// Hiding a conversation, bringing it back, and what the person who started it
// asks of the workspace's owners. Nothing of the conversation is written or
// deleted here but what was still to run.

/** What became of a hiding, and the record of it still to be written. */
type Changed = { change: HiddenChange; record: DeletionRecord | null };

const DAY_MS = 24 * 60 * 60_000;

export type HiddenRow = {
  id: string;
  session_id: string | null;
  topic_id: string | null;
  slack_team_id: string | null;
  slack_channel_id: string | null;
  slack_thread_ts: string | null;
  state: HiddenConversationState;
  reason: HiddenConversationReason;
  hidden_by_user_id: string | null;
  hider_saw: boolean;
  hidden_at: Date | string;
  hidden_at_text: string;
  delete_reason: ConversationDeleteReason | null;
  delete_by_user_id: string | null;
  delete_memory: boolean | null;
  delete_after: Date | string | null;
  deleted_at: Date | string | null;
  deletion_released_at: Date | string | null;
};

type ListedRow = HiddenRow & {
  /** What who booked its deletion is to the workspace; null: no live member. */
  booker_role: string | null;
};

const HIDDEN_ROW = sql`SELECT hc.*, hc.hidden_at::text AS hidden_at_text,
    (SELECT m.role FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE m.workspace_id = hc.workspace_id
        AND m.user_id = hc.delete_by_user_id
        AND m.disabled_at IS NULL AND u.disabled_at IS NULL) AS booker_role
  FROM hidden_conversations hc`;

const bookerOwns = (row: ListedRow) =>
  relationHolds("workspace", row.booker_role, "owner");

/**
 * Whether an owner who has the hidden conversation in their list may call its
 * booked deletion off: the primary owner, who booked it, and any once who
 * booked it is an owner no more.
 */
const mayCallOff = (
  { userId, all }: Pick<HidingReader, "userId" | "all">,
  row: ListedRow,
) => all || row.delete_by_user_id === userId || !bookerOwns(row);

export const placeOfHidden = (
  workspaceId: string,
  row: HiddenRow,
): HidingPlace => ({
  workspaceId,
  thread:
    row.slack_team_id && row.slack_channel_id && row.slack_thread_ts
      ? {
          teamId: row.slack_team_id,
          channelId: row.slack_channel_id,
          threadTs: row.slack_thread_ts,
        }
      : null,
  topicId: row.topic_id,
  sessionId: row.session_id,
});

/** The sessions hidden with the conversation, each by how it was. */
export const hiddenWith = async (db: Database, hiddenId: string) =>
  rowsOf<{ id: string; relation: HiddenSessionRelation }>(
    await db.execute(sql`
      SELECT session_id::text AS id, relation FROM hidden_sessions
      WHERE hidden_id = ${hiddenId}::uuid`),
  );

/** The hidings of the place, of `hc`: one at most whose deletion has not begun. */
const ofPlace = ({ workspaceId, thread, topicId, sessionId }: HidingPlace) =>
  sql`hc.workspace_id = ${workspaceId}::uuid
    AND (hc.topic_id = ${topicId}::uuid
      OR (hc.slack_team_id = ${thread?.teamId ?? null}
        AND hc.slack_channel_id = ${thread?.channelId ?? null}
        AND hc.slack_thread_ts = ${thread?.threadTs ?? null})
      OR (hc.session_id = ${sessionId}::uuid
        AND hc.topic_id IS NULL AND hc.slack_thread_ts IS NULL))`;

/**
 * The hiding of the place, or of the one session it was found by. A deletion
 * carried out is the place's until something is there that it did not take,
 * as where an earlier release, which knows of no hiding, had run since.
 */
async function hidingAt(
  db: Database,
  place: HidingPlace,
): Promise<HiddenRow | null> {
  const at = ofPlace(place);
  const holds = sql`hc.id = ANY(ARRAY(SELECT hs.hidden_id
    FROM hidden_sessions hs WHERE hs.session_id = ${place.sessionId}::uuid))`;
  const [row] = rowsOf<HiddenRow & { ended: boolean }>(
    await db.execute(sql`
      SELECT * FROM (
        SELECT hc.*, hc.hidden_at::text AS hidden_at_text,
          hc.state = 'deleted' AND NOT ${holds} AS ended,
          CASE WHEN ${at} THEN 0 ELSE 1 END AS far, ${holds} AS held
        FROM hidden_conversations hc WHERE (${at}) OR ${holds}
      ) found
      ORDER BY ended, far, held DESC, hidden_at DESC LIMIT 1`),
  );
  if (row === undefined) return null;
  return row.ended && (await holdsAnything(db, place)) ? null : row;
}

/** The hidings of the place whose deletion was carried out. */
const deletedAt = async (db: Database, place: HidingPlace) =>
  rowsOf<{ id: string }>(
    await db.execute(sql`
      SELECT hc.id::text AS id FROM hidden_conversations hc
      WHERE ${ofPlace(place)} AND hc.state = 'deleted' ORDER BY hc.id`),
  ).map(({ id }) => id);

async function hiddenById(
  db: Database,
  workspaceId: string,
  hiddenId: string,
): Promise<ListedRow | null> {
  const [row] = rowsOf<ListedRow>(
    await db.execute(sql`${HIDDEN_ROW}
      WHERE hc.id = ${hiddenId}::uuid
        AND hc.workspace_id = ${workspaceId}::uuid`),
  );
  return row ?? null;
}

/** `readPlace` of a hidden conversation, by the sessions hidden with it. */
export async function readHidden(
  db: Database,
  reader: Pick<HidingReader, "workspaceId" | "viewer" | "all">,
  row: HiddenRow,
): Promise<SeenPlace | null> {
  return readPlace(
    db,
    placeOfHidden(reader.workspaceId, row),
    reader,
    await hiddenWith(db, row.id),
  );
}

/** Whether the reader has the hidden conversation in their list. */
const mayKnowOf = (
  reader: Pick<HidingReader, "userId" | "all">,
  row: HiddenRow,
  found: SeenPlace | null,
) =>
  reader.all ||
  found?.seen === true ||
  row.hidden_by_user_id === reader.userId ||
  row.delete_by_user_id === reader.userId;

/** Holds the person as an owner to the end of the transaction; null: none now. */
async function heldOwner(
  tx: Database,
  { workspaceId, userId }: Pick<HidingReader, "workspaceId" | "userId">,
): Promise<{ all: boolean } | null> {
  const [person] = await lockPeople(tx, workspaceId, [userId]);
  if (!person?.live || !relationHolds("workspace", person.role, "owner"))
    return null;
  return { all: await lockPrimaryOwner(tx, workspaceId, userId) };
}

type Hiding = {
  id: string;
  place: HidingPlace;
  now: Date;
  attempt: number;
};

/**
 * Stops what runs in the place and leaves out all of it from here on. The
 * caller holds the thread. `sessionsNow` answers the sessions to hide as they
 * are at each look: one made as the others were stopped is found by the next.
 */
async function withdraw(
  tx: Database,
  { id, place, now, attempt }: Hiding,
  row: {
    reason: HiddenConversationReason;
    userId: string | null;
    saw: boolean;
    sessionId: string | null;
    topicId: string | null;
  },
  sessionsNow: () => Promise<
    readonly { id: string; relation: HiddenSessionRelation }[]
  >,
): Promise<{ id: string; relation: HiddenSessionRelation }[]> {
  const topics = topicsWithCodeChannelsAt(place);
  // Its sessions, then its follow-ups, then the queue, as a person's stop takes
  // them.
  for (const sessionId of (await sessionsNow()).map(({ id }) => id).sort()) {
    await lockSessionForControl(tx, { sessionId, attempt });
  }
  await cancelFollowUpsOfTopics(tx, topics);
  // The queue before the topics, as a lease takes them. A turn written before
  // its topic is had here is stopped with the others; one after it finds the
  // topic hidden.
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext('conversation_turn_queue'))`,
  );
  const topicIds = rowsOf<{ id: string }>(
    await tx.execute(sql`
      SELECT id::text AS id FROM conversation_topics
      WHERE id IN (${topics}) ORDER BY id FOR UPDATE`),
  ).map((topic) => topic.id);
  await stopTopicConversationTurns(tx, place.workspaceId, topics);
  await dropTopicSummariesOfTopics(tx, topics);
  // The person goes on talking to the agent in a talk of its own.
  await endFloorsOf(tx, topics);
  // One that answered has told what came back, and is settled as any other.
  await giveUpWakesOfTurns(
    tx,
    sql`SELECT ct.id FROM conversation_turns ct
      WHERE ct.topic_id IN (${topics}) AND ct.state <> 'decided'`,
  );
  await giveUpAnswers(
    tx,
    sql`(j.input_id IN (SELECT i.id FROM conversation_inputs i
        WHERE i.topic_id IN (${topics}))
      OR j.turn_id IN (SELECT ct.id FROM conversation_turns ct
        WHERE ct.topic_id IN (${topics})))`,
  );
  await insertHiddenConversation(tx, {
    ...row,
    id,
    workspaceId: place.workspaceId,
    thread: place.thread,
    at: now,
  });
  const hidden = new Map<string, HiddenSessionRelation>();
  for (;;) {
    const found = (await sessionsNow()).filter(({ id }) => !hidden.has(id));
    const sessionIds = found.map((session) => session.id);
    await putAway(tx, {
      cause: "person_hid",
      hiddenId: id,
      sessions: found.map((session) => ({
        sessionId: session.id,
        relation: session.relation,
      })),
    });
    await stopSessionsWork(
      tx,
      sessionIds,
      { now, attempt, cause: TURN_CONVERSATION_HIDDEN_REASON },
      agentSessionStopParts,
    );
    for (const session of found) hidden.set(session.id, session.relation);
    // After the sessions, as an answer to handed work takes them.
    const ended = await stopHiddenHandoffs(tx, { topics, sessionIds });
    if (found.length === 0 && !ended) break;
  }
  const ids = [...hidden.keys()];
  await failForksOf(tx, ids);
  await cancelWaitsOf(
    tx,
    parseWorkspaceId(place.workspaceId),
    { sessionIds: ids, topicIds },
    now,
  );
  await cancelPostsOf(
    tx,
    sql`workspace_id = ${place.workspaceId}::uuid
      AND status IN ('pending', 'sending')
      AND ${postOfHidden(sql`slack_outbox`)}`,
    TURN_CONVERSATION_HIDDEN_REASON,
  );
  return [...hidden].map(([id, relation]) => ({ id, relation }));
}

/** What the record of a hiding says, or of the start of its deletion. */
export const withdrawalOf = async (
  tx: Database,
  hidden: {
    kind: ConversationWithdrawalRecord["kind"];
    at: Date;
    hiddenId: string;
    place: HidingPlace;
    reason: HiddenConversationReason;
    deleteReason: ConversationDeleteReason | null;
    /** Its deletion takes what its sessions wrote in memory too. */
    memory?: boolean;
    sessions: readonly { id: string; relation: HiddenSessionRelation }[];
  },
): Promise<Deletion> => ({
  kind: hidden.kind,
  at: hidden.at,
  workspace_id: hidden.place.workspaceId,
  hidden_id: hidden.hiddenId,
  reason: hidden.reason,
  delete_reason: hidden.deleteReason,
  ...(hidden.memory ? { delete_memory: true as const } : {}),
  session_id: hidden.place.sessionId,
  topic_id: hidden.place.topicId,
  thread: hidden.place.thread && {
    team_id: hidden.place.thread.teamId,
    channel_id: hidden.place.thread.channelId,
    thread_ts: hidden.place.thread.threadTs,
  },
  sessions: hidden.sessions.map(({ id, relation }) => ({
    session_id: id,
    relation,
  })),
  deleted_before: await deletedAt(tx, hidden.place),
});

/**
 * The requests, of `r`, for the place or a session hidden with it. One asked in
 * a code channel names the session moved there, and no topic.
 */
const requestsAt = (place: HidingPlace, sessionIds: readonly string[]): SQL =>
  sql`r.workspace_id = ${place.workspaceId}::uuid
    AND (r.topic_id IN (${topicsWithCodeChannelsAt(place)})
      OR r.session_id IN (${sessionsMovedFrom(place)})
      OR r.session_id = ANY(${`{${sessionIds.join(",")}}`}::uuid[]))`;

/** One of the workspace's requests, of `r`. */
const requestOf = (workspaceId: string, requestId: string): SQL =>
  sql`r.id = ${requestId}::uuid AND r.workspace_id = ${workspaceId}::uuid`;

type Receipt = Parameters<typeof insertPrincipalReceipt>[2];

/** The receipt of an act: ids, times and a chosen reason, no word said there. */
const receiptOf = (
  act: Pick<HidingAct, "workspaceId" | "principal">,
  operation: Receipt["operation"],
  sessionId: string | null,
  result: Receipt["result"],
) => ({
  ownerId: act.workspaceId,
  actor: receiptActorOf(act.principal),
  operation,
  targetRef: { session_id: sessionId, turn_id: null, request_id: null },
  status: "succeeded" as const,
  result,
});

const leaveReceipt = (
  tx: Database,
  act: Pick<HidingAct, "workspaceId" | "principal" | "receiptId">,
  operation: Receipt["operation"],
  sessionId: string | null,
  result: Receipt["result"],
) =>
  insertPrincipalReceipt(tx, act.principal, {
    id: act.receiptId,
    ...receiptOf(act, operation, sessionId, result),
  });

export function createPostgresConversationHiding(
  db: Database,
  records: DeletionRecords,
): ConversationHidingStore {
  // Not waited for: a hide holds without the object store, and the
  // reconciler writes the records left.
  const keep = (record: DeletionRecord | null) => {
    if (records !== "disabled" && record !== null) {
      storePendingRecord(db, records, record).catch(() => {});
    }
  };

  const shownTo = ({ viewer, all }: HidingReader) =>
    all ? sql`true` : sessionVisibleTo(db, viewer);

  const placeOf = (reader: HidingReader, ref: HidingRef) =>
    placeOfRef(db, reader.workspaceId, ref, shownTo(reader));

  /** What a request asks for; no place once it waits no more. */
  async function requested(workspaceId: string, requestId: string) {
    const [row] = rowsOf<{
      session_id: string | null;
      topic_id: string | null;
      reason: HiddenConversationReason | null;
    }>(
      await db.execute(sql`
        SELECT r.session_id::text AS session_id, r.topic_id::text AS topic_id,
          r.reason
        FROM conversation_hide_requests r
        WHERE r.state = 'waiting' AND ${requestOf(workspaceId, requestId)}`),
    );
    const id = row?.session_id ?? row?.topic_id;
    return {
      place: id ? await placeOfRef(db, workspaceId, { by: "id", id }) : null,
      reason: row?.reason ?? ("asked" as const),
      keep: new Set<string>(),
    };
  }

  async function hideAt(
    tx: Database,
    act: HidingAct,
    place: HidingPlace,
    attempt: number,
    why: { reason: HiddenConversationReason; keep: ReadonlySet<string> },
  ): Promise<{ result: HideResult; record: DeletionRecord | null }> {
    if (place.thread !== null) {
      await lockThreadHiding(tx, place.thread, "exclusive");
    }
    const before = await hidingAt(tx, place);
    if (before !== null) {
      const known = mayKnowOf(act, before, await readHidden(tx, act, before));
      return {
        result: { outcome: known ? "already_hidden" : "not_found" },
        record: null,
      };
    }
    const found = await readPlace(tx, place, act);
    if (found === null) {
      return { result: { outcome: "not_found" }, record: null };
    }
    const id = randomUUID();
    const now = await dbNow(tx);
    const { sessionId } = found;
    const { topicId } = found.conversation;
    const held = await withdraw(
      tx,
      { id, place, now, attempt },
      {
        reason: why.reason,
        userId: act.userId,
        saw: found.seen,
        sessionId,
        topicId,
      },
      async () => {
        const all = await sessionsOfPlace(tx, place, act.viewer);
        // A copy left out that the owner may not see goes with the rest, and
        // nothing says so.
        const goes = new Set(
          all
            .filter(
              (session) =>
                session.relation === "own" ||
                !session.visible ||
                !why.keep.has(session.id),
            )
            .map((session) => session.id),
        );
        // Handed work goes, or stays, with the session that handed it on.
        return all.filter(({ id, giverId }) => goes.has(giverId ?? id));
      },
    );
    await tellTalksOfTopics(tx, topicsWithCodeChannelsAt(place));
    const sessionIds = held.map((session) => session.id);
    await cancelWaitingRequests(tx, {
      sessionIds,
      now,
      principal: act.principal,
      reason: REQUEST_CANCELLED_BY_HIDING,
    });
    const settled = await settleHideRequests(
      tx,
      requestsAt(place, sessionIds),
      "hidden",
      { userId: act.userId, at: now },
    );
    await leaveReceipt(tx, act, "hide_conversation", sessionId, {
      hidden_id: id,
      topic_id: topicId,
      reason: why.reason,
      hidden_at: now.toISOString(),
    });
    await tellOfHiding(tx, {
      hiddenId: id,
      workspaceId: act.workspaceId,
      hiderId: act.userId,
      reason: why.reason,
      place,
      found,
      held,
      askers: settled.map((request) => request.requestedByUserId),
    });
    const record = await holdDeletionRecord(
      tx,
      records,
      await withdrawalOf(tx, {
        kind: "conversation_hidden",
        at: now,
        hiddenId: id,
        place: { ...place, sessionId, topicId },
        reason: why.reason,
        deleteReason: null,
        sessions: held,
      }),
    );
    return {
      result: {
        outcome: "hidden",
        hiddenId: id,
        hiddenAt: now,
      },
      record,
    };
  }

  const rowOf = (
    reader: HidingReader,
    row: ListedRow,
    found: SeenPlace | null,
  ): HiddenConversationRow => ({
    id: row.id,
    state: row.state,
    reason: row.reason,
    hiddenAt: new Date(row.hidden_at),
    hiddenByUserId: row.hidden_by_user_id,
    deleteReason: row.delete_reason,
    deleteByUserId: row.delete_by_user_id,
    deleteAfter: row.delete_after === null ? null : new Date(row.delete_after),
    deleteMemory: row.delete_after === null ? null : row.delete_memory === true,
    deletedAt: row.deleted_at === null ? null : new Date(row.deleted_at),
    deletionReleasedAt:
      row.deletion_released_at === null
        ? null
        : new Date(row.deletion_released_at),
    callableOff: row.state === "delete_scheduled" && mayCallOff(reader, row),
    nameId: found?.nameId ?? row.session_id ?? row.topic_id ?? row.id,
    conversation:
      found !== null && (reader.all || found.seen) ? found.conversation : null,
  });

  return {
    isPrimaryOwner: async ({ workspaceId, userId }) =>
      (await readRole(db, workspaceId, userId)).primaryOwner,

    async preview({ ref, ...reader }) {
      const place = await placeOf(reader, ref);
      if (place === null) return { outcome: "not_found" };
      const hidden = await hidingAt(db, place);
      if (hidden !== null) {
        return mayKnowOf(reader, hidden, await readHidden(db, reader, hidden))
          ? { outcome: "hidden", hiddenId: hidden.id }
          : { outcome: "not_found" };
      }
      const found = await readPlace(db, place, reader);
      if (found === null) return { outcome: "not_found" };
      return {
        outcome: "found",
        conversation: reader.all || found.seen ? found.conversation : null,
      };
    },

    async hide(input) {
      const { place, ...why } =
        "requestId" in input
          ? await requested(input.workspaceId, input.requestId)
          : {
              place: await placeOf(input, input.ref),
              reason: input.reason,
              keep: new Set(input.keep),
            };
      if (place === null) return { outcome: "not_found" };
      const { result, record } = await transactionWithBindingRetry(
        db,
        (tx, attempt) => hideAt(tx, input, place, attempt, why),
      );
      keep(record);
      return result;
    },

    async restore({ hiddenId, ...act }) {
      const { change, record } = await db.transaction(
        async (tx): Promise<Changed> => {
          const refused = (change: HiddenChange) => ({ change, record: null });
          const row = await lockedHidden(tx, act.workspaceId, hiddenId);
          if (row === null) return refused({ outcome: "not_found" });
          const found = await readHidden(tx, act, row);
          if (!mayKnowOf(act, row, found)) {
            return refused({ outcome: "not_found" });
          }
          if (!act.all && found?.seen !== true) {
            return refused({ outcome: "primary_owner_only" });
          }
          if (row.state !== "hidden") {
            return refused({ outcome: "wrong_state", state: row.state });
          }
          await unhide(tx, hiddenId);
          await tellTalksOfTopics(
            tx,
            topicsWithCodeChannelsAt(placeOfHidden(act.workspaceId, row)),
          );
          const now = await dbNow(tx);
          await leaveReceipt(tx, act, "restore_conversation", row.session_id, {
            hidden_id: hiddenId,
            topic_id: row.topic_id,
            hidden_at: new Date(row.hidden_at).toISOString(),
            restored_at: now.toISOString(),
          });
          return {
            change: { outcome: "done" },
            record: await holdDeletionRecord(tx, records, {
              kind: "conversation_restored",
              at: now,
              workspace_id: act.workspaceId,
              hidden_id: hiddenId,
            }),
          };
        },
      );
      keep(record);
      return change;
    },

    scheduleDeletion(act) {
      const { workspaceId, hiddenId, userId, reason, memory } = act;
      return db.transaction(async (tx) => {
        const owner = await heldOwner(tx, act);
        if (owner === null) return { outcome: "owner_only" };
        let state: HiddenConversationState = "hidden";
        const receipts = { receiptExists, insertRequestReceiptAs };
        const { outcome } = await onceProven(tx, act, receipts, async () => {
          const row = await lockedHidden(tx, workspaceId, hiddenId);
          const reader = { ...act, ...owner };
          const found = row && (await readHidden(tx, reader, row));
          if (row === null || !mayKnowOf(reader, row, found)) {
            return { outcome: "not_found", receipt: null };
          }
          state = row.state;
          if (state !== "hidden") {
            return { outcome: "wrong_state", receipt: null };
          }
          // One can join it still: a session made as the others were hidden.
          // Counted as this owner is shown them: another number would tell of
          // one they may not see.
          const shown = rowOf(reader, row, found).conversation?.sessions ?? [];
          if (shown.length !== act.sessionCount) {
            return { outcome: "sessions_changed", receipt: null };
          }
          const held = (await hiddenWith(tx, hiddenId)).map(({ id }) => id);
          const now = await dbNow(tx);
          const after = new Date(
            now.getTime() + CONVERSATION_DELETE_AFTER_DAYS * DAY_MS,
          );
          await setHiddenDeletion(tx, hiddenId, {
            state: "delete_scheduled",
            reason,
            userId,
            after,
            memory,
          });
          if (!owner.all) {
            await tellOfBooking(tx, {
              workspaceId,
              hiddenId,
              bookerId: userId,
              reason,
              after,
              memory,
              place: placeOfHidden(workspaceId, row),
              found: await readHidden(tx, { ...act, all: true }, row),
            });
          }
          return {
            outcome: "done",
            receipt: {
              requestId: parseRequestId(act.principal.requestId),
              ...receiptOf(
                act,
                "schedule_conversation_deletion",
                row.session_id,
                {
                  hidden_id: hiddenId,
                  topic_id: row.topic_id,
                  // By what the owner was shown it by.
                  name_id: rowOf(reader, row, found).nameId,
                  reason,
                  delete_memory: memory,
                  scheduled_at: now.toISOString(),
                  delete_after: after.toISOString(),
                  unsettled_work: await leftUnsettled(tx, held),
                },
              ),
            },
          };
        });
        return outcome === "wrong_state" ? { outcome, state } : { outcome };
      });
    },

    async cancelDeletion({ hiddenId, ...act }) {
      const { change, record } = await db.transaction(
        async (tx): Promise<Changed> => {
          const refused = (change: HiddenChange) => ({ change, record: null });
          const owner = await heldOwner(tx, act);
          if (owner === null) return refused({ outcome: "owner_only" });
          const row = await lockedHidden(tx, act.workspaceId, hiddenId);
          const reader = { ...act, ...owner };
          if (
            row === null ||
            !mayKnowOf(reader, row, await readHidden(tx, reader, row))
          ) {
            return refused({ outcome: "not_found" });
          }
          const now = await dbNow(tx);
          // Once the days are over it may have begun, and its record be stored.
          if (
            row.state !== "delete_scheduled" ||
            row.delete_after === null ||
            new Date(row.delete_after) <= now
          ) {
            return refused({ outcome: "wrong_state", state: row.state });
          }
          const booker = row.delete_by_user_id;
          if (!mayCallOff(reader, row)) {
            return refused({ outcome: "scheduled_by_another" });
          }
          await clearHiddenDeletion(tx, hiddenId);
          // One who is an owner no more has no list to find it in.
          if (booker !== act.userId && booker !== null && bookerOwns(row)) {
            await tellOfCancelling(tx, {
              workspaceId: act.workspaceId,
              hiddenId,
              bookerId: booker,
              receiptId: act.receiptId,
              nameId: row.session_id ?? row.topic_id ?? hiddenId,
            });
          }
          await leaveReceipt(
            tx,
            act,
            "cancel_conversation_deletion",
            row.session_id,
            {
              hidden_id: hiddenId,
              topic_id: row.topic_id,
              cancelled_at: now.toISOString(),
            },
          );
          return {
            change: { outcome: "done" },
            record: await holdDeletionRecord(tx, records, {
              kind: "conversation_deletion_cancelled",
              at: now,
              workspace_id: act.workspaceId,
              hidden_id: hiddenId,
            }),
          };
        },
      );
      keep(record);
      return change;
    },

    async list({ cursor, limit, ...reader }) {
      const items: { row: HiddenConversationRow; at: string }[] = [];
      let after: CreatedAtCursor | null =
        cursor === undefined ? null : decodeCreatedAtCursor(cursor);
      // A row the reader may not know of is passed over, so a page is filled
      // from the next ones.
      for (;;) {
        const rows: ListedRow[] = rowsOf<ListedRow>(
          await db
            .execute(sql`${HIDDEN_ROW}
              WHERE hc.workspace_id = ${reader.workspaceId}::uuid
                AND hc.state <> 'deleted'
                ${
                  after === null
                    ? sql``
                    : sql`AND (hc.hidden_at, hc.id)
                        < (${after.created_at}::timestamptz, ${after.id}::uuid)`
                }
              ORDER BY hc.hidden_at DESC, hc.id DESC LIMIT ${limit + 1}`)
            .catch(rethrowCursorCastError),
        );
        const read = await Promise.all(
          rows.map((row) => readHidden(db, reader, row)),
        );
        for (const [n, row] of rows.entries()) {
          const found = read[n] ?? null;
          if (!mayKnowOf(reader, row, found)) continue;
          items.push({
            row: rowOf(reader, row, found),
            at: row.hidden_at_text,
          });
        }
        const last = rows.at(-1);
        if (rows.length <= limit || items.length > limit || !last) break;
        after = { created_at: last.hidden_at_text, id: last.id };
      }
      const page = items.slice(0, limit);
      const last = page.at(-1);
      return {
        items: page.map((item) => item.row),
        nextCursor:
          items.length > limit && last !== undefined
            ? encodeCreatedAtCursor({ created_at: last.at, id: last.row.id })
            : null,
      };
    },

    async find({ hiddenId, ...reader }) {
      const row = await hiddenById(db, reader.workspaceId, hiddenId);
      if (row === null) return null;
      const found = await readHidden(db, reader, row);
      return mayKnowOf(reader, row, found) ? rowOf(reader, row, found) : null;
    },

    tellsPrimaryOwner: (workspaceId) =>
      noticesReachPrimaryOwner(db, workspaceId),

    async requests(workspaceId) {
      return rowsOf<{
        id: string;
        requested_by_user_id: string;
        requested_at: Date | string;
        reason: "sensitive" | "mistake" | "other" | null;
      }>(
        await db.execute(sql`
          SELECT id, requested_by_user_id, requested_at, reason
          FROM conversation_hide_requests
          WHERE workspace_id = ${workspaceId}::uuid AND state = 'waiting'
          ORDER BY requested_at, id`),
      ).map((row) => ({
        id: row.id,
        requestedByUserId: row.requested_by_user_id,
        requestedAt: new Date(row.requested_at),
        reason: row.reason,
      }));
    },

    async refuse({ requestId, ...act }) {
      const { place } = await requested(act.workspaceId, requestId);
      if (place === null) return false;
      return db.transaction(async (tx) => {
        const [refused] = await settleHideRequests(
          tx,
          requestOf(act.workspaceId, requestId),
          "refused",
          { userId: act.userId, at: await dbNow(tx) },
        );
        if (refused === undefined) return false;
        // By the request alone: the owner may not know which conversation.
        await leaveReceipt(tx, act, "refuse_hide_request", null, {
          hide_request_id: requestId,
          requested_by: refused.requestedByUserId,
        });
        await tellOfRefusal(
          tx,
          {
            id: requestId,
            workspaceId: act.workspaceId,
            askerId: refused.requestedByUserId,
          },
          place,
          await sessionsOfPlace(tx, place, act.viewer),
        );
        return true;
      });
    },

    ...createPostgresHideAsks(db),
  };
}

/** The store's part a conversation's own person uses; it writes no record. */
export function createPostgresHideAsks(db: Database): ConversationHideAsks {
  const withdraw: ConversationHideAsks["withdraw"] = async (asked) => {
    const gone = await settleHideRequests(
      db,
      sql`${requestOf(asked.workspaceId, asked.requestId)}
        AND r.requested_by_user_id = ${asked.userId}::uuid`,
      "cancelled",
      { userId: asked.userId, at: await dbNow(db) },
    );
    return gone.length > 0;
  };
  return {
    async toldOf({ workspaceId, userId, viewer, ref }) {
      const none = {
        mayAsk: false,
        request: null,
        inCodeChannel: await inCodeChannel(db, workspaceId, ref),
        hidden: null,
      };
      const place = await placeOfRef(db, workspaceId, ref);
      if (place === null) return none;
      const row = await hidingAt(db, place);
      if (row === null) {
        if (!(await startedBy(db, place, userId))) return none;
        return {
          ...none,
          mayAsk: true,
          request: await askedAt(db, place, userId),
        };
      }
      const found = await readHidden(
        db,
        { workspaceId, viewer, all: false },
        row,
      );
      // One of its people, or of a copy hidden with it.
      if (!found?.seen && !found?.conversation.sessions.length) return none;
      return {
        ...none,
        hidden: {
          hiddenAt: new Date(row.hidden_at),
          requestedAt:
            (await askedAt(db, place, userId, row.hidden_at_text))
              ?.requestedAt ?? null,
          restoredBy: row.hider_saw ? "owner" : "primary_owner",
          deletion:
            row.state === "deleting" || row.state === "deleted"
              ? row.state
              : null,
          inSlack: row.slack_thread_ts !== null,
        },
      };
    },

    async ask({ workspaceId, userId, ref, reason, requestId }) {
      const own = await placeOfRef(db, workspaceId, ref);
      if (
        own === null ||
        !(await startedBy(db, own, userId)) ||
        (await hidingAt(db, own)) !== null
      ) {
        return null;
      }
      return db.transaction(async (tx) => {
        await insertHideRequest(tx, {
          id: requestId,
          workspaceId,
          sessionId: own.sessionId,
          topicId: own.topicId,
          userId,
          reason,
        });
        const waiting = await askedAt(tx, own, userId);
        // Not of one that waited before.
        if (waiting?.id === requestId) {
          await tellOfRequest(tx, {
            id: requestId,
            workspaceId,
            askerId: userId,
            reason,
          });
        }
        return waiting;
      });
    },

    withdraw,

    async withdrawAt({ workspaceId, userId, ref }) {
      const place = await placeOfRef(db, workspaceId, ref);
      if (place === null) return null;
      const waiting = await askedAt(db, place, userId);
      if (
        waiting !== null &&
        (await withdraw({ workspaceId, userId, requestId: waiting.id }))
      ) {
        return "withdrawn";
      }
      const [last] = rowsOf<{
        state: Exclude<ConversationHideRequestState, "waiting">;
      }>(
        await db.execute(sql`
          SELECT r.state FROM conversation_hide_requests r
          WHERE ${requestsAt(place, place.sessionId === null ? [] : [place.sessionId])}
            AND r.requested_by_user_id = ${userId}::uuid
            AND r.state <> 'waiting'
          ORDER BY r.requested_at DESC LIMIT 1`),
      );
      return last?.state ?? null;
    },
  };
}

/** The hidden conversation, with its thread and its row held. */
export async function lockedHidden(
  tx: Database,
  workspaceId: string,
  hiddenId: string,
): Promise<ListedRow | null> {
  const row = await hiddenById(tx, workspaceId, hiddenId);
  if (row === null) return null;
  const { thread } = placeOfHidden(workspaceId, row);
  if (thread !== null) await lockThreadHiding(tx, thread, "exclusive");
  await tx.execute(sql`
    SELECT 1 FROM hidden_conversations WHERE id = ${hiddenId}::uuid FOR UPDATE`);
  return hiddenById(tx, workspaceId, hiddenId);
}

async function unhide(tx: Database, hiddenId: string): Promise<void> {
  await deleteHiddenConversation(tx, hiddenId);
  await bringBack(tx, { cause: "person_hid", hiddenId });
}

/**
 * Whether the person started the conversation: who wrote its thread's first
 * message, agent called or not, or asked the first turn there, or whose DM or
 * session it is.
 */
async function startedBy(
  db: Database,
  place: HidingPlace,
  userId: string,
): Promise<boolean> {
  const [row] = rowsOf<{ mine: boolean }>(
    await db.execute(sql`
      SELECT EXISTS (SELECT 1 FROM slack_post_authors post
          JOIN linked_accounts la ON la.provider = 'slack'
            AND la.workspace_id = post.workspace_id
            AND la.external_tenant = post.team_id
            AND la.external_user_id = post.author_id
          WHERE post.workspace_id = ${place.workspaceId}::uuid
            AND post.team_id = ${place.thread?.teamId ?? null}
            AND post.channel_id = ${place.thread?.channelId ?? null}
            AND post.ts = ${place.thread?.threadTs ?? null}
            AND post.author_kind = 'slack_user' AND la.status <> 'revoked'
            AND la.user_id = ${userId}::uuid)
        OR coalesce(
        (SELECT CASE WHEN c.kind = 'dm' THEN c.person_user_id = ${userId}::uuid
            ELSE ct.requester_kind = 'user' AND ct.requester_id = ${userId} END
          FROM conversation_turns ct
          JOIN conversations c ON c.id = ct.conversation_id
          WHERE ct.topic_id IN (${topicsAt(place)})
          ORDER BY ct.created_at, ct.id LIMIT 1),
        (SELECT s.created_by_user_id = ${userId}::uuid FROM sessions s
          WHERE s.id = ${place.sessionId}::uuid
            AND s.id IN (${sessionsWhereItBegan(place)}))) AS mine`),
  );
  return row?.mine === true;
}

/**
 * The person's request for the place: the one that waits, or with
 * `hiddenAt` the one that hiding settled.
 */
async function askedAt(
  db: Database,
  place: HidingPlace,
  userId: string,
  hiddenAt?: string,
) {
  const [row] = rowsOf<{ id: string; requested_at: Date | string }>(
    await db.execute(sql`
      SELECT r.id, r.requested_at FROM conversation_hide_requests r
      WHERE ${requestsAt(place, place.sessionId === null ? [] : [place.sessionId])}
        AND r.requested_by_user_id = ${userId}::uuid
        AND ${
          hiddenAt === undefined
            ? sql`r.state = 'waiting'`
            : sql`r.state = 'hidden' AND r.settled_at >= ${hiddenAt}::timestamptz`
        }
      ORDER BY r.requested_at DESC LIMIT 1`),
  );
  return row === undefined
    ? null
    : { id: row.id, requestedAt: new Date(row.requested_at) };
}

/** Why a record of a hiding is not carried out again. */
export type WithdrawalUnkept =
  | "other_workspace"
  | "place_deleted"
  | "hidden_since";

/**
 * Hides again, in a restored database, what an owner had hidden: by no one,
 * as its record names no one. False when it was already.
 */
export function hideConversationAgain(
  db: Database,
  record: ConversationWithdrawalRecord,
): Promise<boolean | WithdrawalUnkept> {
  return transactionWithBindingRetry(db, async (tx, attempt) => {
    const unkept = await withdrawalUnkept(tx, record);
    if (unkept !== null) return unkept;
    if (!(await claimDeletionRecord(tx, record))) return false;
    await withdrawAgain(tx, record, attempt);
    return true;
  });
}

const placeOfRecord = (record: ConversationWithdrawalRecord): HidingPlace => ({
  workspaceId: record.workspace_id,
  thread: record.thread && {
    teamId: record.thread.team_id,
    channelId: record.thread.channel_id,
    threadTs: record.thread.thread_ts,
  },
  topicId: record.topic_id,
  sessionId: record.session_id,
});

/** What else is hidden at the place the record names. */
const hiddenBefore = async (
  tx: Database,
  record: ConversationWithdrawalRecord,
) =>
  rowsOf<HiddenRow & { begun: boolean }>(
    await tx.execute(sql`
      SELECT hc.*, hc.state IN ('deleting', 'deleted') AS begun
      FROM hidden_conversations hc
      WHERE ${ofPlace(placeOfRecord(record))}
        AND hc.id <> ${record.hidden_id}::uuid`),
  );

/**
 * Null for a record that can be carried out. Not when a session or the topic
 * it names is another workspace's, nor when a conversation is being deleted at
 * its place that the record does not say was deleted before, or one was hidden
 * there after the record was made: that one stays, and nothing of the record's
 * joins it.
 */
export async function withdrawalUnkept(
  tx: Database,
  record: ConversationWithdrawalRecord,
): Promise<WithdrawalUnkept | null> {
  if (await ofOtherWorkspace(tx, record)) return "other_workspace";
  const others = (await hiddenBefore(tx, record)).filter(
    ({ id }) => !record.deleted_before.includes(id),
  );
  if (others.some(({ begun }) => begun)) return "place_deleted";
  return others.some(
    ({ hidden_at }) => new Date(hidden_at) > new Date(record.at),
  )
    ? "hidden_since"
    : null;
}

async function ofOtherWorkspace(
  tx: Database,
  record: ConversationWithdrawalRecord,
): Promise<boolean> {
  const ids = record.sessions.map((session) => session.session_id);
  const found = rowsOf(
    await tx.execute(sql`
      SELECT 1 FROM sessions WHERE id = ANY(${`{${ids.join(",")}}`}::uuid[])
        AND workspace_id <> ${record.workspace_id}::uuid
      UNION ALL
      SELECT 1 FROM conversation_topics WHERE id = ${record.topic_id}::uuid
        AND workspace_id <> ${record.workspace_id}::uuid
      LIMIT 1`),
  );
  return found.length > 0;
}

/**
 * Leaves the conversation of the record hidden, if it is not by now. An
 * earlier hiding of its place had ended by then, so it ends here too, also
 * where no other record says that it did: it was deleted if this one says so,
 * else brought back.
 */
export async function withdrawAgain(
  tx: Database,
  record: ConversationWithdrawalRecord,
  attempt: number,
): Promise<void> {
  const workspaceId = record.workspace_id;
  if ((await hiddenById(tx, workspaceId, record.hidden_id)) !== null) return;
  const place = placeOfRecord(record);
  if (place.thread !== null) {
    await lockThreadHiding(tx, place.thread, "exclusive");
  }
  const now = new Date(record.at);
  for (const before of await hiddenBefore(tx, record)) {
    if (before.begun) continue;
    if (record.deleted_before.includes(before.id)) {
      await setHiddenDeletion(tx, before.id, {
        state: "deleting",
        reason: before.delete_reason ?? "other",
        userId: before.delete_by_user_id,
        after: now,
        memory: before.delete_memory === true,
      });
    } else {
      await unhide(tx, before.id);
    }
  }
  const relations = new Map(
    record.sessions.map((session) => [session.session_id, session.relation]),
  );
  // Those of them the backup has.
  const there = rowsOf<{ id: string }>(
    await tx.execute(sql`
      SELECT ${sessions.id}::text AS id FROM ${sessions}
      WHERE ${sessions.id} = ANY(${`{${[...relations.keys()].join(",")}}`}::uuid[])`),
  ).map(({ id }) => ({ id, relation: relations.get(id) ?? "own" }));
  await withdraw(
    tx,
    { id: record.hidden_id, place, now, attempt },
    {
      reason: record.reason,
      userId: null,
      saw: false,
      sessionId: record.session_id,
      topicId: record.topic_id,
    },
    async () => there,
  );
  const asked = requestsAt(
    place,
    there.map((session) => session.id),
  );
  await settleHideRequests(
    tx,
    sql`${asked} AND r.requested_at <= ${record.at}::timestamptz`,
    "hidden",
    { userId: null, at: now },
  );
}

/**
 * Brings back, in a restored database, what an owner had, or calls off the
 * deletion the primary owner had.
 */
export function restoreConversationAgain(
  db: Database,
  record: ConversationReturnRecord,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    if (!(await claimDeletionRecord(tx, record))) return false;
    if (record.kind === "conversation_restored") {
      await unhide(tx, record.hidden_id);
    } else {
      const row = await lockedHidden(tx, record.workspace_id, record.hidden_id);
      if (row?.state === "delete_scheduled") {
        await clearHiddenDeletion(tx, record.hidden_id);
      }
    }
    return true;
  });
}
