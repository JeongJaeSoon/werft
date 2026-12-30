import type {
  ConversationDeleteReason,
  ConversationHideReason,
  HiddenConversationReason,
  HiddenSessionRelation,
} from "@werft-ai/contracts";
import type { NoticedConversation } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { agentIdOfRelease } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import { privateSession, sessionAlias } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  type HidingPlace,
  type SeenPlace,
  topicsAt,
  topicsWithCodeChannelsAt,
} from "./hiding-places.ts";
import {
  deletionKey,
  enqueueMemberNotice,
  HIDE_REQUEST_KEY,
} from "./member-notices.ts";

// Whom the workspace's Slack app tells of a hiding, and of a request for one.
// Nothing said in the conversation goes into a notice, nor what the person
// told could not see.

type Held = readonly { id: string; relation: HiddenSessionRelation }[];

const uuids = (ids: readonly string[]) => sql`${`{${ids.join(",")}}`}::uuid[]`;

const placeWord = ({ thread, topicId }: HidingPlace) => {
  if (thread === null) return topicId === null ? "web" : "dm";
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
    short_id: string;
  }>(
    await tx.execute(sql`
      SELECT DISTINCT ON (said.user_id) said.user_id,
        a.id::text AS agent_id, a.name AS agent_name, said.copy, left(coalesce(said.session_id, (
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
        place: row.copy ? "web" : placeWord(place),
        short_id: row.short_id,
      },
    ]),
  );
}

/** The primary owner, and the conversation as they are told of it. */
async function primaryOwnerTold(
  tx: Database,
  at: {
    workspaceId: string;
    /** The owner whose act it is. */
    byId: string;
    place: HidingPlace;
    found: SeenPlace;
  },
) {
  const { agentId, requestedByUserId } = at.found.conversation;
  const [names] = rowsOf<{
    owner: string | null;
    by_name: string;
    requester_name: string | null;
    agent_id: string;
    agent_name: string;
  }>(
    await tx.execute(sql`
      SELECT w.primary_owner_user_id::text AS owner,
        h.display_name AS by_name, a.id::text AS agent_id,
        a.name AS agent_name,
        (SELECT r.display_name FROM users r
          WHERE r.id = ${requestedByUserId}::uuid) AS requester_name
      FROM workspaces w JOIN users h ON h.id = ${at.byId}::uuid
      JOIN agents a ON a.id = ${agentId}::uuid
      WHERE w.id = ${at.workspaceId}::uuid`),
  );
  if (names === undefined) return null;
  const { owner, by_name, ...conversation } = names;
  return {
    owner,
    byName: by_name,
    facts: {
      ...conversation,
      place: placeWord(at.place),
      short_id: at.found.nameId.slice(0, 8),
    } as const,
  };
}

/** Tells the primary owner that another owner booked a deletion. */
export async function tellOfBooking(
  tx: Database,
  booking: {
    workspaceId: string;
    hiddenId: string;
    bookerId: string;
    reason: ConversationDeleteReason;
    after: Date;
    /** Whether what it wrote in memory is deleted with it. */
    memory: boolean;
    place: HidingPlace;
    /** As the primary owner is shown it; null when nothing is there. */
    found: SeenPlace | null;
  },
): Promise<void> {
  const { workspaceId, hiddenId, bookerId, found } = booking;
  if (found === null) return;
  const told = await primaryOwnerTold(tx, {
    ...booking,
    byId: bookerId,
    found,
  });
  if (!told?.owner) return;
  await enqueueMemberNotice(tx, {
    workspaceId,
    userId: told.owner,
    // Each booking of it is told.
    sourceKey: deletionKey(hiddenId, booking.after),
    kind: "conversation_deletion_scheduled",
    facts: {
      ...told.facts,
      hidden_id: hiddenId,
      booker_name: told.byName,
      reason: booking.reason,
      delete_after: booking.after.toISOString(),
      ...(booking.memory ? { memory: true } : {}),
    },
  });
}

/** Tells the owner who booked a deletion that the primary owner called it off. */
export async function tellOfCancelling(
  tx: Database,
  cancelled: {
    workspaceId: string;
    hiddenId: string;
    bookerId: string;
    receiptId: string;
    /** What names it when its booking left no name. */
    nameId: string;
  },
): Promise<void> {
  const { workspaceId, hiddenId, bookerId, receiptId } = cancelled;
  const [booked] = rowsOf<{ name_id: string | null }>(
    await tx.execute(sql`
      SELECT r.result ->> 'name_id' AS name_id FROM receipts r
      WHERE r.owner_id = ${workspaceId}
        AND r.operation = 'schedule_conversation_deletion'
        AND r.result ->> 'hidden_id' = ${hiddenId}
      ORDER BY r.created_at DESC LIMIT 1`),
  );
  await enqueueMemberNotice(tx, {
    workspaceId,
    userId: bookerId,
    sourceKey: `receipt:${receiptId}`,
    kind: "conversation_deletion_cancelled",
    facts: {
      hidden_id: hiddenId,
      short_id: (booked?.name_id ?? cancelled.nameId).slice(0, 8),
    },
  });
}

/** Tells the primary owner of a hiding, and the people who spoke there. */
export async function tellOfHiding(
  tx: Database,
  hiding: {
    hiddenId: string;
    workspaceId: string;
    hiderId: string;
    reason: HiddenConversationReason;
    place: HidingPlace;
    found: SeenPlace;
    held: Held;
    /** Whose requests it settled. */
    askers: readonly string[];
  },
): Promise<void> {
  const { hiddenId, workspaceId, hiderId, place, found } = hiding;
  const event = { workspaceId, sourceKey: `hidden_conversation:${hiddenId}` };
  const told = await primaryOwnerTold(tx, { ...hiding, byId: hiderId });
  const owner = told?.owner ?? null;
  if (told && owner !== null && owner !== hiderId) {
    await enqueueMemberNotice(tx, {
      ...event,
      userId: owner,
      kind: "conversation_hidden",
      facts: {
        ...told.facts,
        hidden_id: hiddenId,
        hider_name: told.byName,
        reason: hiding.reason,
      },
    });
  }
  for (const [userId, talk] of await talksIn(tx, place, hiding.held)) {
    if (userId === hiderId || userId === owner) continue;
    await enqueueMemberNotice(tx, {
      ...event,
      userId,
      kind: hiding.askers.includes(userId)
        ? "conversation_hide_done"
        : "conversation_hidden_yours",
      facts: { ...talk, restored_by: found.seen ? "owner" : "primary_owner" },
    });
  }
}

/** Tells the person who asked that their conversation stays as it was. */
export async function tellOfRefusal(
  tx: Database,
  request: { id: string; workspaceId: string; askerId: string },
  place: HidingPlace,
  held: Held,
): Promise<void> {
  const facts = (await talksIn(tx, place, held)).get(request.askerId);
  if (facts === undefined) return;
  await enqueueMemberNotice(tx, {
    workspaceId: request.workspaceId,
    userId: request.askerId,
    sourceKey: `${HIDE_REQUEST_KEY}${request.id}`,
    kind: "conversation_hide_refused",
    facts,
  });
}

/**
 * Tells the owners that somebody asked: who and why, and not which
 * conversation, as an owner may not be one who sees it.
 */
export async function tellOfRequest(
  tx: Database,
  request: {
    id: string;
    workspaceId: string;
    askerId: string;
    reason: ConversationHideReason | null;
  },
): Promise<void> {
  const { workspaceId, askerId, reason } = request;
  const admins = rowsOf<{ user_id: string; requester_name: string }>(
    await tx.execute(sql`
      SELECT m.user_id::text AS user_id, r.display_name AS requester_name
      FROM memberships m JOIN users r ON r.id = ${askerId}::uuid
      WHERE m.workspace_id = ${workspaceId}::uuid AND m.role = 'owner'
        AND m.disabled_at IS NULL AND m.user_id <> r.id`),
  );
  for (const { user_id, requester_name } of admins) {
    await enqueueMemberNotice(tx, {
      workspaceId,
      userId: user_id,
      sourceKey: `${HIDE_REQUEST_KEY}${request.id}`,
      kind: "conversation_hide_asked",
      facts: { requester_name, reason },
    });
  }
}
