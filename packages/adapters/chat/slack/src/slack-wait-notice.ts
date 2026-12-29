import {
  SLACK_INTERACTION_ACTIONS,
  SLACK_WAIT_MESSAGES,
  type SlackBlockActionsPayload,
  type SlackNoticeName,
  type SlackWaitValue,
  slackWaitValueSchema,
  type UserLocale,
  type WaitId,
  type WaitTurnOffResult,
} from "@werft-ai/contracts";
import type { SlackInteractionOutcome } from "./slack-interactions.ts";
import type { PressApp, PressHost } from "./slack-press-host.ts";
import { button } from "./slack-prompts.ts";
import type { RoutinePress } from "./slack-routine-notice.ts";

export type WaitPress = Omit<RoutinePress, "routineId" | "threadTs"> & {
  waitId: WaitId;
};

/** Judges the presser and ends the wait, or says why not. */
export type WaitTurner = {
  turnOff(input: WaitPress): Promise<WaitTurnOffResult>;
};

/** The line telling a thread what its agent waits for, over its [Turn off]. */
export function slackWaitArmedBlocks(input: {
  locale: UserLocale;
  waitId: WaitId;
  said: unknown[];
}): unknown[] {
  const value: SlackWaitValue = { w: input.waitId };
  return [
    ...input.said,
    {
      type: "actions",
      elements: [
        button(
          SLACK_WAIT_MESSAGES[input.locale].turnOff,
          SLACK_INTERACTION_ACTIONS.waitTurnOff,
          JSON.stringify(value),
        ),
      ],
    },
  ];
}

const TURN_OFF_TELLS = {
  turned_off: "wait.turned_off",
  turned_off_at_work: "wait.turned_off",
  already_ended: "wait.already_ended",
  unlinked: "wait.not_turned_off",
  refused: "wait.not_turned_off",
  unavailable: "wait.not_turned_off",
} as const satisfies Record<WaitTurnOffResult, SlackNoticeName>;

/**
 * [Turn off], from the service it is pressed in: answered at once, then the
 * presser judged and the wait ended by the turner, and the presser alone told.
 */
export function createWaitPress(
  host: PressHost,
  deps: { waits?: WaitTurner; connectUrl: string },
) {
  return async function pressWait(
    agentId: string,
    app: PressApp,
    payload: SlackBlockActionsPayload,
    raw: string | undefined,
  ): Promise<SlackInteractionOutcome> {
    let waitId: WaitId;
    try {
      waitId = slackWaitValueSchema.parse(JSON.parse(raw ?? "")).w as WaitId;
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
      let result: WaitTurnOffResult = "unavailable";
      try {
        result =
          (await deps.waits?.turnOff({
            agentId,
            ...app,
            teamId: input.teamId,
            slackUserId: input.userId,
            channelId: input.channelId,
            messageTs: payload.message.ts,
            waitId,
          })) ?? result;
      } catch (error) {
        host.failed(pressed, error);
      }
      await host.tell(
        pressed,
        {
          tells: TURN_OFF_TELLS[result],
          text: SLACK_WAIT_MESSAGES[locale].told[result],
        },
        result === "unlinked"
          ? deps.connectUrl
          : // Slack cannot tell an agent's manager apart; the console, where
            // one can turn it off, judges who opens it.
            result === "refused"
            ? new URL(
                `/agents/${agentId}?tab=conversations#watch`,
                deps.connectUrl,
              ).toString()
            : undefined,
      );
      host.handled(agentId, host.ok(`wait:${result}`));
    });
    return host.ok("accepted");
  };
}
