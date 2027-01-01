import type { StructuredLogger } from "@werft-ai/observability";
import {
  InstallationConfigUnavailableError,
  type RoutinePassResult,
} from "@werft-ai/platform";
import type { drainSlackOutbox } from "../wiring/chat-slack.ts";
import type { InstallationConfigSource } from "../wiring/installation-config.ts";
import {
  slackOutboxPassSettings,
  type slackRoleSettings,
} from "./pass-settings.ts";

/**
 * The outbox half of a pass: `drain` runs by the pass's settings, and the pass
 * then fails on a setting it could not read, its own or `unreadBefore`, one
 * an earlier step of the pass could not.
 */
export async function slackOutboxPass(
  config: Pick<InstallationConfigSource, "get">,
  settings: ReturnType<typeof slackRoleSettings>,
  logger: Pick<StructuredLogger, "info" | "warn">,
  drain: (
    outboxSettings: Omit<
      Awaited<ReturnType<typeof slackOutboxPassSettings>>,
      "unread"
    >,
  ) => ReturnType<typeof drainSlackOutbox>,
  unreadBefore: InstallationConfigUnavailableError | null = null,
): Promise<void> {
  const { unread, ...outboxSettings } = await slackOutboxPassSettings(
    config,
    settings,
    logger,
  );
  const sent = await drain(outboxSettings);
  if (sent.enqueued + sent.claimed + sent.uncertain + sent.linksClosed > 0) {
    logger.info("Slack outbox pass", sent);
  }
  const failed = unread ?? unreadBefore;
  if (failed !== null) throw failed;
}

/**
 * The routines' step of a pass. A step that fails is logged and leaves the
 * outbox its pass; a setting it could not read is handed back, for the pass
 * to fail on once its outbox has gone.
 */
export async function slackRoutineStep(
  run: () => Promise<RoutinePassResult>,
  logger: Pick<StructuredLogger, "info" | "warn">,
): Promise<InstallationConfigUnavailableError | null> {
  try {
    const runs = await run();
    if (Object.values(runs).some((count) => count > 0)) {
      logger.info("Slack routine runs pass", runs);
    }
    return null;
  } catch (error) {
    logger.warn("Slack routine runs pass failed", {
      error,
    });
    return error instanceof InstallationConfigUnavailableError ? error : null;
  }
}

/**
 * The routines' step, then the outbox's: a run's line goes out in the pass
 * that wrote it, and a setting either step could not read fails the pass
 * once the outbox has gone, the outbox's own first.
 */
export async function slackRoutinesThenOutbox(
  config: Pick<InstallationConfigSource, "get">,
  settings: ReturnType<typeof slackRoleSettings>,
  logger: Pick<StructuredLogger, "info" | "warn">,
  routines: () => Promise<RoutinePassResult>,
  drain: Parameters<typeof slackOutboxPass>[3],
): Promise<void> {
  const routinesUnread = await slackRoutineStep(routines, logger);
  await slackOutboxPass(config, settings, logger, drain, routinesUnread);
}
