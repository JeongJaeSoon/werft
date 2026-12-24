import type {
  ChannelMemberQuestion,
  ChannelMembership,
} from "./channel-member-checkable.ts";

/** Where people read what an agent says, as Werft's own rows hold it. */
export type PeoplePlace =
  | {
      kind: "channel";
      channelId: string;
      /**
       * Its members' alone: not known to be public (a kind no one heard is
       * held private), or asked of a guest, whose public channels are too.
       */
      private: boolean;
    }
  | { kind: "dm"; personUserId: string };

/** One person: a Werft user, or a Slack account of an install. */
export type PlacePerson =
  | { kind: "user"; id: string }
  | { kind: "slack_user"; id: string; installationId: string | null };

/** Who answers for a private channel of a Werft user, in words of its own. */
type UserMembers<Answer> = {
  membership(input: ChannelMemberQuestion): Promise<Answer>;
};

/** Who answers for a private channel of either kind of person. */
export type PlaceMembers = UserMembers<ChannelMembership> & {
  /** A Slack account of the place's install. */
  slackMembership(
    input: Omit<ChannelMemberQuestion, "userId"> & {
      installationId: string;
      slackUserId: string;
    },
  ): Promise<ChannelMembership>;
};

/**
 * Whether a person is in a place of the agent's now: the one question the
 * policy, a turn's read tools and a due follow-up all ask. A public channel is
 * `open` and asks no one, a DM is its own person's, and a private channel is
 * its members' as `members` answers. What cannot be told is never a yes.
 * Whether the person may use the agent, or the place is shared or has guests
 * in it, is not said here.
 */
export async function personInPlace<Answer = ChannelMembership>(
  members: UserMembers<Answer> | PlaceMembers,
  asked: {
    workspaceId: string;
    agentId: string;
    place: PeoplePlace;
    person: PlacePerson;
  },
): Promise<Answer | ChannelMembership | "open"> {
  const { workspaceId, agentId, place, person } = asked;
  if (place.kind === "dm") {
    return person.kind === "user" &&
      person.id.toLowerCase() === place.personUserId.toLowerCase()
      ? "member"
      : "not_member";
  }
  if (!place.private) return "open";
  const channel = { workspaceId, agentId, channelId: place.channelId };
  if (person.kind === "user") {
    return members.membership({ ...channel, userId: person.id });
  }
  return person.installationId !== null && "slackMembership" in members
    ? members.slackMembership({
        ...channel,
        installationId: person.installationId,
        slackUserId: person.id,
      })
    : "unconfirmed";
}
