import { createPostgresMemberNoticeStore, type Database } from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  createSlackMemberNotices,
  type SlackBotSender,
} from "../wiring/chat-slack.ts";

/**
 * The pass's step that tells members, through the workspace's own app, what
 * was done to their account. It has its own table and sends for itself, so
 * neither the outbox nor what happened waits on it: one that fails is logged
 * and leaves the pass its other steps.
 */
export async function slackMemberNoticeStep(
  deps: {
    db: Database;
    slack: Pick<SlackBotSender, "postMessage"> &
      Required<Pick<SlackBotSender, "editMessage">>;
    botToken(workspaceId: string, slackAppId: string): Promise<string | null>;
    consoleOrigin: string | null;
    logger: Pick<StructuredLogger, "info" | "warn">;
  },
  options: { limit: number; deadline: number },
): Promise<void> {
  try {
    const swept = await createSlackMemberNotices({
      ...deps,
      store: createPostgresMemberNoticeStore(deps.db),
    }).sweep(options);
    if (swept.sent + swept.unsent > 0) {
      deps.logger.info("Slack member notices pass", swept);
    }
  } catch (error) {
    deps.logger.warn("Slack member notices pass failed", {
      error,
    });
  }
}
