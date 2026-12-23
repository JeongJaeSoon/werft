import { SLACK_CHANNEL_INTERNAL_FRESH_MS } from "@werft-ai/contracts";
import { and, eq, isNull, sql } from "drizzle-orm";
import { conversationChannelOf } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { sessionLinks, surfaceBindings } from "../schema.ts";
import { turnAskedByOutsider, turnNoteColumns } from "../sessions/index.ts";
import { agentAccountOn } from "./surface-binding-record.ts";

// Whether someone outside the company may read the outer statement's
// `session_links` thread answering its `turns` row: a guest or a person of
// another organization asked, or its channel is shared, of unknown kind or
// sharing, or has a member the cache already names as one. No Slack read: a
// guest the cache does not know yet goes unseen.
const readOutside = sql`(
  coalesce(${turnAskedByOutsider}, false)
  OR NOT EXISTS (
    SELECT 1 FROM surface_bindings sb
    WHERE sb.id = ${sessionLinks.surfaceBindingId}
      AND (sb.surface_kind = 'dm'
        OR (sb.surface_kind IS NOT NULL
          AND NOT sb.external_shared
          AND sb.external_shared_at IS NOT NULL)))
  OR EXISTS (
    SELECT 1 FROM slack_channel_member_cache mc
    JOIN slack_people_kinds pk
      ON pk.installation_id = mc.installation_id
      AND pk.slack_user_id = ANY(mc.member_ids)
    WHERE mc.installation_id = ${sessionLinks.installationId}
      AND mc.channel_id = ${sessionLinks.channelId}
      AND pk.kind IN ('guest', 'external'))
)`;

/**
 * `turnNoteColumns` of a Slack thread: `egressWithheld` when the refused
 * addresses are not to be named there.
 */
export const slackTurnNoteColumns = {
  ...turnNoteColumns,
  egressWithheld: sql<true | null>`CASE WHEN ${readOutside} THEN true END`,
};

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
  installationId: string | null;
  /** The channel's switch: `paused` is on, and stopped for a guest. */
  agentAccount: "on" | "off" | "paused";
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
  installationId: surfaceBindings.installationId,
  agentAccount: sql<"on" | "off" | "paused">`CASE
    WHEN ${surfaceBindings.revokedAt} IS NOT NULL OR NOT ${agentAccountOn()}
      THEN 'off'
    WHEN ${surfaceBindings.agentAccountGuestPausedAt} IS NOT NULL THEN 'paused'
    ELSE 'on' END`,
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
