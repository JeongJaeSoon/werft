import {
  type SlackBlockActionsPayload,
  slackLineText,
  slackRoutineValueSchema,
} from "@werft-ai/contracts";
import type { SlackInteractionOutcome } from "./slack-interactions.ts";
import type { PressApp, PressHost } from "./slack-press-host.ts";
import type { RoutinePress } from "./slack-routine-notice.ts";

export type RunContinuePress = Omit<RoutinePress, "routineId"> & {
  runId: string;
};

export type RunContinueResult =
  /** The session has the presser's message, and the line's row says who asked. */
  | { result: "continued" }
  /** Someone else pressed first. */
  | { result: "taken" }
  /** `moved`: to a code channel, which not all of its readers share. */
  | { result: "unlinked" | "refused" | "over" | "moved" | "unavailable" };

/** Judges the presser and asks the run's session as them, or says why not. */
export type RunContinuer = {
  continue(input: RunContinuePress): Promise<RunContinueResult>;
};

/**
 * [Ask to continue], from the service it is pressed in: answered at once, then
 * the presser judged and the session asked by the continuer. The line then
 * says who asked where the button was; the presser alone is told of a refusal.
 */
export function runContinuePress(
  host: PressHost,
  deps: { continues?: RunContinuer; connectUrl: string },
) {
  return async function pressContinue(
    agentId: string,
    app: PressApp,
    payload: SlackBlockActionsPayload,
    raw: string | undefined,
  ): Promise<SlackInteractionOutcome> {
    let runId: string;
    try {
      runId = slackRoutineValueSchema.parse(JSON.parse(raw ?? "")).t;
    } catch {
      return host.ok("ignored");
    }
    const input = {
      teamId: payload.team.id,
      userId: payload.user.id,
      channelId: payload.channel.id,
      threadTs: payload.message.thread_ts ?? payload.message.ts,
    };
    const botToken = await host.botToken(app.workspaceId, app.slackAppId);
    if (botToken === null) return host.ok("refused:no_bot_token");
    host.defer(async () => {
      const locale = await host.localeOf(agentId, app, input);
      const pressed = { agentId, ...app, ...input, botToken, locale };
      let came: RunContinueResult = { result: "unavailable" };
      try {
        came =
          (await deps.continues?.continue({
            agentId,
            ...app,
            teamId: input.teamId,
            slackUserId: input.userId,
            channelId: input.channelId,
            threadTs: input.threadTs,
            messageTs: payload.message.ts,
            runId,
          })) ?? came;
      } catch (error) {
        host.failed(pressed, error);
      }
      switch (came.result) {
        case "taken":
          break;
        case "continued":
          await host.settle(pressed, payload.message.ts);
          break;
        default:
          await host.tell(
            pressed,
            {
              tells: "routine.not_continued",
              text: slackLineText(
                locale,
                "routine.not_continued",
                {},
                came.result,
              ),
            },
            came.result === "unlinked" ? deps.connectUrl : undefined,
          );
      }
      host.handled(agentId, host.ok(`routine_continue:${came.result}`));
    });
    return host.ok("accepted");
  };
}
