import type { StructuredLogger } from "@werft-ai/observability";

/**
 * Turns on the new agents whose day of listening is over. One that fails is
 * logged and leaves the rest of the pass its steps.
 */
export async function slackShadowDayStep(
  run: () => Promise<number>,
  logger: Pick<StructuredLogger, "info" | "warn">,
): Promise<void> {
  try {
    const turnedOn = await run();
    if (turnedOn > 0) logger.info("Slack shadow days ended", { turnedOn });
  } catch (error) {
    logger.warn("Slack shadow days pass failed", {
      error: error instanceof Error ? error.message : "error",
    });
  }
}
