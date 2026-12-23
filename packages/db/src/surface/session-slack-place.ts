import { SLACK_CHANNEL_INTERNAL_FRESH_MS } from "@werft-ai/contracts";
import { and, eq, isNull, sql } from "drizzle-orm";
import { conversationChannelOf } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { sessionLinks, surfaceBindings, turns } from "../schema.ts";
import {
  turnAskedByOutsider,
  turnNoteColumns,
  turnsJoined,
} from "../sessions/index.ts";
import { turnEndsWait, wokenTurnAsker } from "../waits/index.ts";
import { channelReadByMembersOnly } from "./slack-channel-left.ts";

// Whether someone outside the company may read the outer statement's
// `session_links` thread answering its `turns` row: a guest or a person of
// another organization asked, or its channel is of unknown kind, or not every
// reader of it is known to be a member. No Slack read.
const readOutside = sql`(
  coalesce(${turnAskedByOutsider}, false)
  OR NOT EXISTS (
    SELECT 1 FROM surface_bindings sb
    WHERE sb.id = ${sessionLinks.surfaceBindingId}
      AND (sb.surface_kind = 'dm'
        OR (sb.surface_kind IS NOT NULL
          AND NOT sb.external_shared
          AND sb.external_shared_at IS NOT NULL)))
  OR NOT ${channelReadByMembersOnly(
    sql`${sessionLinks.installationId}`,
    sql`${sessionLinks.channelId}`,
  )}
)`;

/** Whether a person's name may be said in link `linkId`'s thread. */
export async function companyOnlyThread(
  tx: Database,
  linkId: string,
): Promise<boolean> {
  const [row] = await tx
    .select({
      only: sql<boolean | null>`bool_and(NOT ${readOutside})`,
    })
    .from(sessionLinks)
    .innerJoin(turns, eq(turns.sessionId, sessionLinks.sessionId))
    .where(eq(sessionLinks.id, linkId));
  return row?.only === true;
}

/**
 * `turnNoteColumns` of a Slack thread: `egressWithheld` when the refused
 * addresses are not to be named there, `endsWait` when the turn is the
 * result of a wait.
 */
export const slackTurnNoteColumns = {
  endsWait: turnEndsWait,
  ...turnNoteColumns,
  egressWithheld: sql<true | null>`CASE WHEN ${readOutside} THEN true END`,
};

/**
 * Whom a turn's reply calls: who sent it, or whose wait woke it, or else who
 * opened the thread.
 */
export const turnRequesterId = sql`coalesce(${turnsJoined().actorId}, ${wokenTurnAsker}, ${sessionLinks.createdBy})`;

/**
 * Where a session's answers land in Slack, as its channels' bindings last
 * heard from Slack: `external` when another organization shares one,
 * `unconfirmed` when one was never told or has no binding, `stale` when one
 * was told it is not shared longer than SLACK_CHANNEL_INTERNAL_FRESH_MS ago,
 * else `internal`. A DM is internal: a person of another organization is
 * refused at its door.
 */
export type SessionSlackPlace =
  | "internal"
  | "external"
  | "unconfirmed"
  | "stale";

/** A channel a session's answers land in, as its binding last heard. */
export type SessionSlackChannel = {
  workspaceId: string;
  agentId: string;
  channelId: string | null;
  surfaceKind: string | null;
  externalShared: boolean;
  externalSharedAt: Date | null;
};

const placeOf = (
  binding: SessionSlackChannel | undefined,
  now: number,
): SessionSlackPlace =>
  binding === undefined
    ? "unconfirmed"
    : binding.surfaceKind === "dm"
      ? "internal"
      : binding.externalShared
        ? "external"
        : binding.externalSharedAt === null
          ? "unconfirmed"
          : now - binding.externalSharedAt.getTime() >
              SLACK_CHANNEL_INTERNAL_FRESH_MS
            ? "stale"
            : "internal";

const sharing = {
  workspaceId: surfaceBindings.workspaceId,
  agentId: surfaceBindings.agentId,
  channelId: surfaceBindings.externalSurfaceId,
  surfaceKind: surfaceBindings.surfaceKind,
  externalShared: surfaceBindings.externalShared,
  externalSharedAt: surfaceBindings.externalSharedAt,
};

/**
 * The binding of every Slack thread the session is linked to, and of the
 * channel its parent conversation is in (`channelId`, null for none or a
 * DM): undefined for a parent channel with none. A session not made yet
 * (`sessionId` null) has no thread.
 */
export async function sessionSlackChannels(
  db: Database,
  input: {
    sessionId: string | null;
    agentId: string;
    channelId: string | null;
  },
): Promise<(SessionSlackChannel | undefined)[]> {
  const linked: (SessionSlackChannel | undefined)[] =
    input.sessionId === null
      ? []
      : await db
          .select(sharing)
          .from(sessionLinks)
          .innerJoin(
            surfaceBindings,
            eq(surfaceBindings.id, sessionLinks.surfaceBindingId),
          )
          .where(
            and(
              eq(sessionLinks.sessionId, input.sessionId),
              isNull(sessionLinks.revokedAt),
            ),
          );
  if (input.channelId !== null) {
    const [parent] = await db
      .select(sharing)
      .from(surfaceBindings)
      .where(
        and(
          eq(surfaceBindings.agentId, input.agentId),
          eq(surfaceBindings.surface, "slack"),
          eq(surfaceBindings.externalSurfaceId, input.channelId),
          isNull(surfaceBindings.revokedAt),
        ),
      )
      .limit(1);
    linked.push(parent);
  }
  return linked;
}

/** The channels' places taken together: the widest audience decides. */
export async function sessionSlackPlace(
  db: Database,
  input: { sessionId: string; agentId: string; channelId: string | null },
  now: Date = new Date(),
): Promise<SessionSlackPlace> {
  const places = (await sessionSlackChannels(db, input)).map((channel) =>
    placeOf(channel, now.getTime()),
  );
  for (const place of ["external", "unconfirmed", "stale"] as const) {
    if (places.includes(place)) return place;
  }
  return "internal";
}

type PlaceInput = {
  sessionId: string;
  agentId: string;
  parentConversationId: string | null;
};

const channelInput = async <S extends string | null>(
  db: Database,
  input: Omit<PlaceInput, "sessionId"> & { sessionId: S },
) => ({
  sessionId: input.sessionId,
  agentId: input.agentId,
  channelId:
    input.parentConversationId === null
      ? null
      : await conversationChannelOf(db, input.parentConversationId),
});

/**
 * The Slack side of a session's place, for the workspace MCP egress, and the
 * channels to ask Slack about again.
 */
export const slackSessionPlaceParticipation = {
  place: async (db: Database, input: PlaceInput): Promise<SessionSlackPlace> =>
    sessionSlackPlace(db, await channelInput(db, input)),
  channels: async (
    db: Database,
    input: Omit<PlaceInput, "sessionId"> & { sessionId: string | null },
  ): Promise<SessionSlackChannel[]> =>
    (await sessionSlackChannels(db, await channelInput(db, input))).filter(
      (channel): channel is SessionSlackChannel => channel !== undefined,
    ),
};
