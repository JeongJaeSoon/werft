/** Who a conversation to hide or delete is between. */
export type ConversationParties =
  /** One person and an agent. */
  | {
      kind: "personal";
      /** Null where Werft knows of no such person. */
      personUserId: string | null;
      /** Their account is deactivated; one blocked for a while is not. */
      departed: boolean;
    }
  | {
      kind: "team";
      /**
       * Whether an active owner is in the private Slack channel it is in now:
       * `unknown` where Slack does not say who is. Null for one anywhere else.
       */
      channelOwners: ChannelOwners | null;
    }
  | {
      /** A session of no conversation, shown to people or a team chosen for it. */
      kind: "shared";
      /** An active owner is one of those who see it. */
      owners: boolean;
    }
  /** The talk of a team that no longer manages the agent: nobody reads it. */
  | { kind: "closed_talk" };

export type ChannelOwners = "some" | "none" | "unknown";

/** A signed-in person of the workspace. No agent and no API key is one. */
export type ConversationActor = {
  userId: string;
  owner: boolean;
  primaryOwner: boolean;
  /** They see the conversation, but for its being hidden. */
  sees: boolean;
};

/** Why a person may not do it. */
export type ConversationRefusal =
  /** Not told apart from a conversation that is not there. */
  | "not_found"
  | "owner_only"
  | "primary_owner_only"
  /** They do not see it, and only who sees it hides it. */
  | "unseen"
  /** An owner in the private channel deletes it. */
  | "owner_in_channel"
  /** An owner the session is shared with deletes it. */
  | "owner_in_share"
  /** Slack does not say whether an owner is in the private channel. */
  | "channel_unknown";

export type ConversationAct = "hide" | "delete";

/**
 * The one table of who hides a conversation, or brings it back, and who
 * deletes it: null for a person who may.
 */
export function conversationRefusal(
  act: ConversationAct,
  parties: ConversationParties,
  actor: ConversationActor,
): ConversationRefusal | null {
  if (parties.kind === "personal") {
    const own = parties.personUserId === actor.userId;
    if (parties.departed) {
      if (actor.primaryOwner) return null;
      return actor.owner ? "primary_owner_only" : "not_found";
    }
    if (act === "hide") {
      if (own) return null;
      return actor.owner ? "unseen" : "not_found";
    }
    if (actor.owner) return null;
    return own || actor.sees ? "owner_only" : "not_found";
  }
  if (parties.kind === "closed_talk") {
    if (!actor.owner) return "not_found";
    return act === "delete" ? null : "unseen";
  }
  if (!actor.owner) return actor.sees ? "owner_only" : "not_found";
  if (actor.sees) return null;
  if (parties.kind === "shared") {
    if (act === "hide") return "unseen";
    return parties.owners ? "owner_in_share" : null;
  }
  if (parties.channelOwners === null) return "not_found";
  if (act === "hide") return "unseen";
  switch (parties.channelOwners) {
    case "none":
      return null;
    case "some":
      return "owner_in_channel";
    case "unknown":
      return "channel_unknown";
  }
}

/** Whether what is done to the conversation takes a reason they write. */
export const asksWrittenReason = (parties: ConversationParties): boolean =>
  parties.kind === "personal" && parties.departed;

/**
 * Whether the hidden conversation is in the person's list: their own, one an
 * owner sees, and one whose deletion they booked or, as the primary owner,
 * are told of.
 */
export const listsHidden = (
  parties: ConversationParties,
  actor: ConversationActor,
  deletion: { bookedBy: string | null } | null,
): boolean =>
  (parties.kind === "personal" &&
    !parties.departed &&
    parties.personUserId === actor.userId) ||
  (actor.owner &&
    (actor.sees ||
      (deletion !== null &&
        (actor.primaryOwner || deletion.bookedBy === actor.userId))));

/**
 * Whether they may call the booked deletion off: an owner who has it in their
 * list, or who may delete it. Where Slack does not say who is in the channel,
 * the side that deletes nothing is taken.
 */
export const mayCallOff = (
  parties: ConversationParties,
  actor: ConversationActor,
  deletion: { bookedBy: string | null },
): boolean => {
  if (!actor.owner) return false;
  const refused = conversationRefusal("delete", parties, actor);
  return (
    refused === null ||
    refused === "channel_unknown" ||
    listsHidden(parties, actor, deletion)
  );
};

/** A session taken on or forked from one of the conversation's. */
export type ConversationCopy = {
  /** Shown to one person alone, who is `personUserId`. */
  personal: boolean;
  personUserId: string | null;
  /** The person who hides or restores the conversation sees it. */
  sees: boolean;
};

/**
 * Whether the copy is hidden, and brought back, together with the
 * conversation: one of the same kind that the same person may hide. Deleting
 * takes every copy.
 */
export const copyGoesWith = (
  parties: ConversationParties,
  copy: ConversationCopy,
): boolean =>
  parties.kind === "personal"
    ? copy.personal &&
      copy.personUserId !== null &&
      copy.personUserId === parties.personUserId
    : !copy.personal && copy.sees;
