import {
  DEFAULT_USER_LOCALE,
  type RoutineRunOutcome,
  SLACK_NOTICE_MESSAGES,
  type SlackNoticeMessage,
  slackClock,
  slackWerftWord,
} from "@werft-ai/contracts";
import type { SurfaceOutboxEntry } from "@werft-ai/platform";
import {
  slackOutboxGuard,
  slackOutboxText,
  slackWerftNoticeLine,
} from "./slack-outbox-render.ts";
import { slackContextLine, slackTextSections } from "./slack-sections.ts";

const ROUTINE_RUN_LINES = {
  ended: "routineRunEnded",
  stopped: "routineRunStopped",
  failed: "routineRunFailed",
  skipped: "routineRunSkipped",
} as const satisfies Record<RoutineRunOutcome, SlackNoticeMessage>;

type RoutineLine = {
  channelId: string;
  body: SurfaceOutboxEntry["body"];
};
type DrawnLine = { text: string; blocks: unknown[] };

/** A routine's line as it went up, with `words` where its button was. */
function lineOver(input: RoutineLine, words: string): DrawnLine {
  const locale = input.body.locale ?? DEFAULT_USER_LOCALE;
  const { guard } = slackOutboxGuard({
    kind: "routine_notice",
    channelId: input.channelId,
  });
  const text = slackOutboxText(input.body, guard);
  const line = slackWerftNoticeLine(text, locale, guard);
  // A routine's name is short enough that its words always fit.
  const said = line === null ? (slackTextSections(text) ?? []) : [line];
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
    SLACK_NOTICE_MESSAGES[input.body.locale ?? DEFAULT_USER_LOCALE][
      ROUTINE_RUN_LINES[input.outcome]
    ],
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
    slackWerftWord(input.body.locale ?? DEFAULT_USER_LOCALE, "resumed", {
      at: slackClock(input.at.getTime() / 1000),
    }),
  );
