import type {
  SlackInteractionValue,
  SlackSaid,
  UserLocale,
} from "@werft-ai/contracts";
import type { SurfaceConversationScope } from "@werft-ai/platform";
import type { SlackInteractionOutcome } from "./slack-interactions.ts";
import { slackOutboxGuard } from "./slack-outbox-render.ts";

export type PressApp = {
  workspaceId: string;
  slackAppId: string;
  appId: string;
};
/**
 * Opens the window a press asks for, while its trigger still can, once the
 * bot is known to be in the press's channel; a string is why it did not.
 */
export type OpenWindow = (
  agentId: string,
  app: PressApp,
  at: PressPlace,
  input: { triggerId: string; view: Record<string, unknown> },
) => Promise<{ viewId: string; botToken: string } | string>;
export type PressPlace = {
  teamId: string;
  userId: string;
  channelId: string;
  threadTs: string;
};
export type Pressed = PressPlace &
  PressApp & {
    agentId: string;
    botToken: string;
    locale: UserLocale;
    /** For a press made elsewhere than in the thread: where it is told. */
    say?: (said: SlackSaid, linkUrl?: string) => Promise<void>;
    /**
     * For a press on a question's copy in a direct message: the channel it was
     * asked in, whose row the copy is.
     */
    askedIn?: string;
  };

/**
 * A card's text shown again on a press, in its session's conversation as the
 * server reads it; with none, every Slack channel is outside.
 */
export const cardGuard = (
  pressed: Pressed,
  scope: SurfaceConversationScope | null | undefined,
) =>
  slackOutboxGuard({
    kind: "input_notice",
    channelId: pressed.channelId,
    conversationScope: scope ?? null,
  }).guard;

/** What a button handled outside the interaction service borrows from it. */
export type PressHost = {
  ok(result: string): SlackInteractionOutcome;
  defer(work: () => Promise<void>): void;
  botToken(workspaceId: string, slackAppId: string): Promise<string | null>;
  localeOf(
    agentId: string,
    app: PressApp,
    input: Pick<PressPlace, "teamId" | "userId">,
  ): Promise<UserLocale>;
  /** `blocks`: what is shown in place of the text and its link. */
  tell(
    pressed: Pressed,
    said: SlackSaid,
    linkUrl?: string,
    blocks?: unknown[],
  ): Promise<void>;
  /** Redraws the notice posted at `ts` as its thing stands now. */
  settle(pressed: Pressed, ts: string): Promise<void>;
  /** For a post no notice's redraw owns. */
  edit(
    botToken: string,
    message: { channelId: string; ts: string; text: string; blocks: unknown[] },
  ): Promise<unknown>;
  failed(pressed: Pressed, error: unknown, value?: SlackInteractionValue): void;
  handled(agentId: string, outcome: SlackInteractionOutcome): void;
};
