import type { StructuredLogger } from "@werft-ai/observability";
import { InstallationConfigUnavailableError } from "@werft-ai/platform";
import { PASS_LOOP_ROLES } from "../pass-loop/loop.ts";
import type { InstallationConfigSource } from "../wiring/installation-config.ts";

export function slackRoleSettings(): {
  batchSize: number;
  leaseMs: number;
  passBudgetMs: number;
} {
  return {
    batchSize: 10,
    leaseMs: 60_000,
    passBudgetMs: (PASS_LOOP_ROLES.slack.passTimeoutSec * 1000) / 2,
  };
}

/**
 * One of the console's Slack waits, in ms, for this pass. While it cannot be
 * read it is null and `unread` holds why; what it decides is not done on a
 * time nobody chose.
 */
export async function slackWaitMs(
  config: Pick<InstallationConfigSource, "get">,
  key: "slack_input_hold_sec" | "slack_task_reply_wait_sec",
): Promise<{
  ms: number | null;
  unread: InstallationConfigUnavailableError | null;
}> {
  try {
    return { ms: (await config.get(key)) * 1000, unread: null };
  } catch (error) {
    if (!(error instanceof InstallationConfigUnavailableError)) throw error;
    return { ms: null, unread: error };
  }
}

/**
 * What one inbox pass runs by: how long a task's reply is waited for, from the
 * console, or null while it cannot be read (nothing is judged on a time nobody
 * chose), and whether ended work's threads let go of it. While that cannot be
 * read they are taken to, so a mention there waits and is not turned away.
 */
export async function slackInboxPassSettings(
  config: Pick<InstallationConfigSource, "get">,
  logger: Pick<StructuredLogger, "warn">,
): Promise<{ taskReplyWaitMs: number | null; closeLinks: boolean }> {
  const wait = await slackWaitMs(config, "slack_task_reply_wait_sec");
  const links = await slackCloseLinks(config, logger);
  return {
    taskReplyWaitMs: wait.ms,
    closeLinks: links.closeLinks || links.unread !== null,
  };
}

/**
 * Whether this pass lets closed sessions' threads go, by the console's
 * `slack_close_links`; a session a person ended lets go of its thread
 * whatever it says. While it cannot be read no other link closes and `unread`
 * holds why: the rest of the pass runs, then the pass fails on it, and a
 * later pass closes what this one left.
 */
export async function slackCloseLinks(
  config: Pick<InstallationConfigSource, "get">,
  logger: Pick<StructuredLogger, "warn">,
): Promise<{
  closeLinks: boolean;
  unread: InstallationConfigUnavailableError | null;
}> {
  try {
    return { closeLinks: await config.get("slack_close_links"), unread: null };
  } catch (error) {
    if (!(error instanceof InstallationConfigUnavailableError)) throw error;
    logger.warn("Slack link closing skipped: its setting cannot be read", {
      error: error.message,
      setting: error.key,
    });
    return { closeLinks: false, unread: error };
  }
}

/**
 * What one outbox pass runs by: the role's settings, and the console's hold
 * and switch. A held row closes on no time nobody chose: while the hold
 * cannot be read none closes, and the pass fails on it once drained.
 */
export async function slackOutboxPassSettings(
  config: Pick<InstallationConfigSource, "get">,
  settings: ReturnType<typeof slackRoleSettings>,
  logger: Pick<StructuredLogger, "warn">,
) {
  const hold = await slackWaitMs(config, "slack_input_hold_sec");
  if (hold.unread !== null) {
    logger.warn("Slack held rows left held: their setting cannot be read", {
      error: hold.unread.message,
      setting: hold.unread.key,
    });
  }
  const links = await slackCloseLinks(config, logger);
  return {
    batchSize: settings.batchSize,
    leaseMs: settings.leaseMs,
    inputHoldMs: hold.ms,
    closeLinks: links.closeLinks,
    unread: links.unread ?? hold.unread,
  };
}
