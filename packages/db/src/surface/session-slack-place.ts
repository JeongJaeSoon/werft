import { and, eq, isNull } from "drizzle-orm";
import { conversationChannelOf } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { sessionLinks, surfaceBindings } from "../schema.ts";

/**
 * Where a session's answers land in Slack, as its channels' bindings last
 * heard from Slack: `external` when another organization shares one,
 * `unconfirmed` when one was never told or has no binding, else `internal`.
 * A DM is internal: a person of another organization is refused at its door.
 */
export type SessionSlackPlace = "internal" | "external" | "unconfirmed";

type Sharing = {
  surfaceKind: string | null;
  externalShared: boolean;
  externalSharedAt: Date | null;
};

const placeOf = (binding: Sharing | undefined): SessionSlackPlace =>
  binding === undefined
    ? "unconfirmed"
    : binding.surfaceKind === "dm"
      ? "internal"
      : binding.externalShared
        ? "external"
        : binding.externalSharedAt === null
          ? "unconfirmed"
          : "internal";

const sharing = {
  surfaceKind: surfaceBindings.surfaceKind,
  externalShared: surfaceBindings.externalShared,
  externalSharedAt: surfaceBindings.externalSharedAt,
};

/**
 * The place of every Slack thread the session is linked to, and of the
 * channel its parent conversation is in (`channelId`, null for none or a
 * DM), taken together: the widest audience decides.
 */
export async function sessionSlackPlace(
  db: Database,
  input: { sessionId: string; agentId: string; channelId: string | null },
): Promise<SessionSlackPlace> {
  const linked = await db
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
  const places = linked.map(placeOf);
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
    places.push(placeOf(parent));
  }
  if (places.includes("external")) return "external";
  return places.includes("unconfirmed") ? "unconfirmed" : "internal";
}

/** The Slack side of a session's place, for the workspace MCP egress. */
export const slackSessionPlaceParticipation = {
  place: async (
    db: Database,
    input: {
      sessionId: string;
      agentId: string;
      parentConversationId: string | null;
    },
  ): Promise<SessionSlackPlace> =>
    sessionSlackPlace(db, {
      sessionId: input.sessionId,
      agentId: input.agentId,
      channelId:
        input.parentConversationId === null
          ? null
          : await conversationChannelOf(db, input.parentConversationId),
    }),
};
