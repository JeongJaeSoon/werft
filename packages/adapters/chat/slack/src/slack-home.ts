import type {
  AnswerAccountAskRequest,
  SlackInteractionValue,
} from "@werft-ai/contracts";
import type {
  AskedRequest,
  SurfaceConversationScope,
} from "@werft-ai/platform";
import type { SlackPerson } from "./slack-confirmed-person.ts";
import type { HomeAccounts, HomeWork } from "./slack-home-view.ts";
import type { PressApp, Pressed } from "./slack-press-host.ts";

/** Whose Home tab, and of which agent's app. */
export type HomeAt = {
  workspaceId: string;
  agentId: string;
  slackAppId: string;
  appId: string;
  teamId: string;
  slackUserId: string;
};

/** `HomeAt` of one who pressed, and nothing else the press carries. */
export const homeAtOf = (
  pressed: Pick<Pressed, "agentId" | "userId" | "teamId" | keyof PressApp>,
): HomeAt => ({
  workspaceId: pressed.workspaceId,
  agentId: pressed.agentId,
  slackAppId: pressed.slackAppId,
  appId: pressed.appId,
  teamId: pressed.teamId,
  slackUserId: pressed.userId,
});

export type ConfirmedPerson = Extract<SlackPerson, { kind: "confirmed" }>;

/** What a button of the lists asks of a routine or a look back. */
export type HomeMove = {
  act: "routine_pause" | "routine_resume" | "follow_up_stop";
  id: string;
};

/**
 * What the Home tab reads and moves in Werft, each as the console would for
 * the person, who was confirmed (`confirmSlackPerson`) just before.
 */
export type SlackHome = {
  work(person: ConfirmedPerson, at: HomeAt): Promise<HomeWork>;
  accounts(person: ConfirmedPerson, at: HomeAt): Promise<HomeAccounts>;
  /**
   * Of the channels, those opened as code channels: each is one person's work,
   * named by its title, and no channel the agent is connected to.
   */
  codeChannels(
    workspaceId: string,
    channelIds: readonly string[],
  ): Promise<ReadonlySet<string>>;
  /** A request, and the card that asks it in its thread; null with none. */
  cardOf(
    agentId: string,
    request: Pick<SlackInteractionValue, "s" | "r">,
  ): Promise<{
    channelId: string;
    threadTs: string;
    messageTs: string;
    asked: AskedRequest;
    /** Who hears of the session's conversation, as its card is guarded. */
    conversationScope: SurfaceConversationScope | null;
  } | null>;
  /**
   * `unchanged`: it was so already. `refused` says neither why nor whether
   * there is such a thing. `moved_unposted`: a routine on again whose runs
   * post nothing in its channel.
   */
  move(
    person: ConfirmedPerson,
    at: HomeAt,
    move: HomeMove,
  ): Promise<"moved" | "moved_unposted" | "unchanged" | "refused">;
  /**
   * Their answer to a question about their account of an MCP server, taken
   * once. `refused`: it takes none, or is no question of theirs.
   */
  answerAccount(
    person: ConfirmedPerson,
    at: HomeAt,
    askId: string,
    answer: AnswerAccountAskRequest,
  ): Promise<"taken" | "refused">;
  /**
   * Unlinks an account of the person's own, for every agent. What they asked
   * for through it stops after, whatever comes of this call.
   */
  unlink(
    person: ConfirmedPerson,
    at: HomeAt,
    linkedAccountId: string,
  ): Promise<"unlinked" | "refused">;
  /** Has the tab drawn again for its person, soon after. */
  redraw(at: HomeAt): Promise<void>;
};
