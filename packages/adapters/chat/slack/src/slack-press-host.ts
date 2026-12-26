import type { UserLocale } from "@werft-ai/contracts";
import type { SlackInteractionOutcome } from "./slack-interactions.ts";

export type PressApp = {
  workspaceId: string;
  slackAppId: string;
  appId: string;
};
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
    say?: (text: string, linkUrl?: string) => Promise<void>;
  };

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
    text: string,
    linkUrl?: string,
    blocks?: unknown[],
  ): Promise<void>;
  edit(
    botToken: string,
    message: { channelId: string; ts: string; text: string; blocks: unknown[] },
  ): Promise<unknown>;
  failed(pressed: Pressed, error: unknown): void;
  handled(agentId: string, outcome: SlackInteractionOutcome): void;
};
