import {
  DEFAULT_USER_LOCALE,
  type RoutineRunOutcome,
  SLACK_NOTICE_MESSAGES,
  type SlackNoticeMessage,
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

/**
 * A run's first line as it reads once the run is over: how it came out where
 * [Pause] was.
 */
export function slackRoutineRunOver(input: {
  channelId: string;
  body: Pick<SurfaceOutboxEntry["body"], "text" | "locale">;
  outcome: RoutineRunOutcome;
}): { text: string; blocks: unknown[] } {
  const locale = input.body.locale ?? DEFAULT_USER_LOCALE;
  const { guard } = slackOutboxGuard({
    kind: "routine_notice",
    channelId: input.channelId,
  });
  const text = slackOutboxText(input.body, guard);
  const line = slackWerftNoticeLine(text, locale, guard);
  // A routine's name is short enough that its words always fit.
  const said = line === null ? (slackTextSections(text) ?? []) : [line];
  const outcome = slackContextLine(
    SLACK_NOTICE_MESSAGES[locale][ROUTINE_RUN_LINES[input.outcome]],
  );
  return { text, blocks: [...said, outcome] };
}
