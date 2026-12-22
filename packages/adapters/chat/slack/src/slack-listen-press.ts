import {
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
  type SlackBlockActionsPayload,
  type SlackNoticeMessage,
  slackListenUndoValueSchema,
  slackProposalValueSchema,
  type UserLocale,
} from "@werft-ai/contracts";
import type { SlackInteractionOutcome } from "./slack-interactions.ts";
import { slackListenUndone } from "./slack-listen-undone.ts";

export type ListenPress =
  /** The second button of a proposal's post. */
  | { kind: "mention_only"; proposalId: string }
  /** [Undo] on the line a change left. */
  | { kind: "undo"; bindingId: string };

/**
 * What a press came to: `changed`, the line telling the thread already
 * queued; `undone`, the line to show again without its [Undo]; or `told`,
 * nothing changed and the presser alone is told why.
 */
export type ListenPressResult =
  | { kind: "changed" }
  | {
      kind: "undone";
      line: { text: string; locale?: UserLocale; mentionUserIds: string[] };
      agentOff: boolean;
    }
  | { kind: "told"; message: SlackNoticeMessage; link_url?: string };

/**
 * Judges the presser and changes what the channel hears, or says why not.
 * The press is only read here; the judgment and the change are behind it.
 */
export type ListenChanger = {
  change(input: {
    press: ListenPress;
    agentId: string;
    workspaceId: string;
    /** The agent's Slack app as Werft keeps it, and its id at Slack. */
    slackAppId: string;
    appId: string;
    teamId: string;
    slackUserId: string;
    channelId: string;
    /** The post the button is on. */
    messageTs: string;
    /** The presser's language, which the line in the thread is in. */
    locale: UserLocale;
  }): Promise<ListenPressResult>;
};

type App = { workspaceId: string; slackAppId: string; appId: string };
type Place = {
  teamId: string;
  userId: string;
  channelId: string;
  threadTs: string;
};
type Pressed = Place &
  App & { agentId: string; botToken: string; locale: UserLocale };

const UNAVAILABLE: ListenPressResult = {
  kind: "told",
  message: "listenUnavailable",
};

/**
 * The two buttons that change what a channel hears, from the service they
 * are pressed in: answered at once, then the presser judged and the change
 * made by the changer, and what came of it told to the presser alone, or
 * the line the press was on shown again as the change was undone.
 */
export function createListenPress(host: {
  changer: ListenChanger | undefined;
  ok(result: string): SlackInteractionOutcome;
  defer(work: () => Promise<void>): void;
  botToken(workspaceId: string, slackAppId: string): Promise<string | null>;
  localeOf(agentId: string, app: App, input: Place): Promise<UserLocale>;
  channelLeftFor(agentId: string, app: App, input: Place): Promise<boolean>;
  tell(pressed: Pressed, text: string, linkUrl?: string): Promise<void>;
  edit(
    botToken: string,
    message: { channelId: string; ts: string; text: string; blocks: unknown[] },
  ): Promise<unknown>;
  failed(pressed: Pressed, error: unknown): void;
  handled(agentId: string, outcome: SlackInteractionOutcome): void;
}) {
  return async function pressListen(
    agentId: string,
    app: App,
    payload: SlackBlockActionsPayload,
    action: { action_id: string; value?: string | undefined },
  ): Promise<SlackInteractionOutcome> {
    let press: ListenPress;
    try {
      const value: unknown = JSON.parse(action.value ?? "");
      press =
        action.action_id === SLACK_INTERACTION_ACTIONS.listenUndo
          ? {
              kind: "undo",
              bindingId: slackListenUndoValueSchema.parse(value).b,
            }
          : {
              kind: "mention_only",
              proposalId: slackProposalValueSchema.parse(value).p,
            };
    } catch {
      return host.ok("ignored");
    }
    const input = {
      teamId: payload.team.id,
      userId: payload.user.id,
      channelId: payload.channel.id,
      threadTs: payload.message.thread_ts ?? payload.message.ts,
    };
    // A channel the bot left is never changed from a post it left behind.
    if (await host.channelLeftFor(agentId, app, input)) {
      return host.ok("refused:channel_left");
    }
    const botToken = await host.botToken(app.workspaceId, app.slackAppId);
    if (botToken === null) return host.ok("refused:no_bot_token");
    host.defer(async () => {
      const locale = await host.localeOf(agentId, app, input);
      const pressed = { agentId, ...app, ...input, botToken, locale };
      let result: ListenPressResult = UNAVAILABLE;
      try {
        if (host.changer !== undefined) {
          result = await host.changer.change({
            press,
            agentId,
            workspaceId: app.workspaceId,
            slackAppId: app.slackAppId,
            appId: app.appId,
            teamId: input.teamId,
            slackUserId: input.userId,
            channelId: input.channelId,
            messageTs: payload.message.ts,
            locale,
          });
        }
      } catch (error) {
        host.failed(pressed, error);
      }
      if (result.kind === "told") {
        await host.tell(
          pressed,
          SLACK_NOTICE_MESSAGES[locale][result.message],
          result.link_url,
        );
      } else if (result.kind === "undone") {
        // A line Slack does not take the edit of keeps its [Undo], which a
        // press on it finds the channel already changed back.
        await host
          .edit(botToken, {
            channelId: input.channelId,
            ts: payload.message.ts,
            ...slackListenUndone({
              channelId: input.channelId,
              line: result.line,
              slackUserId: input.userId,
              agentOff: result.agentOff,
            }),
          })
          .catch((error: unknown) => host.failed(pressed, error));
      }
      host.handled(
        agentId,
        host.ok(
          `listen:${result.kind === "told" ? result.message : result.kind}`,
        ),
      );
    });
    return host.ok("accepted");
  };
}
