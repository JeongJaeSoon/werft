import {
  type Database,
  holdSlackRequestMark,
  settleSlackRequestMark,
  slackRequestMarksDue,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import { sweepSlackRequestMarks } from "../wiring/chat-slack.ts";
import type { SlackOutbound } from "../wiring/slack-worker.ts";

/**
 * Has the messages that asked for work show where it stands. One that fails
 * is logged and leaves the rest of the pass its steps.
 */
export async function slackRequestMarksStep(deps: {
  db: Database;
  slack: SlackOutbound["api"];
  botToken: SlackOutbound["botToken"];
  logger: Pick<StructuredLogger, "info" | "warn">;
  limit: number;
  deadline: number;
}): Promise<void> {
  const { db, ...rest } = deps;
  try {
    const { shown } = await sweepSlackRequestMarks({
      ...rest,
      marks: {
        due: (limit) => slackRequestMarksDue(db, limit),
        hold: (mark) => holdSlackRequestMark(db, mark),
        settle: (mark, outcome) => settleSlackRequestMark(db, mark, outcome),
      },
    });
    if (shown > 0) deps.logger.info("Slack request marks", { shown });
  } catch (error) {
    deps.logger.warn("Slack request marks pass failed", {
      error: error instanceof Error ? error.message : "error",
    });
  }
}
