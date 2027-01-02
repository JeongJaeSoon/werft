import {
  SLACK_INTERACTION_ACTIONS,
  SLACK_WAIT_MESSAGES,
  SLACK_WAIT_TURN_ON_MESSAGES,
  type SlackBlockActionsPayload,
  type SlackNoticeName,
  type SlackWaitValue,
  slackWaitValueSchema,
  type UserLocale,
  type WaitId,
  type WaitTurnOffResult,
  type WaitTurnOnResult,
} from "@werft-ai/contracts";
import type { SlackInteractionOutcome } from "./slack-interactions.ts";
import type { PressApp, PressHost } from "./slack-press-host.ts";
import { button } from "./slack-prompts.ts";
import type { RoutinePress } from "./slack-routine-notice.ts";

export type WaitPress = Omit<RoutinePress, "routineId" | "threadTs"> & {
  waitId: WaitId;
};

/** Judges the presser and turns the wait off or on, or says why not. */
export type WaitTurner = {
  turnOff(input: WaitPress): Promise<WaitTurnOffResult>;
  turnOn(input: WaitPress): Promise<WaitTurnOnResult>;
};

/**
 * The line telling a thread what its agent waits for, over its [Turn off], or
 * once it is `off` over its [Turn on].
 */
export function slackWaitArmedBlocks(input: {
  locale: UserLocale;
  waitId: WaitId;
  said: unknown[];
  off?: boolean;
}): unknown[] {
  const value: SlackWaitValue = { w: input.waitId };
  const [label, action] = input.off
    ? [
        SLACK_WAIT_TURN_ON_MESSAGES[input.locale].turnOn,
        SLACK_INTERACTION_ACTIONS.waitTurnOn,
      ]
    : [
        SLACK_WAIT_MESSAGES[input.locale].turnOff,
        SLACK_INTERACTION_ACTIONS.waitTurnOff,
      ];
  return [
    ...input.said,
    {
      type: "actions",
      elements: [button(label, action, JSON.stringify(value))],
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

const TURN_ON_TELLS = {
  turned_on: "wait.turned_on",
  not_off: "wait.not_turned_on",
  not_now: "wait.not_turned_on",
  unlinked: "wait.not_turned_on",
  refused: "wait.not_turned_on",
  unavailable: "wait.not_turned_on",
} as const satisfies Record<WaitTurnOnResult, SlackNoticeName>;

/** One of the two presses: the turn it makes, and what its presser is told. */
function turning<Result extends WaitTurnOffResult | WaitTurnOnResult>(
  turn: (
    waits: WaitTurner,
    press: WaitPress,
  ) => Promise<Result | "unavailable">,
  tells: Readonly<Record<Result | "unavailable", SlackNoticeName>>,
  told: (
    locale: UserLocale,
  ) => Readonly<Record<Result | "unavailable", string>>,
) {
  return async (
    waits: WaitTurner | undefined,
    press: WaitPress,
    locale: UserLocale,
    failed: (error: unknown) => void,
  ) => {
    let result: Result | "unavailable" = "unavailable";
    try {
      if (waits !== undefined) result = await turn(waits, press);
    } catch (error) {
      failed(error);
    }
    return { result, tells: tells[result], text: told(locale)[result] };
  };
}

const TURNS = {
  off: turning(
    (waits, press) => waits.turnOff(press),
    TURN_OFF_TELLS,
    (locale) => SLACK_WAIT_MESSAGES[locale].told,
  ),
  on: turning(
    (waits, press) => waits.turnOn(press),
    TURN_ON_TELLS,
    (locale) => SLACK_WAIT_TURN_ON_MESSAGES[locale].told,
  ),
};

type WaitPressDeps = { waits?: WaitTurner; connectUrl: string };

/** What answers [Turn off] and [Turn on], by the action pressed. */
export const createWaitPresses = (host: PressHost, deps: WaitPressDeps) =>
  [
    [SLACK_INTERACTION_ACTIONS.waitTurnOff, createWaitPress(host, deps, "off")],
    [SLACK_INTERACTION_ACTIONS.waitTurnOn, createWaitPress(host, deps, "on")],
  ] as const;

/**
 * One of the two, from the service it is pressed in: answered at once, then
 * the presser judged and the wait turned by the turner, and the presser alone
 * told.
 */
function createWaitPress(
  host: PressHost,
  deps: WaitPressDeps,
  turn: keyof typeof TURNS,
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
      const { result, ...said } = await TURNS[turn](
        deps.waits,
        {
          agentId,
          ...app,
          teamId: input.teamId,
          slackUserId: input.userId,
          channelId: input.channelId,
          messageTs: payload.message.ts,
          waitId,
        },
        locale,
        (error) => host.failed(pressed, error),
      );
      await host.tell(
        pressed,
        said,
        result === "unlinked"
          ? deps.connectUrl
          : // Slack cannot tell an agent's manager apart; the console, where
            // one can turn it off and on, judges who opens it.
            result === "refused"
            ? new URL(
                `/agents/${agentId}?tab=routines#watching`,
                deps.connectUrl,
              ).toString()
            : undefined,
      );
      host.handled(agentId, host.ok(`wait:${result}`));
    });
    return host.ok("accepted");
  };
}
