import type { StructuredLogger } from "@werft-ai/observability";

type Logger = Pick<StructuredLogger, "info" | "warn">;

// One that fails is logged and leaves the rest of the pass its steps.
async function agentStep(
  run: () => Promise<number>,
  logger: Logger,
  says: { done: string; failed: string },
): Promise<void> {
  try {
    const count = await run();
    if (count > 0) logger.info(says.done, { agents: count });
  } catch (error) {
    logger.warn(says.failed, {
      error: error instanceof Error ? error.message : "error",
    });
  }
}

/** Has the agents that still open a session when called answer instead. */
export const slackAnsweringStep = (
  run: () => Promise<number>,
  logger: Logger,
) =>
  agentStep(run, logger, {
    done: "Slack agents answer when called",
    failed: "Slack agents answering pass failed",
  });

/** Ends the first day of the new agents that listened for one. */
export const slackShadowDayStep = (
  run: () => Promise<number>,
  logger: Logger,
) =>
  agentStep(run, logger, {
    done: "Slack shadow days ended",
    failed: "Slack shadow days pass failed",
  });
