import type { AuthorizationSurface, Principal } from "@werft-ai/contracts";
import type {
  GuestDoor,
  PrivateChannelPlace,
  SessionOrigin,
  SessionViewerIdentity,
} from "../sessions/ports/session-share-store.ts";
import type { ChannelMemberCheckable } from "../surface/ports/channel-member-checkable.ts";
import { personInPlace } from "../surface/ports/person-in-place.ts";
import type { GuestStanding } from "./guest-standing.ts";
import type { IdentityReading } from "./policy.ts";
import { routineRunSeen } from "./routine-run-private-channels.ts";

// Member checks that may ask Slack run at once per decision; more would spend
// the Slack install's rate limit on one list. Those of the cached lists alone
// all go together.
const CHANNEL_CHECKS_AT_ONCE = 8;

type Reading = Extract<IdentityReading, { status: "ok" }>;

/**
 * `cached` (a read across sessions) asks the cached member lists alone and
 * says which it is still `pending` on; `inline` (a decision on one session)
 * asks Slack when no list is cached.
 */
type Mode = "inline" | "cached";

/** The channels' conversations the person is in, and those still being read. */
type Seen = { seen: string[]; pending: boolean; waiting: string[] };

/** What a person's doors come to, as a viewer of sessions or conversations. */
export type Doors = Seen & { guest?: GuestDoor };

export const same = (a: string | null | undefined, b: string | null) =>
  !!a && b !== null && a.toLowerCase() === b.toLowerCase();

/** A personal key looks as its creator; an agent key is no member and looks as itself. */
export function viewerOf(reading: {
  principal: Principal;
  keyCreator?: { userId: string };
  keyAgentId?: string;
}): SessionViewerIdentity {
  const { principal } = reading;
  if (principal.kind === "user")
    return { userId: principal.id, apiKeyId: null, keyAgentId: null };
  if (principal.kind === "api_key") {
    return {
      userId: reading.keyCreator?.userId ?? null,
      apiKeyId: principal.id,
      keyAgentId: reading.keyAgentId ?? null,
    };
  }
  // An allowed bot looks as its agent, as that agent's key does.
  return {
    userId: null,
    apiKeyId: null,
    keyAgentId: reading.keyAgentId ?? null,
  };
}

/** Whose session it is: the person it was made for, or the key of one no person is behind. */
export const holds = (origin: SessionOrigin, viewer: SessionViewerIdentity) =>
  origin.creatorUserId === null
    ? same(origin.creatorApiKeyId, viewer.apiKeyId)
    : same(origin.creatorUserId, viewer.userId);

const nobody = (): Seen => ({ seen: [], pending: false, waiting: [] });

export function createChannelDoors(deps: {
  members: ChannelMemberCheckable | undefined;
  mayUse(
    reading: Reading,
    workspaceId: string,
    agentId: string,
  ): Promise<boolean>;
  storageUnavailable?: ((error: unknown) => boolean) | undefined;
  logger?:
    | {
        info(message: string, fields?: Readonly<Record<string, unknown>>): void;
        warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
      }
    | undefined;
}) {
  const { members, logger } = deps;

  // The places whose channel the person is in now. An event or a click from
  // that very channel (its channel read from the signed Slack payload) is a
  // member's, so Slack is not asked. One in the thread work left for a code
  // channel reaches the work without being in that. Whatever cannot be
  // confirmed is left out.
  async function membersOf(
    userId: string,
    surface: AuthorizationSurface,
    workspaceId: string,
    places: readonly PrivateChannelPlace[],
    mode: Mode,
    allowed: (place: PrivateChannelPlace) => Promise<boolean>,
  ): Promise<Seen> {
    const fromChannel = (place: PrivateChannelPlace) =>
      surface.kind === "slack" &&
      (surface.channel_id === place.channelId ||
        surface.channel_id === place.openedFromChannelId) &&
      same(surface.agent_id, place.agentId);
    const ask = places.filter(
      (place) => fromChannel(place) || members !== undefined,
    );
    const found = nobody();
    const sees = async (place: PrivateChannelPlace) => {
      try {
        if (!(await allowed(place))) return false;
        if (fromChannel(place)) return true;
        if (members === undefined) return false;
        const answer = await personInPlace<boolean | "pending">(
          {
            membership: async (asked) => {
              if (mode === "inline") return members.isMember(asked);
              const cached = await members.cachedMembership(asked);
              return cached === "pending" ? cached : cached === "member";
            },
          },
          {
            workspaceId,
            agentId: place.agentId.toLowerCase(),
            place: {
              kind: "channel",
              channelId: place.channelId,
              private: true,
            },
            person: { kind: "user", id: userId },
          },
        );
        if (answer === "pending") {
          found.pending = true;
          found.waiting.push(place.conversationId);
        }
        return answer === true;
      } catch (error) {
        if (deps.storageUnavailable?.(error)) throw error;
        logger?.warn("Private channel access unconfirmed; hidden", {
          error_name: error instanceof Error ? error.name : typeof error,
        });
        return false;
      }
    };
    const atOnce = mode === "cached" ? ask.length : CHANNEL_CHECKS_AT_ONCE;
    for (let at = 0; at < ask.length; at += atOnce) {
      const batch = ask.slice(at, at + atOnce);
      const answers = await Promise.all(batch.map(sees));
      batch.forEach((place, i) => {
        if (answers[i]) found.seen.push(place.conversationId);
      });
    }
    return found;
  }

  // For a private channel's sessions: a person who may use the agent and is a
  // member of the channel now; never a key.
  async function privateSeen(
    reading: Reading,
    surface: AuthorizationSurface,
    workspaceId: string,
    places: readonly PrivateChannelPlace[],
    mode: Mode,
  ): Promise<Seen> {
    const { principal } = reading;
    const unknown = places.filter((place) => place.kindUnknown === true);
    if (unknown.length > 0) {
      logger?.warn("Channel kind unknown; held private", {
        event: "session.private_channel.kind_unknown",
        conversation_count: unknown.length,
      });
    }
    if (places.length === 0 || principal.kind === "api_key") return nobody();
    if (principal.kind !== "user") {
      const { routineChannelId, keyAgentId } = reading;
      return {
        ...nobody(),
        seen: routineRunSeen(routineChannelId, keyAgentId, places, mode),
      };
    }
    return membersOf(
      principal.id,
      surface,
      workspaceId,
      places,
      mode,
      async (place) => {
        const agentId = place.agentId.toLowerCase();
        if (await deps.mayUse(reading, workspaceId, agentId)) return true;
        logger?.info("Private channel hidden; agent usage denied", {
          event: "session.private_channel.usage_denied",
          reason: "usage_denied",
          workspace_id: workspaceId,
          agent_id: agentId,
          channel_id: place.channelId,
        });
        return false;
      },
    );
  }

  /**
   * The doors of the private channels at `places`, and for a guest also of
   * the public ones `publicPlaces` reads. One the setting keeps out passes
   * none; a guest's personal key passes the public ones its creator does.
   */
  return async function doorsOf(
    reading: Reading,
    surface: AuthorizationSurface,
    workspaceId: string,
    guest: GuestStanding | null,
    places: readonly PrivateChannelPlace[],
    publicPlaces: () => Promise<readonly PrivateChannelPlace[]>,
    mode: Mode,
  ): Promise<Doors> {
    if (guest?.admitted === false) {
      return { ...nobody(), guest: { publicIn: [], dms: false } };
    }
    const closed = await privateSeen(
      reading,
      surface,
      workspaceId,
      places,
      mode,
    );
    if (guest === null) return closed;
    const open = await membersOf(
      guest.userId,
      surface,
      workspaceId,
      await publicPlaces(),
      mode,
      async () => true,
    );
    return {
      seen: closed.seen,
      pending: closed.pending || open.pending,
      waiting: [...closed.waiting, ...open.waiting],
      guest: { publicIn: open.seen, dms: true },
    };
  };
}
