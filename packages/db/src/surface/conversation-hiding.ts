import { randomUUID } from "node:crypto";
import {
  CONVERSATION_DELETE_AFTER_DAYS,
  type ConversationDeleteReason,
  type HiddenConversationReason,
  type HiddenConversationState,
  type HiddenSessionRelation,
  parseWorkspaceId,
  relationHolds,
  TURN_CONVERSATION_HIDDEN_REASON,
} from "@werft-ai/contracts";
import {
  asksWrittenReason,
  type ChannelOwners,
  type ConversationActor,
  type ConversationHidingStore,
  type ConversationParties,
  type ConversationReturnRecord,
  type ConversationWithdrawalRecord,
  conversationRefusal,
  copyGoesWith,
  type Deletion,
  type DeletionRecord,
  type DeletionRecords,
  type HiddenChange,
  type HiddenConversationRow,
  type HideResult,
  type HidingAct,
  type HidingReader,
  type HidingRef,
  type HidingRefused,
  type HidingRights,
  listsHidden,
  mayCallOff,
  REQUEST_CANCELLED_BY_HIDING,
  receiptActorOf,
  type SessionViewer,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  lockPeople,
  lockPrimaryOwner,
  readRole,
  sessionStarter,
  sessionVisibleTo,
} from "../access-control/index.ts";
import { transactionWithBindingRetry } from "../control-shared.ts";
import {
  cancelFollowUpsOfTopics,
  clearHiddenDeletion,
  deleteHiddenConversation,
  dropTopicSummariesOfTopics,
  endFloorsOf,
  hiddenInSlack,
  insertHiddenConversation,
  lockThreadHiding,
  resumeClosedTalk,
  setHiddenDeletion,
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
  lockSessionForControl,
  moveHidden,
  putAway,
  stopSessionsWork,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { cancelWaitsOf } from "../waits/index.ts";
import type { ChannelOwnersOf } from "./channel-owners.ts";
import { agentSessionStopParts, cancelPostsOf } from "./channel-stop.ts";
import { postOfHidden } from "./hidden-threads.ts";
import {
  tellOfBooking,
  tellOfCancelling,
  tellOfHiding,
} from "./hiding-notices.ts";
import {
  copiesAmong,
  type HidingPlace,
  heldAt,
  holdsAnything,
  leftUnsettled,
  placeOfRef,
  readPlace,
  type SeenPlace,
  sessionsOfPlace,
  topicsWithCodeChannelsAt,
} from "./hiding-places.ts";
import { giveUpAnswers } from "./m1-judgments.ts";

// Hiding a conversation, bringing it back, and booking its deletion. Nothing
// of the conversation is written or deleted here but what was still to run.

/** What came of an act, and the records of it still to be written. */
type Acted<T> = { result: T; records: (DeletionRecord | null)[] };

const DAY_MS = 24 * 60 * 60_000;

/** Kept where nobody is asked why. An earlier release reads it. */
const NO_REASON = "other" satisfies HiddenConversationReason;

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
  delete_after: Date | string | null;
  deleted_at: Date | string | null;
  deletion_released_at: Date | string | null;
};

const HIDDEN_ROW = sql`SELECT hc.*, hc.hidden_at::text AS hidden_at_text
  FROM hidden_conversations hc`;

const begun = ({ state }: Pick<HiddenRow, "state">) =>
  state === "deleting" || state === "deleted";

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
 * The hiding of the place, or else the one of another conversation the session
 * it was found by went with (`far`), until that one is deleted and the session
 * with it. A deletion carried out is the place's until something is there that
 * it did not take, as where an earlier release, which knows of no hiding, had
 * run since.
 */
async function hidingAt(
  db: Database,
  place: HidingPlace,
): Promise<(HiddenRow & { far: boolean; stands_in_slack: boolean }) | null> {
  const at = ofPlace(place);
  const holds = sql`hc.id = ANY(ARRAY(SELECT hs.hidden_id
    FROM hidden_sessions hs WHERE hs.session_id = ${place.sessionId}::uuid))`;
  const [row] = rowsOf<
    HiddenRow & { ended: boolean; far: boolean; stands_in_slack: boolean }
  >(
    await db.execute(sql`
      SELECT * FROM (
        SELECT hc.*, hc.hidden_at::text AS hidden_at_text,
          ${hiddenInSlack} AS stands_in_slack,
          hc.state = 'deleted' AND NOT ${holds} AS ended,
          (${at}) IS NOT TRUE AS far, ${holds} AS held
        FROM hidden_conversations hc WHERE (${at}) OR ${holds}
      ) found
      ORDER BY ended, far, held DESC, hidden_at DESC LIMIT 1`),
  );
  if (row === undefined) return null;
  if (row.ended && (await holdsAnything(db, place))) return null;
  return { ...row, far: row.far && row.state !== "deleted" };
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
): Promise<HiddenRow | null> {
  const [row] = rowsOf<HiddenRow>(
    await db.execute(sql`${HIDDEN_ROW}
      WHERE hc.id = ${hiddenId}::uuid
        AND hc.workspace_id = ${workspaceId}::uuid`),
  );
  return row ?? null;
}

/** `readPlace` of a hidden conversation, by the sessions hidden with it. */
const readHidden = async (
  db: Database,
  { workspaceId, viewer }: Pick<HidingReader, "workspaceId" | "viewer">,
  row: HiddenRow,
): Promise<SeenPlace | null> =>
  readPlace(
    db,
    placeOfHidden(workspaceId, row),
    viewer,
    await hiddenWith(db, row.id),
  );

/**
 * What is at the place, hidden or not. One hidden with another conversation is
 * still a conversation of its own, and nothing here is of that other.
 */
async function lookAt(db: Database, reader: HidingReader, place: HidingPlace) {
  const row = await hidingAt(db, place);
  return {
    row,
    found:
      row === null || row.far
        ? await readPlace(db, place, reader.viewer)
        : await readHidden(db, reader, row),
  };
}

/** What the person is to the workspace. */
type Standing = Pick<ConversationActor, "owner" | "primaryOwner">;

async function standingOf(
  db: Database,
  { workspaceId, userId }: HidingReader,
): Promise<Standing> {
  const { role, primaryOwner } = await readRole(db, workspaceId, userId);
  return { owner: relationHolds("workspace", role, "owner"), primaryOwner };
}

/** `standingOf`, held to the end of the transaction. */
async function heldStanding(
  tx: Database,
  { workspaceId, userId }: Pick<HidingReader, "workspaceId" | "userId">,
): Promise<Standing> {
  const [person] = await lockPeople(tx, workspaceId, [userId]);
  if (!person?.live || !relationHolds("workspace", person.role, "owner")) {
    return { owner: false, primaryOwner: false };
  }
  return {
    owner: true,
    primaryOwner: await lockPrimaryOwner(tx, workspaceId, userId),
  };
}

type Judged = {
  parties: ConversationParties;
  actor: ConversationActor;
  rights: HidingRights;
};

const partiesOf = (
  { between }: Pick<SeenPlace, "between">,
  channelOwners: ChannelOwners = "unknown",
): ConversationParties =>
  between.kind === "team"
    ? {
        kind: "team",
        channelOwners: between.channel === null ? null : channelOwners,
      }
    : between;

/** What the person may do to the conversation as `found` has it. */
function judge(
  reader: Pick<HidingReader, "userId">,
  standing: Standing,
  found: SeenPlace,
  channelOwners?: ChannelOwners,
): Judged {
  const parties = partiesOf(found, channelOwners);
  const actor = { userId: reader.userId, ...standing, sees: found.seen };
  return {
    parties,
    actor,
    rights: {
      hide: conversationRefusal("hide", parties, actor),
      delete: conversationRefusal("delete", parties, actor),
      writtenReason: asksWrittenReason(parties),
    },
  };
}

const bookingOf = (row: HiddenRow) =>
  row.state === "hidden" ? null : { bookedBy: row.delete_by_user_id };

const callableOff = ({ parties, actor }: Judged, row: HiddenRow) =>
  row.state === "delete_scheduled" &&
  mayCallOff(parties, actor, { bookedBy: row.delete_by_user_id });

/**
 * Whether the booking alone put it out of sight, so that calling it off shows
 * it again: what no owner sees and is no one person's, which nobody could
 * bring back. Of a shared session the time tells it from one hidden before,
 * which an earlier release let an owner do who did not see it.
 */
const hiddenByBooking = (row: HiddenRow, { between, inTeamTalk }: SeenPlace) =>
  row.state === "delete_scheduled" &&
  row.delete_after !== null &&
  row.hidden_by_user_id !== null &&
  !row.hider_saw &&
  (inTeamTalk ||
    (between.kind === "shared" &&
      new Date(row.delete_after).getTime() -
        new Date(row.hidden_at).getTime() ===
        CONVERSATION_DELETE_AFTER_DAYS * DAY_MS));

/**
 * Whether the person may know that it is hidden: it is listed, or theirs to
 * act on. The list has one hidden with another conversation as that other.
 */
const knowsHidden = (judged: Judged, row: HiddenRow & { far?: boolean }) =>
  judged.rights.hide === null ||
  judged.rights.delete === null ||
  (row.far !== true &&
    (listsHidden(judged.parties, judged.actor, bookingOf(row)) ||
      callableOff(judged, row)));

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
  return stopHidden(tx, { id, place, now, attempt }, topicIds, sessionsNow);
}

/**
 * Hides with the conversation those of the sessions `sessionsNow` answers that
 * are not yet, once it is hidden itself, and stops what runs in them.
 */
async function hideAlso(
  tx: Database,
  hiding: Hiding,
  sessionsNow: () => Promise<
    readonly { id: string; relation: HiddenSessionRelation }[]
  >,
): Promise<{ id: string; relation: HiddenSessionRelation }[]> {
  const had = new Set((await hiddenWith(tx, hiding.id)).map(({ id }) => id));
  const more = async () =>
    (await sessionsNow()).filter((session) => !had.has(session.id));
  for (const sessionId of (await more()).map(({ id }) => id).sort()) {
    await lockSessionForControl(tx, { sessionId, attempt: hiding.attempt });
  }
  return stopHidden(tx, hiding, [], more);
}

/** Puts the sessions away with the hiding and stops them; answers each. */
async function stopHidden(
  tx: Database,
  { id, place, now, attempt }: Hiding,
  topicIds: string[],
  sessionsNow: () => Promise<
    readonly { id: string; relation: HiddenSessionRelation }[]
  >,
): Promise<{ id: string; relation: HiddenSessionRelation }[]> {
  const topics = topicsWithCodeChannelsAt(place);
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
    sessions: readonly { id: string; relation: HiddenSessionRelation }[];
  },
): Promise<Deletion> => ({
  kind: hidden.kind,
  at: hidden.at,
  workspace_id: hidden.place.workspaceId,
  hidden_id: hidden.hiddenId,
  reason: hidden.reason,
  delete_reason: hidden.deleteReason,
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
 * Takes the copies for which `goes` does not hold, each with the work it
 * handed on, out of the hiding into one of their own, named by the copy's
 * session: they stay hidden, for others to bring back. Answers the new ones.
 */
async function splitCopies(
  tx: Database,
  { workspaceId, viewer }: Pick<HidingReader, "workspaceId" | "viewer">,
  row: HiddenRow,
  goes: (copy: Awaited<ReturnType<typeof copiesAmong>>[number]) => boolean,
  now: Date,
): Promise<{ hiddenId: string; sessionIds: string[] }[]> {
  const copies = await copiesAmong(tx, await hiddenWith(tx, row.id), viewer);
  const made: { hiddenId: string; sessionIds: string[] }[] = [];
  for (const copy of copies) {
    if (copy.giverId !== undefined || goes(copy)) continue;
    const sessionIds = copies
      .filter(({ id, giverId }) => (giverId ?? id) === copy.id)
      .map(({ id }) => id);
    // One hidden on its own before, or deleted on its own since.
    const [own] = rowsOf<{ id: string }>(
      await tx.execute(sql`
        SELECT hc.id::text AS id FROM hidden_conversations hc
        WHERE hc.session_id = ${copy.id}::uuid AND hc.topic_id IS NULL
          AND hc.slack_thread_ts IS NULL`),
    );
    const hiddenId = own?.id ?? randomUUID();
    if (own === undefined) {
      await insertHiddenConversation(tx, {
        id: hiddenId,
        workspaceId,
        sessionId: copy.id,
        topicId: null,
        thread: null,
        reason: row.reason,
        userId: null,
        saw: false,
        at: now,
      });
      made.push({ hiddenId, sessionIds });
    }
    await moveHidden(tx, { from: row.id, to: hiddenId, sessionIds });
  }
  return made;
}

/** Whether the copy is of the conversation's kind, whoever sees it. */
const sameKind =
  (parties: ConversationParties) =>
  (copy: { personal: boolean; personUserId: string | null }) =>
    copyGoesWith(parties, { ...copy, sees: true });

type Receipt = Parameters<typeof insertPrincipalReceipt>[2];

/** The receipt of an act: ids, times and a chosen reason, no word said there. */
const leaveReceipt = (
  tx: Database,
  act: Pick<HidingAct, "workspaceId" | "principal" | "receiptId">,
  operation: Receipt["operation"],
  sessionId: string | null,
  result: Receipt["result"],
) =>
  insertPrincipalReceipt(tx, act.principal, {
    id: act.receiptId,
    ownerId: act.workspaceId,
    actor: receiptActorOf(act.principal),
    operation,
    targetRef: { session_id: sessionId, turn_id: null, request_id: null },
    status: "succeeded",
    result,
  });

const refused = (refusal: HidingRefused): Acted<HidingRefused> => ({
  result: refusal,
  records: [],
});
const NOT_THERE = refused({ outcome: "refused", refusal: "not_found" });

export function createPostgresConversationHiding(
  db: Database,
  records: DeletionRecords,
  /** Absent, nobody is taken to know who is in a private channel. */
  channelOwners: ChannelOwnersOf = async () => "unknown",
): ConversationHidingStore {
  /**
   * Commits the act, then writes its records. Not waited for: it holds
   * without the object store, and the reconciler writes the records left.
   */
  async function acted<T>(
    work: (tx: Database, attempt: number) => Promise<Acted<T>>,
  ): Promise<T> {
    const { result, records: held } = await transactionWithBindingRetry(
      db,
      work,
    );
    for (const record of held) {
      if (records !== "disabled" && record !== null) {
        storePendingRecord(db, records, record).catch(() => {});
      }
    }
    return result;
  }

  const placeOf = (reader: HidingReader, ref: HidingRef) =>
    placeOfRef(
      db,
      reader.workspaceId,
      ref,
      sessionVisibleTo(db, reader.viewer),
    );

  /**
   * Who is in the conversation's private channel, for an owner outside it.
   * Asked of Slack, so before the transaction that acts on the answer.
   */
  async function ownersIn(
    reader: HidingReader,
    { owner }: Standing,
    found: SeenPlace,
  ): Promise<ChannelOwners> {
    const { between, seen } = found;
    return owner && !seen && between.kind === "team" && between.channel !== null
      ? channelOwners({ workspaceId: reader.workspaceId, ...between.channel })
      : "unknown";
  }

  /** The conversation out of sight from here on, with its sessions `goes` holds. */
  async function takeOut(
    tx: Database,
    act: HidingAct,
    { place, now, attempt }: Omit<Hiding, "id">,
    found: SeenPlace,
    sessionsNow: Parameters<typeof withdraw>[3],
  ) {
    const id = randomUUID();
    const { sessionId } = found;
    const { topicId } = found.conversation;
    const held = await withdraw(
      tx,
      { id, place, now, attempt },
      {
        reason: NO_REASON,
        userId: act.userId,
        saw: found.seen,
        sessionId,
        topicId,
      },
      sessionsNow,
    );
    await tellTalksOfTopics(tx, topicsWithCodeChannelsAt(place));
    return { id, place: { ...place, sessionId, topicId }, held };
  }

  const cancelRequests = (
    tx: Database,
    act: HidingAct,
    sessions: readonly { id: string }[],
    now: Date,
  ) =>
    cancelWaitingRequests(tx, {
      sessionIds: sessions.map(({ id }) => id),
      now,
      principal: act.principal,
      reason: REQUEST_CANCELLED_BY_HIDING,
    });

  /** The record that the conversation is hidden with these sessions. */
  const recordHiding = async (
    tx: Database,
    hidden: Omit<
      Parameters<typeof withdrawalOf>[1],
      "kind" | "reason" | "deleteReason"
    >,
  ) =>
    holdDeletionRecord(
      tx,
      records,
      await withdrawalOf(tx, {
        ...hidden,
        kind: "conversation_hidden",
        reason: NO_REASON,
        deleteReason: null,
      }),
    );

  const recordSplit = (
    tx: Database,
    workspaceId: string,
    split: Awaited<ReturnType<typeof splitCopies>>,
    at: Date,
  ) =>
    Promise.all(
      split.map(({ hiddenId, sessionIds }) =>
        recordHiding(tx, {
          at,
          hiddenId,
          place: {
            workspaceId,
            thread: null,
            topicId: null,
            sessionId: sessionIds[0] ?? null,
          },
          sessions: sessionIds.map((id) => ({ id, relation: "own" })),
        }),
      ),
    );

  const rowOf = (
    row: HiddenRow,
    found: SeenPlace,
    judged: Judged,
  ): HiddenConversationRow => ({
    id: row.id,
    state: row.state,
    hiddenAt: new Date(row.hidden_at),
    // A person hides their own, so who did says whose it is.
    hiddenByUserId: found.seen ? row.hidden_by_user_id : null,
    deleteReason: row.delete_reason,
    deleteByUserId: row.delete_by_user_id,
    deleteAfter: row.delete_after === null ? null : new Date(row.delete_after),
    deletedAt: row.deleted_at === null ? null : new Date(row.deleted_at),
    deletionReleasedAt:
      row.deletion_released_at === null
        ? null
        : new Date(row.deletion_released_at),
    rights: judged.rights,
    callableOff: callableOff(judged, row),
    returnsWhenCalledOff: hiddenByBooking(row, found),
    nameId: found.nameId,
    conversation: found.seen ? found.conversation : null,
  });

  return {
    async preview({ ref, ...reader }) {
      const place = await placeOf(reader, ref);
      if (place === null) return { outcome: "not_found" };
      const { row, found } = await lookAt(db, reader, place);
      if (found === null) return { outcome: "not_found" };
      const standing = await standingOf(db, reader);
      const judged = judge(
        reader,
        standing,
        found,
        await ownersIn(reader, standing, found),
      );
      const known = row !== null && knowsHidden(judged, row);
      if (known && !row.far) return { outcome: "hidden", hiddenId: row.id };
      const { rights } = judged;
      if (
        (rights.hide === "not_found" && rights.delete === "not_found") ||
        (known && begun(row))
      ) {
        return { outcome: "not_found" };
      }
      const conversation =
        (row === null || known) && found.seen ? found.conversation : null;
      return {
        outcome: "found",
        rights,
        hiddenWithAnother: known,
        // Once hidden it goes by its place.
        conversation:
          known && conversation
            ? { ...conversation, title: null }
            : conversation,
      };
    },

    async sessionsSeen({ ref, ...reader }) {
      const place = await placeOf(reader, ref);
      if (place === null) return [];
      const { row, found } = await lookAt(db, reader, place);
      if (!found?.seen) return [];
      if (
        row !== null &&
        !knowsHidden(judge(reader, await standingOf(db, reader), found), row)
      ) {
        return [];
      }
      return (await sessionsOfPlace(db, place, reader.viewer)).flatMap(
        ({ id, visible }) => (visible ? [id] : []),
      );
    },

    async hide({ ref, ...act }) {
      const place = await placeOf(act, ref);
      if (place === null) return NOT_THERE.result;
      return acted<HideResult | HidingRefused>(async (tx, attempt) => {
        if (place.thread !== null) {
          await lockThreadHiding(tx, place.thread, "exclusive");
        }
        const { row, found } = await lookAt(tx, act, place);
        if (found === null) return NOT_THERE;
        const { parties, rights } = judge(
          act,
          await standingOf(tx, act),
          found,
        );
        if (rights.hide !== null) {
          return refused({ outcome: "refused", refusal: rights.hide });
        }
        if (row !== null) {
          return refused({ outcome: "wrong_state", state: row.state });
        }
        if (rights.writtenReason && !act.reasonWritten) {
          return refused({ outcome: "reason_required", written: true });
        }
        const now = await dbNow(tx);
        const hidden = await takeOut(
          tx,
          act,
          { place, now, attempt },
          found,
          async () => {
            const all = await sessionsOfPlace(tx, place, act.viewer);
            const goes = new Set(
              all
                .filter(
                  (session) =>
                    session.relation === "own" ||
                    copyGoesWith(parties, {
                      ...session,
                      sees: session.visible,
                    }),
                )
                .map((session) => session.id),
            );
            // Handed work goes, or stays, with the session that handed it on.
            return all.filter(({ id, giverId }) => goes.has(giverId ?? id));
          },
        );
        const { id: hiddenId, held } = hidden;
        await cancelRequests(tx, act, held, now);
        const { sessionId, topicId } = hidden.place;
        await leaveReceipt(tx, act, "hide_conversation", sessionId, {
          hidden_id: hiddenId,
          topic_id: topicId,
          hidden_at: now.toISOString(),
        });
        await tellOfHiding(tx, {
          hiddenId,
          workspaceId: act.workspaceId,
          hiderId: act.userId,
          place,
          held,
        });
        return {
          result: { outcome: "hidden", hiddenId },
          records: [
            await recordHiding(tx, {
              at: now,
              hiddenId,
              place: hidden.place,
              sessions: held,
            }),
          ],
        };
      });
    },

    restore: ({ hiddenId, ...act }) =>
      acted<HiddenChange>(async (tx) => {
        const row = await lockedHidden(tx, act.workspaceId, hiddenId);
        const found = row && (await readHidden(tx, act, row));
        if (row === null || found === null) return NOT_THERE;
        const judged = judge(act, await standingOf(tx, act), found);
        const { parties, rights } = judged;
        if (rights.hide !== null) {
          return refused({
            outcome: "refused",
            refusal: knowsHidden(judged, row) ? rights.hide : "not_found",
          });
        }
        if (row.state !== "hidden") {
          return refused({ outcome: "wrong_state", state: row.state });
        }
        if (rights.writtenReason && !act.reasonWritten) {
          return refused({ outcome: "reason_required", written: true });
        }
        const now = await dbNow(tx);
        const split = await splitCopies(
          tx,
          act,
          row,
          (copy) => copyGoesWith(parties, { ...copy, sees: copy.visible }),
          now,
        );
        await unhide(tx, hiddenId);
        await tellTalksOfTopics(
          tx,
          topicsWithCodeChannelsAt(placeOfHidden(act.workspaceId, row)),
        );
        await leaveReceipt(tx, act, "restore_conversation", row.session_id, {
          hidden_id: hiddenId,
          topic_id: row.topic_id,
          hidden_at: new Date(row.hidden_at).toISOString(),
          restored_at: now.toISOString(),
        });
        return {
          result: { outcome: "done" },
          records: [
            await holdDeletionRecord(tx, records, {
              kind: "conversation_restored",
              at: now,
              workspace_id: act.workspaceId,
              hidden_id: hiddenId,
            }),
            ...(await recordSplit(tx, act.workspaceId, split, now)),
          ],
        };
      }),

    async scheduleDeletion({ ref, reason, ...act }) {
      const { workspaceId, userId } = act;
      const at = await placeOf(act, ref);
      const before = at && (await lookAt(db, act, at));
      if (at === null || !before?.found) return NOT_THERE.result;
      const owners = await ownersIn(
        act,
        await standingOf(db, act),
        before.found,
      );
      return acted<HideResult | HidingRefused>(async (tx, attempt) => {
        const standing = await heldStanding(tx, act);
        if (at.thread !== null) {
          await lockThreadHiding(tx, at.thread, "exclusive");
        }
        const { row: seenRow } = await lookAt(tx, act, at);
        // One hidden with another conversation is hidden on its own as well,
        // and nothing of that other is deleted with it.
        const row =
          seenRow === null || seenRow.far
            ? null
            : await lockedHidden(tx, workspaceId, seenRow.id);
        const found =
          row === null
            ? await readPlace(tx, at, act.viewer)
            : await readHidden(tx, act, row);
        if (found === null) return NOT_THERE;
        const { rights } = judge(act, standing, found, owners);
        if (rights.delete !== null) {
          return refused({ outcome: "refused", refusal: rights.delete });
        }
        const under = row ?? seenRow;
        if (under && (row === null ? begun(under) : row.state !== "hidden")) {
          return refused({ outcome: "wrong_state", state: under.state });
        }
        if (rights.writtenReason ? !act.reasonWritten : reason === null) {
          return refused({
            outcome: "reason_required",
            written: rights.writtenReason,
          });
        }
        const now = await dbNow(tx);
        // Every copy as they are now: one hidden before may have left some out.
        const place = row === null ? at : placeOfHidden(workspaceId, row);
        const sessionsNow = () => heldAt(tx, place);
        const hiding =
          row === null
            ? await takeOut(
                tx,
                act,
                { place, now, attempt },
                found,
                sessionsNow,
              )
            : {
                id: row.id,
                place,
                held: await hideAlso(
                  tx,
                  { id: row.id, place, now, attempt },
                  sessionsNow,
                ),
              };
        const hiddenId = hiding.id;
        await cancelRequests(tx, act, hiding.held, now);
        const held = await hiddenWith(tx, hiddenId);
        const after = new Date(
          now.getTime() + CONVERSATION_DELETE_AFTER_DAYS * DAY_MS,
        );
        await setHiddenDeletion(tx, hiddenId, {
          state: "delete_scheduled",
          reason: reason ?? NO_REASON,
          userId,
          after,
        });
        await tellOfBooking(tx, {
          workspaceId,
          hiddenId,
          bookerId: userId,
          reason,
          after,
          place,
          found,
          held,
        });
        const { sessionId, topicId } = hiding.place;
        await leaveReceipt(
          tx,
          act,
          "schedule_conversation_deletion",
          sessionId,
          {
            hidden_id: hiddenId,
            topic_id: topicId,
            // By what the owner was shown it by.
            name_id: found.nameId,
            reason,
            scheduled_at: now.toISOString(),
            delete_after: after.toISOString(),
            unsettled_work: await leftUnsettled(
              tx,
              held.map(({ id }) => id),
            ),
          },
        );
        return {
          result: { outcome: "hidden", hiddenId },
          records:
            row !== null && hiding.held.length === 0
              ? []
              : [
                  await recordHiding(tx, {
                    at: now,
                    hiddenId,
                    place: hiding.place,
                    sessions: held,
                  }),
                ],
        };
      });
    },

    async cancelDeletion({ hiddenId, ...act }) {
      const before = await hiddenById(db, act.workspaceId, hiddenId);
      const at = before && (await readHidden(db, act, before));
      if (at === null) return NOT_THERE.result;
      const owners = await ownersIn(act, await standingOf(db, act), at);
      return acted<HiddenChange>(async (tx) => {
        const standing = await heldStanding(tx, act);
        const row = await lockedHidden(tx, act.workspaceId, hiddenId);
        const found = row && (await readHidden(tx, act, row));
        if (row === null || found === null) return NOT_THERE;
        const judged = judge(act, standing, found, owners);
        const now = await dbNow(tx);
        // Once the days are over it may have begun, and its record be stored.
        const open =
          row.state === "delete_scheduled" &&
          row.delete_after !== null &&
          new Date(row.delete_after) > now;
        if (!open && knowsHidden(judged, row)) {
          return refused({ outcome: "wrong_state", state: row.state });
        }
        if (!open || !callableOff(judged, row)) {
          return refused({
            outcome: "refused",
            refusal: judged.rights.delete ?? "not_found",
          });
        }
        const returns = hiddenByBooking(row, found);
        await tellOfCancelling(tx, {
          workspaceId: act.workspaceId,
          hiddenId,
          cancellerId: act.userId,
          bookerId: row.delete_by_user_id,
          receiptId: act.receiptId,
          nameId: row.session_id ?? row.topic_id ?? hiddenId,
          place: placeOfHidden(act.workspaceId, row),
          held: await hiddenWith(tx, hiddenId),
          returns,
        });
        let split: Awaited<ReturnType<typeof splitCopies>> = [];
        if (returns) {
          await unhide(tx, hiddenId);
          await tellTalksOfTopics(
            tx,
            topicsWithCodeChannelsAt(placeOfHidden(act.workspaceId, row)),
          );
        } else {
          await clearHiddenDeletion(tx, hiddenId);
          split = await splitCopies(
            tx,
            act,
            row,
            sameKind(judged.parties),
            now,
          );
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
          result: { outcome: "done" },
          records: [
            await holdDeletionRecord(tx, records, {
              kind: returns
                ? "conversation_restored"
                : "conversation_deletion_cancelled",
              at: now,
              workspace_id: act.workspaceId,
              hidden_id: hiddenId,
            }),
            ...(await recordSplit(tx, act.workspaceId, split, now)),
          ],
        };
      });
    },

    async list({ cursor, limit, ...reader }) {
      const items: { row: HiddenConversationRow; at: string }[] = [];
      let after: CreatedAtCursor | null =
        cursor === undefined ? null : decodeCreatedAtCursor(cursor);
      const standing = await standingOf(db, reader);
      // Anybody but an owner has their own alone.
      const theirs = standing.owner
        ? sql``
        : sql`AND (EXISTS (SELECT 1 FROM conversation_topics tp
              JOIN conversations c ON c.id = tp.conversation_id
              WHERE tp.id = hc.topic_id
                AND c.person_user_id = ${reader.userId}::uuid)
            OR EXISTS (SELECT 1 FROM ${sessions}
              WHERE ${sessions.id} = hc.session_id
                AND ${sessionStarter} = ${reader.userId}::uuid))`;
      // A row the reader may not know of is passed over, so a page is filled
      // from the next ones.
      for (;;) {
        const rows: HiddenRow[] = rowsOf<HiddenRow>(
          await db
            .execute(sql`${HIDDEN_ROW}
              WHERE hc.workspace_id = ${reader.workspaceId}::uuid
                AND hc.state <> 'deleted' ${theirs}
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
          const found = read[n];
          if (!found) continue;
          const judged = judge(reader, standing, found);
          const { parties, actor } = judged;
          if (!listsHidden(parties, actor, bookingOf(row))) continue;
          items.push({
            row: rowOf(row, found, judged),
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
      const found = row && (await readHidden(db, reader, row));
      if (row === null || found === null) return null;
      const standing = await standingOf(db, reader);
      const judged = judge(
        reader,
        standing,
        found,
        await ownersIn(reader, standing, found),
      );
      return knowsHidden(judged, row) ? rowOf(row, found, judged) : null;
    },

    async toldOf({ ref, ...reader }) {
      const none = { mayHide: false, mayDelete: false, hidden: null };
      const place = await placeOf(reader, ref);
      const there = place && (await lookAt(db, reader, place));
      const row = there?.row ?? null;
      // One hidden with another conversation comes back with that one.
      const found = row?.far ? await readHidden(db, reader, row) : there?.found;
      // One of its people, or of a copy hidden with it.
      if (!found?.seen && !found?.conversation.sessions.length) return none;
      const { parties, actor, rights } = judge(
        reader,
        await standingOf(db, reader),
        found,
      );
      if (row === null) {
        const may = (refusal: HidingRights["hide"]) =>
          found.seen && refusal === null;
        return {
          ...none,
          mayHide: may(rights.hide),
          mayDelete: may(rights.delete),
        };
      }
      const restoredBy = () => {
        if (rights.hide === null) return "you";
        // One who sees a copy alone is told nothing of what it came from.
        if (!found.seen || parties.kind !== "personal") return "owner";
        return parties.departed ? "primary_owner" : "person";
      };
      return {
        ...none,
        hidden: {
          id: listsHidden(parties, actor, bookingOf(row)) ? row.id : null,
          hiddenAt: new Date(row.hidden_at),
          restoredBy: restoredBy(),
          deleteAfter:
            row.state === "delete_scheduled" && row.delete_after !== null
              ? new Date(row.delete_after)
              : null,
          returnsWhenCalledOff: hiddenByBooking(row, found),
          deletion:
            row.state === "deleting" || row.state === "deleted"
              ? row.state
              : null,
          inSlack: row.stands_in_slack,
        },
      };
    },
  };
}

/** The hidden conversation, with its thread and its row held. */
export async function lockedHidden(
  tx: Database,
  workspaceId: string,
  hiddenId: string,
): Promise<HiddenRow | null> {
  const row = await hiddenById(tx, workspaceId, hiddenId);
  if (row === null) return null;
  const { thread } = placeOfHidden(workspaceId, row);
  if (thread !== null) await lockThreadHiding(tx, thread, "exclusive");
  await tx.execute(sql`
    SELECT 1 FROM hidden_conversations WHERE id = ${hiddenId}::uuid FOR UPDATE`);
  return hiddenById(tx, workspaceId, hiddenId);
}

async function unhide(tx: Database, hiddenId: string): Promise<void> {
  await resumeClosedTalk(
    tx,
    sql`SELECT hc.topic_id FROM hidden_conversations hc
      WHERE hc.id = ${hiddenId}::uuid`,
  );
  await deleteHiddenConversation(tx, hiddenId);
  await bringBack(tx, { cause: "person_hid", hiddenId });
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
 * Leaves the conversation of the record hidden, if it is not by now, with
 * every session the record names: a later one may name more. An
 * earlier hiding of its place had ended by then, so it ends here too, also
 * where no other record says that it did: it was deleted if this one says so,
 * else brought back.
 */
export async function withdrawAgain(
  tx: Database,
  record: ConversationWithdrawalRecord,
  attempt: number,
): Promise<void> {
  const relations = new Map(
    record.sessions.map((session) => [session.session_id, session.relation]),
  );
  // Those of them the backup has.
  const there = rowsOf<{ id: string }>(
    await tx.execute(sql`
      SELECT ${sessions.id}::text AS id FROM ${sessions}
      WHERE ${sessions.id} = ANY(${`{${[...relations.keys()].join(",")}}`}::uuid[])`),
  ).map(({ id }) => ({ id, relation: relations.get(id) ?? "own" }));
  const place = placeOfRecord(record);
  if (place.thread !== null) {
    await lockThreadHiding(tx, place.thread, "exclusive");
  }
  const now = new Date(record.at);
  const hiding = { id: record.hidden_id, place, now, attempt };
  const already = await hiddenById(tx, record.workspace_id, record.hidden_id);
  if (already !== null) {
    if (!begun(already)) await hideAlso(tx, hiding, async () => there);
    return;
  }
  for (const before of await hiddenBefore(tx, record)) {
    if (before.begun) continue;
    if (record.deleted_before.includes(before.id)) {
      await setHiddenDeletion(tx, before.id, {
        state: "deleting",
        reason: before.delete_reason ?? "other",
        userId: before.delete_by_user_id,
        after: now,
      });
    } else {
      await unhide(tx, before.id);
    }
  }
  await withdraw(
    tx,
    hiding,
    {
      reason: record.reason,
      userId: null,
      saw: false,
      sessionId: record.session_id,
      topicId: record.topic_id,
    },
    async () => there,
  );
}

/** Of a restored database's records: no one reads what they were shown. */
const NOBODY: SessionViewer = {
  userId: null,
  apiKeyId: null,
  keyAgentId: null,
  agentIds: [],
  privateChannels: [],
};

/**
 * Brings back, in a restored database, what a person had, or calls off the
 * deletion an owner had, with the copies split off as they were then.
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
      const reader = { workspaceId: record.workspace_id, viewer: NOBODY };
      const row = await lockedHidden(tx, reader.workspaceId, record.hidden_id);
      if (row === null || begun(row)) return true;
      if (row.state === "delete_scheduled") {
        await clearHiddenDeletion(tx, record.hidden_id);
      }
      const found = await readHidden(tx, reader, row);
      if (found !== null) {
        const at = new Date(record.at);
        await splitCopies(tx, reader, row, sameKind(partiesOf(found)), at);
      }
    }
    return true;
  });
}
