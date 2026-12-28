import { SLACK_CHANNEL_INTERNAL_FRESH_MS } from "@werft-ai/contracts";
import {
  type PersonalPostGuests,
  type SessionToolsPlace,
  type SharedChannelSwitches,
  sharedChannelRefusal,
  sharingHeard,
} from "@werft-ai/platform";
import { and, eq, isNull, sql } from "drizzle-orm";
import { type AnyPgColumn, alias } from "drizzle-orm/pg-core";
import { conversationChannelOf } from "../conversations/index.ts";
import type { SlackAudience } from "../memory/index.ts";
import type { Database } from "../queries.ts";
import {
  routineRuns,
  routines,
  sessionLinks,
  sessions,
  surfaceBindings,
  threadPersonalSessions,
  turns,
} from "../schema.ts";
import {
  linkedSessionNarrowed,
  turnAskedByOutsider,
  turnNoteColumns,
  turnsJoined,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { turnEndsWait, wokenTurnAsker } from "../waits/index.ts";
import { linkDetached } from "./detached-threads.ts";
import { workspaceSharedChannelUses } from "./shared-channel-use.ts";
import {
  channelHasOutsiderNow,
  channelReadByMembersNow,
} from "./slack-channel-left.ts";
import { agentAccountOn } from "./surface-binding-record.ts";

/**
 * The id of the binding a link's thread is judged by: the agent's live one of
 * the channel in the same Slack workspace, so a thread begun before the app
 * was installed again goes on under it, else the one the link was made on.
 */
const bindingNowOf = (
  link: Record<
    "installationId" | "agentId" | "channelId" | "surfaceBindingId",
    AnyPgColumn
  >,
) => sql`coalesce((
  SELECT nb.id FROM surface_bindings nb
  JOIN slack_installations ni ON ni.id = nb.installation_id
  JOIN slack_installations li ON li.team_id = ni.team_id
  WHERE li.id = ${link.installationId} AND nb.agent_id = ${link.agentId}
    AND nb.external_surface_id = ${link.channelId} AND nb.revoked_at IS NULL
  LIMIT 1), ${link.surfaceBindingId})`;

// Whether the outer statement's `session_links` thread answering its `turns`
// row is one outsiders read whoever is in its channel: a guest or a person of
// another organization asked, or the channel is shared or of unknown kind.
// Who is in the channel is asked as the row is sent.
const readOutside = sql`(
  coalesce(${turnAskedByOutsider}, false)
  OR NOT EXISTS (
    SELECT 1 FROM surface_bindings sb
    WHERE sb.id = ${bindingNowOf(sessionLinks)}
      AND (sb.surface_kind = 'dm'
        OR (sb.surface_kind IS NOT NULL AND NOT sb.external_shared)))
)`;

/**
 * Whether everyone who reads the channel is known, now, to be of the company:
 * asked last before a post that depends on it, and of each channel a
 * session's answers land in before it is handed the agent's memory.
 */
export async function readByMembersOnly(
  db: Database,
  channel: { installationId: string | null; channelId: string | null },
): Promise<boolean> {
  const [row] = rowsOf<{ only: boolean }>(
    await db.execute(
      sql`SELECT ${channelReadByMembersNow(
        sql`${channel.installationId}::uuid`,
        sql`${channel.channelId}::text`,
      )} AS only`,
    ),
  );
  return row?.only === true;
}

/**
 * Whether a channel has a guest, as Slack's words kept here tell it: `absent`
 * only while `readByMembersOnly` holds, `present` for anyone in its list known
 * to be no member, however old that word is, and `unknown` for the rest.
 */
export async function channelGuestsNow(
  db: Database,
  channel: { installationId: string; channelId: string },
): Promise<PersonalPostGuests> {
  if (await readByMembersOnly(db, channel)) return "absent";
  const [row] = rowsOf<{ present: boolean }>(
    await db.execute(sql`SELECT EXISTS (
      SELECT 1 FROM slack_channel_member_cache mc
      JOIN slack_people_kinds k ON k.installation_id = mc.installation_id
        AND k.slack_user_id = ANY (mc.member_ids)
      WHERE mc.installation_id = ${channel.installationId}::uuid
        AND mc.channel_id = ${channel.channelId}::text
        AND k.kind <> 'member') AS present`),
  );
  return row?.present === true ? "present" : "unknown";
}

/**
 * Whether a person's name may be said in link `linkId`'s thread, should only
 * members read its channel as it is sent.
 */
export async function nameableThread(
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
 * addresses are never to be named there, `endsWait` when the turn is the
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
  installationId: string | null;
  teamId: string | null;
  channelId: string | null;
  surfaceKind: string | null;
  externalShared: boolean;
  externalSharedAt: Date | null;
  /** The channel's switch: `paused` is on, and stopped for a guest. */
  agentAccount: "on" | "off" | "paused";
  sharedTools: boolean;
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
  installationId: surfaceBindings.installationId,
  teamId: sql<string | null>`(SELECT i.team_id FROM slack_installations i
    WHERE i.id = ${surfaceBindings.installationId})`,
  channelId: surfaceBindings.externalSurfaceId,
  surfaceKind: surfaceBindings.surfaceKind,
  externalShared: surfaceBindings.externalShared,
  // What a binding no longer live heard is not known of the channel now.
  externalSharedAt: sql<Date | null>`CASE
    WHEN ${surfaceBindings.revokedAt} IS NULL
    THEN ${surfaceBindings.externalSharedAt} END`.mapWith(
    surfaceBindings.externalSharedAt,
  ),
  sharedTools: surfaceBindings.sharedTools,
  agentAccount: sql<"on" | "off" | "paused">`CASE
    WHEN ${surfaceBindings.revokedAt} IS NOT NULL OR NOT ${agentAccountOn()}
      THEN 'off'
    WHEN ${surfaceBindings.agentAccountGuestPausedAt} IS NOT NULL THEN 'paused'
    ELSE 'on' END`,
};

/** The live binding of an agent's channel. */
const bindingOf = async (
  db: Database,
  agentId: string,
  channelId: string,
): Promise<SessionSlackChannel | undefined> => {
  const [binding] = await db
    .select(sharing)
    .from(surfaceBindings)
    .where(
      and(
        eq(surfaceBindings.agentId, agentId),
        eq(surfaceBindings.surface, "slack"),
        eq(surfaceBindings.externalSurfaceId, channelId),
        isNull(surfaceBindings.revokedAt),
      ),
    )
    .limit(1);
  return binding;
};

/**
 * The binding of every Slack thread the session is linked to, one detached
 * since included, as the session holds what was said there, and of the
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
            eq(surfaceBindings.id, bindingNowOf(sessionLinks)),
          )
          .where(eq(sessionLinks.sessionId, input.sessionId));
  if (input.channelId !== null) {
    linked.push(await bindingOf(db, input.agentId, input.channelId));
  }
  return linked;
}

/**
 * The place of link `linkId`'s thread alone, judged as its session's is, and
 * the channel to ask Slack about again.
 */
export async function slackThreadPlace(
  db: Database,
  linkId: string,
): Promise<{ place: SessionSlackPlace; channel: SessionSlackChannel | null }> {
  const [channel] = await db
    .select(sharing)
    .from(sessionLinks)
    .innerJoin(
      surfaceBindings,
      eq(surfaceBindings.id, bindingNowOf(sessionLinks)),
    )
    .where(eq(sessionLinks.id, linkId));
  return { place: placeOf(channel, Date.now()), channel: channel ?? null };
}

/**
 * Of `sessionSlackChannels`, those the session's answers still go to: no
 * thread it left (`linkDetached`), nor its parent conversation's channel once
 * it left that or is shown to fewer people.
 */
async function channelsNotLeft(
  db: Database,
  input: { sessionId: string; agentId: string; channelId: string | null },
): Promise<SessionSlackChannel[]> {
  const l = alias(sessionLinks, "l");
  const linked = await db
    .select({ ...sharing, left: sql<boolean>`${linkDetached()}` })
    .from(l)
    .innerJoin(surfaceBindings, eq(surfaceBindings.id, bindingNowOf(l)))
    .where(eq(l.sessionId, input.sessionId));
  const attached = linked.flatMap(({ left, ...channel }) =>
    left ? [] : [channel],
  );
  const parent = input.channelId;
  if (
    parent === null ||
    linked.some(({ left, channelId }) => left && channelId === parent)
  ) {
    return attached;
  }
  const [shown] = rowsOf<{ narrowed: boolean }>(
    await db.execute(sql`SELECT ${linkedSessionNarrowed} AS narrowed
      FROM (SELECT ${input.sessionId}::uuid AS session_id) l`),
  );
  const channel = shown?.narrowed
    ? undefined
    : await bindingOf(db, input.agentId, parent);
  return channel === undefined ? attached : [...attached, channel];
}

/**
 * The channel of the routine whose run the session is: what a run proposes is
 * posted there, in no thread of the session's.
 */
async function routineChannels(
  db: Database,
  input: { sessionId: string | null; agentId: string },
): Promise<(SessionSlackChannel | undefined)[]> {
  if (input.sessionId === null) return [];
  const [routine] = await db
    .select({ channelId: routines.channelId })
    .from(routineRuns)
    .innerJoin(routines, eq(routines.id, routineRuns.routineId))
    .where(eq(routineRuns.sessionId, input.sessionId))
    .limit(1);
  return routine === undefined
    ? []
    : [await bindingOf(db, input.agentId, routine.channelId)];
}

/**
 * The channel of the thread a personal session is attached to: it has no link
 * there, and its posts may go with nobody reading them first.
 */
async function attachedChannels(
  db: Database,
  input: { sessionId: string | null; agentId: string },
): Promise<(SessionSlackChannel | undefined)[]> {
  if (input.sessionId === null) return [];
  const [thread] = await db
    .select({ channelId: threadPersonalSessions.channelId })
    .from(threadPersonalSessions)
    .where(eq(threadPersonalSessions.sessionId, input.sessionId));
  return thread === undefined
    ? []
    : [await bindingOf(db, input.agentId, thread.channelId)];
}

const everyChannel = async (
  db: Database,
  input: Parameters<typeof sessionSlackChannels>[1],
): Promise<(SessionSlackChannel | undefined)[]> => [
  ...(await sessionSlackChannels(db, input)),
  ...(await routineChannels(db, input)),
  ...(await attachedChannels(db, input)),
];

const known = (
  channels: readonly (SessionSlackChannel | undefined)[],
): SessionSlackChannel[] => channels.flatMap((channel) => channel ?? []);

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

/**
 * Whether one channel lets a session use connected tools (`SessionToolsPlace`).
 * One that does while it is shared is asked about again as often as one that
 * is not: another organization may have joined since.
 */
function toolsIn(
  channel: SessionSlackChannel | undefined,
  workspace: SharedChannelSwitches,
  now: number,
): SessionToolsPlace {
  const place = placeOf(channel, now);
  if (place === "internal") return "open";
  if (place !== "external") return place;
  const refused = sharedChannelRefusal("tools", {
    sharing: sharingHeard(
      { externalShared: true, heardAt: channel?.externalSharedAt ?? null },
      now,
    ),
    workspace,
    channel: { tools: channel?.sharedTools === true, files: false },
  });
  if (refused === null) return "shared";
  if (refused === "unconfirmed") return "stale";
  return refused === "workspace_off" ? refused : "channel_off";
}

type PlaceInput = {
  sessionId: string;
  agentId: string;
  parentConversationId: string | null;
};

/**
 * Whose place a session's is: its own, or, of one doing work another agent
 * handed it, the place of who handed it on, where what it writes goes back
 * to. Work handed on is never handed on again, so one step says it.
 */
async function placedAs(
  db: Database,
  input: Omit<PlaceInput, "sessionId"> & { sessionId: string | null },
): Promise<typeof input> {
  if (input.sessionId === null) return input;
  const giver = alias(sessions, "giver");
  const [handed] = await db
    .select({
      agentId: sessions.handedByAgentId,
      sessionId: sessions.handedFromSessionId,
      parentConversationId: giver.parentConversationId,
    })
    .from(sessions)
    .leftJoin(giver, eq(giver.id, sessions.handedFromSessionId))
    .where(eq(sessions.id, input.sessionId));
  if (!handed?.agentId) return input;
  return {
    agentId: handed.agentId,
    sessionId: handed.sessionId ?? input.sessionId,
    parentConversationId:
      handed.sessionId === null
        ? input.parentConversationId
        : handed.parentConversationId,
  };
}

const channelInput = async <S extends string | null>(
  db: Database,
  input: Omit<PlaceInput, "sessionId"> & { sessionId: S },
) => {
  const placed = await placedAs(db, input);
  return {
    sessionId: placed.sessionId as S,
    agentId: placed.agentId,
    channelId:
      placed.parentConversationId === null
        ? null
        : await conversationChannelOf(db, placed.parentConversationId),
  };
};

/**
 * The channel with the agent's own switch there: one another agent was
 * handed work in has only that agent's, and none where it is not in it.
 */
async function switchedFor(
  db: Database,
  agentId: string,
  channel: SessionSlackChannel,
): Promise<SessionSlackChannel> {
  if (channel.channelId === null) return channel;
  const own = await bindingOf(db, agentId, channel.channelId);
  return own === undefined || own.teamId !== channel.teamId
    ? channel
    : { ...channel, agentId, agentAccount: own.agentAccount };
}

/**
 * Who reads a channel, as last heard from Slack. Someone from outside is in it
 * when another organization shares it, or a guest or a person of one is on its
 * fresh list. It is the company's own only when the binding and that list both
 * say so; anything not heard, or heard too long ago, is `unknown`.
 */
async function audienceOf(
  db: Database,
  channel: SessionSlackChannel | undefined,
): Promise<SlackAudience> {
  const unknown = { kind: "unknown" } as const;
  if (channel === undefined) return unknown;
  if (channel.surfaceKind === "dm") return { kind: "dm" };
  const { teamId, channelId, installationId } = channel;
  if (teamId === null || channelId === null) return unknown;
  const at = { slackTeamId: teamId, channelId };
  const place = placeOf(channel, Date.now());
  if (place === "external") return { kind: "shared_channel", ...at };
  if (place !== "internal") return unknown;
  const [row] = rowsOf<{ outsider: boolean; members: boolean }>(
    await db.execute(
      sql`SELECT ${channelHasOutsiderNow(
        sql`${installationId}::uuid`,
        sql`${channelId}::text`,
      )} AS outsider, ${channelReadByMembersNow(
        sql`${installationId}::uuid`,
        sql`${channelId}::text`,
      )} AS members`,
    ),
  );
  if (row?.outsider === true) return { kind: "shared_channel", ...at };
  if (row?.members !== true) return unknown;
  switch (channel.surfaceKind) {
    case "public_channel":
      return { kind: "workspace", ...at };
    case "private_channel":
      return { kind: "channel", ...at };
    default:
      return unknown;
  }
}

/** `audienceOf` the agent's channel of these ids; one it is not in is unknown. */
export async function agentChannelAudience(
  db: Database,
  agentId: string,
  at: { slackTeamId: string; channelId: string },
): Promise<SlackAudience> {
  const channel = await bindingOf(db, agentId, at.channelId);
  return audienceOf(
    db,
    channel?.teamId === at.slackTeamId ? channel : undefined,
  );
}

/**
 * The Slack side of a session's place, for the workspace MCP egress and the
 * agent's memory, and the channels to ask Slack about again
 * (`SessionPlaceParticipation`).
 */
export const slackSessionPlaceParticipation = {
  place: async (db: Database, input: PlaceInput): Promise<SessionSlackPlace> =>
    sessionSlackPlace(db, await channelInput(db, input)),
  tools: async (
    db: Database,
    input: Omit<PlaceInput, "sessionId"> & { sessionId: string | null },
  ): Promise<SessionToolsPlace> => {
    const channels = await everyChannel(db, await channelInput(db, input));
    if (channels.length === 0) return "open";
    const [bound] = known(channels);
    if (bound === undefined) return "unconfirmed";
    const workspace = await workspaceSharedChannelUses(db, bound.workspaceId);
    const places = channels.map((channel) =>
      toolsIn(channel, workspace, Date.now()),
    );
    // The channel that lets it least decides.
    for (const place of [
      "workspace_off",
      "channel_off",
      "unconfirmed",
      "stale",
      "shared",
    ] as const) {
      if (places.includes(place)) return place;
    }
    return "open";
  },
  channelsEverIn: async (
    db: Database,
    input: Omit<PlaceInput, "sessionId"> & { sessionId: string | null },
  ): Promise<SessionSlackChannel[]> =>
    known(await everyChannel(db, await channelInput(db, input))),
  channelsAnsweredNow: async (
    db: Database,
    input: PlaceInput,
  ): Promise<SessionSlackChannel[]> => {
    const placed = await channelInput(db, input);
    const channels = [
      ...(await channelsNotLeft(db, placed)),
      ...known(await routineChannels(db, placed)),
    ];
    if (placed.agentId === input.agentId) return channels;
    const own: SessionSlackChannel[] = [];
    for (const channel of channels) {
      own.push(await switchedFor(db, input.agentId, channel));
    }
    return own;
  },
  audiences: async (
    db: Database,
    input: Omit<PlaceInput, "sessionId"> & { sessionId: string | null },
  ): Promise<SlackAudience[]> =>
    Promise.all(
      (await everyChannel(db, await channelInput(db, input))).map((channel) =>
        audienceOf(db, channel),
      ),
    ),
  readByMembersOnly,
};
