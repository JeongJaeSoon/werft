import {
  DEFAULT_USER_LOCALE,
  ROUTINE_DIGEST_MESSAGES,
  type RoutineRunOutcome,
  SLACK_NOTICE_MESSAGES,
  type SlackNoticeMessage,
  type SlackNoticeName,
  slackClock,
  slackWerftWord,
} from "@werft-ai/contracts";
import type { SurfaceOutboxBody } from "@werft-ai/platform";
import { slackOutboxGuard, slackOutboxText } from "./slack-outbox-render.ts";
import { slackContextLine } from "./slack-sections.ts";
import { slackWerftSaid } from "./slack-werft-said.ts";

const ROUTINE_RUN_LINES = {
  ended: "routineRunEnded",
  stopped: "routineRunStopped",
  failed: "routineRunFailed",
  skipped: "routineRunSkipped",
} as const satisfies Record<RoutineRunOutcome, SlackNoticeMessage>;

type RoutineLine = {
  channelId: string;
  body: SurfaceOutboxBody;
};
type DrawnLine = { text: string; blocks: unknown[] };

/**
 * A routine's line as it went up, now `tells`, with `words` where its button
 * was.
 */
function lineOver(
  input: RoutineLine,
  tells: SlackNoticeName,
  words: string,
): DrawnLine {
  const { guard } = slackOutboxGuard({
    kind: "routine_notice",
    channelId: input.channelId,
  });
  const text = slackOutboxText(input.body, guard);
  const said = slackWerftSaid(tells, text, guard) ?? [];
  return { text, blocks: [...said, slackContextLine(words)] };
}

/**
 * A run's first line as it reads once the run is over: how it came out where
 * [Pause] was.
 */
export const slackRoutineRunOver = (
  input: RoutineLine & { outcome: RoutineRunOutcome },
): DrawnLine =>
  lineOver(
    input,
    ROUTINE_RUN_LINES[input.outcome],
    SLACK_NOTICE_MESSAGES[input.body.locale ?? DEFAULT_USER_LOCALE][
      ROUTINE_RUN_LINES[input.outcome]
    ],
  );

/**
 * The line about work a run left undone, once someone asked to go on with it:
 * who, where the button was.
 */
export const slackRoutineContinued = (
  input: RoutineLine & { slackUserId: string },
): DrawnLine =>
  lineOver(
    input,
    "routine.continued",
    ROUTINE_DIGEST_MESSAGES[input.body.locale ?? DEFAULT_USER_LOCALE].continued(
      `<@${input.slackUserId}>`,
    ),
  );

/**
 * A paused routine's line once the routine is back on: when, where
 * [Turn back on] was. Whoever turned it on may not be in the channel, so they
 * are not named.
 */
export const slackRoutineResumed = (
  input: RoutineLine & { at: Date },
): DrawnLine =>
  lineOver(
    input,
    "routineResumed",
    slackWerftWord(input.body.locale ?? DEFAULT_USER_LOCALE, "resumed", {
      at: slackClock(input.at.getTime() / 1000),
    }),
  );
