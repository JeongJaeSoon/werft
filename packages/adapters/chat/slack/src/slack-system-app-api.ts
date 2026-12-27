import { z } from "zod";
import { type SlackApiOptions, slackCaller } from "./slack-config-api.ts";

/** Who an installed bot token acts as, by `auth.test`. */
export type SlackBotAccount = {
  teamId: string;
  teamName: string | null;
  botUserId: string;
};

/** The calls only the workspace's own app needs. */
export interface SlackSystemAppApi {
  /** `apps.icon.set`, with the config token; Slack allows about one a minute. */
  setAppIcon(
    configToken: string,
    appId: string,
    png: Uint8Array<ArrayBuffer>,
  ): Promise<void>;
  /**
   * Unlike `botIdentity`, it does not name the app: `bots.info` would, but
   * needs a scope this app does not ask for.
   */
  botAccount(token: string): Promise<SlackBotAccount>;
}

const slackId = z.string().regex(/^[A-Z0-9]{1,64}$/);
const accountAnswer = z.object({
  team_id: slackId,
  // Shown as it is, so a name no screen could hold is no name.
  team: z.string().trim().min(1).max(255).nullish().catch(null),
  user_id: slackId,
  // Only a bot token has one.
  bot_id: slackId,
});

export function createSlackSystemAppApi(
  options?: SlackApiOptions,
): SlackSystemAppApi {
  const call = slackCaller(options);
  return {
    async setAppIcon(configToken, appId, png) {
      const body = new FormData();
      body.set("app_id", appId);
      body.set("file", new Blob([png], { type: "image/png" }), "icon.png");
      await call("apps.icon.set", { token: configToken, body }, z.object({}));
    },

    async botAccount(token) {
      const answer = await call(
        "auth.test",
        { token, body: new URLSearchParams() },
        accountAnswer,
      );
      return {
        teamId: answer.team_id,
        teamName: answer.team ?? null,
        botUserId: answer.user_id,
      };
    },
  };
}
