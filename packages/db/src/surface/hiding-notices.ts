import type {
  ConversationDeleteReason,
  HiddenSessionRelation,
} from "@werft-ai/contracts";
import type { NoticedConversation } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { agentIdOfRelease } from "../agents/index.ts";
import { topicInSlack } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { privateSession, sessionAlias } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  type HidingPlace,
  type SeenPlace,
  topicsAt,
  topicsWithCodeChannelsAt,
} from "./hiding-places.ts";
import { deletionKey, enqueueMemberNotice } from "./member-notices.ts";
import { settleDeletionNotices } from "./system-notices.ts";

// Whom the workspace's Slack app tells of a hiding and of a deletion. Nothing
// said in the conversation goes into a notice, nor who spoke there.

type Held = readonly {
  id: string;
  relation: HiddenSessionRelation;
  by_deletion?: boolean;
}[];

const uuids = (ids: readonly string[]) => sql`${`{${ids.join(",")}}`}::uuid[]`;

const placeWord = ({ thread, topicId }: HidingPlace, ofTeam: boolean) => {
  if (thread === null) return topicId === null || ofTeam ? "web" : "dm";
  return thread.channelId.startsWith("D") ? "dm" : "thread";
};

/**
 * Each person who spoke in the conversation or in a copy hidden with it, by
 * where they last did: the agent they spoke with, and the session that names
 * it to them, which is never somebody else's private one. Nobody speaks in a
 * session that does work another agent handed on.
 */
async function talksIn(
  tx: Database,
  place: HidingPlace,
  held: Held,
): Promise<Map<string, NoticedConversation>> {
  const of = (relation: HiddenSessionRelation) =>
    uuids(held.filter((s) => s.relation === relation).map((s) => s.id));
  const rows = rowsOf<{
    user_id: string;
    agent_id: string;
    agent_name: string;
    copy: boolean;
    of_team: boolean;
    topic_in_slack: boolean;
    short_id: string;
  }>(
    await tx.execute(sql`
      SELECT DISTINCT ON (said.user_id) said.user_id,
        a.id::text AS agent_id, a.name AS agent_name, said.copy,
        EXISTS (SELECT 1 FROM conversation_topics tp
          WHERE tp.id = ${place.topicId}::uuid
            AND tp.conversation_kind = 'team') AS of_team,
        ${topicInSlack(sql`${place.topicId}::uuid`)} AS topic_in_slack,
        left(coalesce(said.session_id, (
          SELECT s.id FROM sessions s WHERE s.id = ANY(${of("own")})
            AND s.handed_by_agent_id IS NULL
            AND NOT ${privateSession(sessionAlias("s"))}
            -- Who spoke in a code channel alone may not see where it began.
            AND said.topic_id IN (${topicsAt(place)})
          ORDER BY s.created_at, s.id LIMIT 1), said.topic_id)::text, 8)
          AS short_id
      FROM (
        SELECT ct.requester_id AS user_id, ct.agent_id,
          NULL::uuid AS session_id, ct.topic_id, false AS copy,
          ct.created_at AS at
        FROM conversation_turns ct
        WHERE ct.topic_id IN (${topicsWithCodeChannelsAt(place)})
          AND ct.requester_kind = 'user'
        UNION ALL
        -- Work a person's own key asked for is theirs.
        SELECT CASE t.requester_kind WHEN 'user' THEN t.requester_id
            WHEN 'api_key' THEN s.created_by_user_id::text END,
          ${agentIdOfRelease(sql`s.agent_release_id`)},
          s.id, NULL, s.id = ANY(${of("copy")}), t.created_at
        FROM sessions s JOIN turns t ON t.session_id = s.id
        WHERE s.id = ANY(${uuids(held.map((session) => session.id))})
          AND s.handed_by_agent_id IS NULL
      ) said JOIN agents a ON a.id = said.agent_id
      WHERE said.user_id IS NOT NULL
      ORDER BY said.user_id, said.copy, said.at DESC`),
  );
  return new Map(
    rows.map((row) => [
      row.user_id,
      {
        agent_id: row.agent_id,
        agent_name: row.agent_name,
        place: row.copy ? "web" : placeWord(place, row.of_team),
        in_slack: !row.copy && (place.thread !== null || row.topic_in_slack),
        short_id: row.short_id,
      },
    ]),
  );
}

/** Tells the other people who spoke in what was hidden. */
export async function tellOfHiding(
  tx: Database,
  hiding: {
    hiddenId: string;
    workspaceId: string;
    hiderId: string;
    place: HidingPlace;
    held: Held;
  },
): Promise<void> {
  for (const [userId, facts] of await talksIn(tx, hiding.place, hiding.held)) {
    if (userId === hiding.hiderId) continue;
    await enqueueMemberNotice(tx, {
      workspaceId: hiding.workspaceId,
      userId,
      sourceKey: `hidden_conversation:${hiding.hiddenId}`,
      kind: "conversation_hidden_yours",
      facts,
    });
  }
}

type Booked = {
  workspaceId: string;
  hiddenId: string;
  place: HidingPlace;
  /** Every session it takes. */
  held: Held;
};

/**
 * Tells the primary owner that an owner booked a deletion, and the people who
 * spoke in what it takes. Who booked it is told nothing.
 */
export async function tellOfBooking(
  tx: Database,
  booking: Booked & {
    bookerId: string;
    /** Null for one the booker wrote. */
    reason: ConversationDeleteReason | null;
    after: Date;
    found: SeenPlace;
  },
): Promise<void> {
  const { workspaceId, hiddenId, bookerId, place, found } = booking;
  const event = {
    workspaceId,
    // Each booking of it is told.
    sourceKey: deletionKey(hiddenId, booking.after),
  };
  const delete_after = booking.after.toISOString();
  const [names] = rowsOf<{
    owner: string | null;
    booker_name: string;
    agent_id: string;
    agent_name: string;
  }>(
    await tx.execute(sql`
      SELECT w.primary_owner_user_id::text AS owner,
        b.display_name AS booker_name, a.id::text AS agent_id,
        a.name AS agent_name
      FROM workspaces w JOIN users b ON b.id = ${bookerId}::uuid
      JOIN agents a ON a.id = ${found.conversation.agentId}::uuid
      WHERE w.id = ${workspaceId}::uuid`),
  );
  const told = new Set([bookerId]);
  if (names?.owner && names.owner !== bookerId) {
    const { owner, ...facts } = names;
    told.add(owner);
    await enqueueMemberNotice(tx, {
      ...event,
      userId: owner,
      kind: "conversation_deletion_scheduled",
      facts: {
        ...facts,
        booker_id: bookerId,
        place: placeWord(place, found.inTeamTalk),
        short_id: found.nameId.slice(0, 8),
        hidden_id: hiddenId,
        // Who asked is never told.
        requester_name: null,
        reason: booking.reason ?? "other",
        reason_written: booking.reason === null,
        delete_after,
      },
    });
  }
  for (const [userId, talk] of await talksIn(tx, place, booking.held)) {
    if (told.has(userId)) continue;
    await enqueueMemberNotice(tx, {
      ...event,
      userId,
      kind: "conversation_deletion_scheduled_yours",
      facts: { ...talk, delete_after },
    });
  }
}

/**
 * Tells the people who were told of the deletion, and the owner who booked
 * it, that it was called off. One not told yet is told of neither.
 */
export async function tellOfCancelling(
  tx: Database,
  cancelled: Booked & {
    cancellerId: string;
    bookerId: string | null;
    receiptId: string;
    /** What names it when its booking left no name. */
    nameId: string;
    /** It is hidden no more. */
    returns: boolean;
  },
): Promise<void> {
  const { workspaceId, hiddenId, returns } = cancelled;
  const [booked] = rowsOf<{ name_id: string | null; delete_after: string }>(
    await tx.execute(sql`
      SELECT r.result ->> 'name_id' AS name_id,
        r.result ->> 'delete_after' AS delete_after
      FROM receipts r
      WHERE r.owner_id = ${workspaceId}
        AND r.operation = 'schedule_conversation_deletion'
        AND r.result ->> 'hidden_id' = ${hiddenId}
      ORDER BY r.created_at DESC LIMIT 1`),
  );
  await settleDeletionNotices(
    tx,
    { workspaceId, hiddenId },
    {
      state: "cancelled",
      byUserId: cancelled.cancellerId,
      returned: returns,
    },
  );
  const told = rowsOf<{
    user_id: string;
    told_as: "booker" | "primary_owner" | "speaker";
  }>(
    await tx.execute(sql`
      SELECT n.user_id::text AS user_id,
        CASE n.kind WHEN 'conversation_deletion_scheduled_yours'
          THEN 'speaker' ELSE 'primary_owner' END AS told_as
      FROM slack_member_notices n
      WHERE n.workspace_id = ${workspaceId}::uuid
        AND n.source_key = ${booked === undefined ? null : deletionKey(hiddenId, new Date(booked.delete_after))}
        AND n.status IN ('sending', 'sent', 'uncertain')
      UNION
      SELECT m.user_id::text, 'booker' FROM memberships m
      WHERE m.workspace_id = ${workspaceId}::uuid AND m.role = 'owner'
        AND m.user_id = ${cancelled.bookerId}::uuid`),
  );
  const talks = await talksIn(tx, cancelled.place, cancelled.held);
  const [agent] = rowsOf<{ agent_id: string; agent_name: string }>(
    await tx.execute(sql`
      SELECT a.id::text AS agent_id, a.name AS agent_name FROM agents a
      WHERE a.id = coalesce(
        (SELECT tp.agent_id FROM conversation_topics tp
         WHERE tp.id = ${cancelled.place.topicId}::uuid),
        (SELECT ${agentIdOfRelease(sql`s.agent_release_id`)} FROM sessions s
         WHERE s.id = ${cancelled.place.sessionId}::uuid))`),
  );
  for (const { user_id, told_as } of told) {
    if (user_id === cancelled.cancellerId) continue;
    const spoke = told_as === "speaker";
    const talk = spoke ? talks.get(user_id) : undefined;
    if (spoke && talk === undefined) continue;
    const spokenTo = talk ?? agent;
    // What the booking took along of one hidden before is back as well.
    const returned =
      returns ||
      (talk !== undefined &&
        cancelled.held.some(
          ({ id, by_deletion }) => by_deletion && id.startsWith(talk.short_id),
        ));
    await enqueueMemberNotice(tx, {
      workspaceId,
      userId: user_id,
      sourceKey: `receipt:${cancelled.receiptId}`,
      kind: "conversation_deletion_cancelled",
      facts: {
        hidden_id: spoke || returns ? null : hiddenId,
        short_id:
          talk?.short_id ?? (booked?.name_id ?? cancelled.nameId).slice(0, 8),
        ...(returned ? { returned: true } : {}),
        told_as,
        ...(!spoke && { by_id: cancelled.cancellerId }),
        ...(spokenTo && {
          agent_id: spokenTo.agent_id,
          agent_name: spokenTo.agent_name,
        }),
      },
    });
  }
}
