import type {
  BindingListen,
  BindingMode,
  ConversationId,
  ConversationKind,
  ConversationRollout,
  ConversationTopicId,
  ConversationTurnDecision,
  ConversationTurnId,
  ConversationTurnState,
  SurfaceBindingStatus,
  UserLocale,
} from "@werft-ai/contracts";
import type { FollowUpTurnWrite } from "../../conversations/ports/follow-up-store.ts";
import type { ShadowDay } from "../shadow-day.ts";

/** A message an introduction's turn reads: its Slack ts and who wrote it. */
export type ChannelIntroductionSource = { ts: string; slackUserId: string };

/**
 * Where a channel's one introduction stands. Its row is written before any
 * model is asked, so a channel a person invited the agent to, or chose in the
 * console, is introduced once, whatever is sent again. A channel chosen in the
 * console is `awaiting_join` until the agent's app is in it and the agent is
 * published; an invite of it names the inviter then. Then `awaiting_approval`
 * while its private channel waits for one of the agent's managers, and `queued`
 * for its turn. Its turn
 * written, `turn_queued`; then, by what the turn decided, `recorded` (an
 * introduction kept and not posted while posting is off), `posting` and
 * `posted`, or `silent` (nothing to say). Closed with no turn: a guest or a
 * person of another organization is in the channel (`guests_present`), the
 * channel is no longer one to introduce (`withdrawn`), or its day passed or
 * its tries were used up (`expired`). A team with no budget at all gets the
 * fixed greeting and no turn (`greeted`).
 */
export const CHANNEL_INTRODUCTION_STATES = [
  "awaiting_join",
  "awaiting_approval",
  "queued",
  "turn_queued",
  "recorded",
  "posting",
  "posted",
  "silent",
  "greeted",
  "guests_present",
  "withdrawn",
  "expired",
] as const;
export type ChannelIntroductionState =
  (typeof CHANNEL_INTRODUCTION_STATES)[number];

/** Why a channel is not introduced now; nothing is written for it. */
export type ChannelIntroductionSkip =
  | "binding_off"
  | "not_listening"
  | "rollout_not_on"
  | "not_ready";

/** What is read of the channel's live binding and its agent for the step. */
export type ChannelIntroductionPlace = {
  mode: BindingMode;
  listen: BindingListen;
  status: SurfaceBindingStatus;
  rollout: ConversationRollout;
  shadowDay: ShadowDay;
};

export type ChannelIntroductionStore = {
  /**
   * After a person invited the agent's bot to the channel: writes the
   * channel's introduction at the step its binding and agent allow now, or
   * names the inviter on one awaiting its join and moves it to that step.
   * `introduced_before` when the channel has one in any other state;
   * `no_binding` when the channel has no live binding.
   */
  claim(input: {
    installationId: string;
    channelId: string;
    inviterSlackUserId: string;
  }): Promise<
    | ChannelIntroductionState
    | ChannelIntroductionSkip
    | "introduced_before"
    | "no_binding"
  >;
  /**
   * After one of the agent's managers approved the private channel: an
   * introduction awaiting that approval is queued, or removed when the
   * channel is no longer one to introduce, so a later invite may write it
   * again. `none` when no introduction awaits it.
   */
  approved(
    installationId: string,
    channelId: string,
  ): Promise<ChannelIntroductionState | ChannelIntroductionSkip | "none">;
};

/** One task an introduction offers: its line, and the model's draft of it. */
export type ChannelIntroductionDraft = {
  title: string;
  goal: string;
  doneWhen: string;
  repository: string | null;
};

/** A channel's introduction, by its install and channel. */
export type ChannelIntroductionKey = {
  installationId: string;
  channelId: string;
};

/** An introduction the pass moves on, as its row stood when read. */
export type DueChannelIntroduction = ChannelIntroductionKey & {
  workspaceId: string;
  agentId: string;
  /** The Slack team of the install. */
  teamId: string;
  state: Extract<
    ChannelIntroductionState,
    "queued" | "turn_queued" | "posting"
  >;
  /** When the person invited the agent or chose the channel, epoch ms. */
  invitedAt: number;
  /** False for a channel chosen in the console that no person invited the bot to. */
  invited: boolean;
  /** Its app hears an emoji put on a message. */
  emoji: boolean;
  /** True when the channel hears mentions alone, so no tasks are offered in it. */
  quiet: boolean;
  /** The language the agent's active release fixed; null when it follows the person. */
  fixedLanguage: UserLocale | null;
  /** The Werft language of the person who invited it; null when not known. */
  inviterLanguage: UserLocale | null;
  /** When it was queued, epoch ms: the join, a private channel's approval, or the invite. */
  queuedAt: number;
  /** When its state last changed, epoch ms. */
  changedAt: number;
  /** How many turns were written for it. */
  attempt: number;
  turnId: ConversationTurnId | null;
  /** The channel's conversation and the topic its turns run in, once placed. */
  conversationId: ConversationId | null;
  topicId: ConversationTopicId | null;
};

/** The ways an introduction closes as its pass moves it on. */
export type ChannelIntroductionClose = Extract<
  ChannelIntroductionState,
  "recorded" | "silent" | "guests_present" | "withdrawn" | "expired"
>;

/** What writing an introduction's turn did. */
export type ChannelIntroductionWake =
  | {
      outcome: "issued";
      turnId: ConversationTurnId;
      expiresAt: Date;
      place: ConversationKind;
    }
  // Not at this try any more: another pass moved it.
  | { outcome: "moved" }
  // Closed: the channel is no longer one to introduce.
  | { outcome: "withdrawn" }
  // A message read for it was deleted since: read again on the next pass.
  | { outcome: "source_deleted" };

/**
 * The introductions' rows as their pass moves them: each step a write that
 * holds only while the row is still as it was read.
 */
export interface ChannelIntroductionTurnStore {
  /**
   * Up to `limit` introductions awaiting their join, whose app is in the
   * channel and whose agent is published, or whose binding is gone: each is
   * queued, held for its private channel's approval, or removed, as the
   * channel allows now, so a later choice writes it again. One whose channel
   * is not ready is left as it is.
   */
  joined(limit: number): Promise<void>;
  /**
   * Up to `limit` introductions to move on, `queued`, `turn_queued` or
   * `posting`, in key order after `after`.
   */
  due(
    limit: number,
    after?: ChannelIntroductionKey,
  ): Promise<DueChannelIntroduction[]>;
  /** Closes it; false when it moved since it was read. */
  close(
    intro: DueChannelIntroduction,
    to: ChannelIntroductionClose,
  ): Promise<boolean>;
  /** Back to `queued` for its next try, its turn ended with no decision. */
  requeue(intro: DueChannelIntroduction): Promise<boolean>;
  /**
   * The channel's conversation, and a topic with no Slack thread yet, which
   * every try of it runs in: written once. Null when it moved since.
   */
  placeAtomic(intro: DueChannelIntroduction): Promise<{
    conversationId: ConversationId;
    topicId: ConversationTopicId;
  } | null>;
  /**
   * Writes its turn `running` with its permit, the agent its requester and
   * root none, the messages whose text the turn holds as its sources, and
   * moves it to `turn_queued` at the next try, together or not at all, and
   * only while its channel is still one to introduce.
   */
  wakeAtomic(input: {
    intro: DueChannelIntroduction & {
      conversationId: ConversationId;
      topicId: ConversationTopicId;
    };
    /** The channel's messages whose text the turn holds. */
    sources: readonly ChannelIntroductionSource[];
    turn: FollowUpTurnWrite;
  }): Promise<ChannelIntroductionWake>;
  /**
   * For a team with no budget, or a channel that hears mentions alone: the
   * fixed greeting and how to call the agent, with the listening notice if the
   * channel is owed it, into the outbox once, and `greeted`, with no turn
   * asked (or, from `turn_queued`, the turn's words dropped). `withdrawn`
   * when the channel is no longer one to introduce; `moved` when it moved
   * since. Written in `language`.
   */
  greetAtomic(
    intro: DueChannelIntroduction,
    language: UserLocale,
  ): Promise<"greeted" | "withdrawn" | "moved">;
  /** How its turn stands; null for a turn not found. */
  turnOf(turnId: ConversationTurnId): Promise<{
    state: ConversationTurnState;
    decision: ConversationTurnDecision | null;
  } | null>;
  /**
   * Its words and offered tasks as the turn decided them, into the outbox
   * once, at the top of its channel: `posting`. `withdrawn` when the
   * channel is no longer one to introduce; `moved` when it moved since;
   * `quiet`, with nothing written, when the channel hears mentions alone now,
   * so it is greeted instead.
   */
  postAtomic(
    intro: DueChannelIntroduction,
  ): Promise<"posting" | "quiet" | "withdrawn" | "moved">;
  /**
   * Once its post went out, its topic placed on the post and `posted`;
   * `waiting` while it has not; `expired` when the outbox gave it up.
   */
  placedAtomic(
    intro: DueChannelIntroduction,
  ): Promise<"posted" | "waiting" | "expired" | "moved">;
}
