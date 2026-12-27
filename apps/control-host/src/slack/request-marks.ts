import {
  createPostgresSlackFinishTells,
  type Database,
  holdSlackRequestMark,
  settleSlackRequestMark,
  slackRequestMarksDue,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import type { SurfaceOutboxWriter } from "@werft-ai/platform";
import {
  sweepSlackFinishTells,
  sweepSlackRequestMarks,
} from "../wiring/chat-slack.ts";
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

/**
 * Tells whoever asked to be told, by the bell on a message, that its work is
 * done. One that fails is logged and tried again by a later pass.
 */
export async function slackFinishTellsStep(deps: {
  db: Database;
  outbox: Pick<SurfaceOutboxWriter, "enqueue" | "readerLocale">;
  slack: SlackOutbound["api"];
  botToken: SlackOutbound["botToken"];
  logger: Pick<StructuredLogger, "info" | "warn">;
  limit: number;
  deadline: number;
}): Promise<void> {
  const { db, ...rest } = deps;
  try {
    const { told } = await sweepSlackFinishTells({
      ...rest,
      tells: createPostgresSlackFinishTells(db),
    });
    if (told > 0) deps.logger.info("Slack finish tells", { told });
  } catch (error) {
    deps.logger.warn("Slack finish tells pass failed", {
      error: error instanceof Error ? error.message : "error",
    });
  }
}
