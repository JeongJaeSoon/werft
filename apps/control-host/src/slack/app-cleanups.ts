import {
  createPostgresSlackAppStore,
  createPostgresSlackConfigTokenStore,
  type Database,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import type { SecretKey } from "@werft-ai/platform";
import { createSlackAppCleanups } from "../wiring/chat-slack.ts";
import { wireSlackConfig } from "../wiring/slack-api.ts";

/**
 * Takes the apps Werft closed out of Slack: the tries that are due after an
 * earlier one failed or its process died. A failure here is logged and
 * leaves the rest of the pass alone.
 */
export async function slackAppCleanupStep(
  deps: {
    db: Database;
    secretKey: SecretKey;
    apiUrl: string;
    fetch?: typeof fetch;
    logger: Pick<StructuredLogger, "info" | "warn">;
  },
  options: { limit: number; deadline: number },
): Promise<void> {
  const { db, secretKey, logger } = deps;
  const { api, tokens } = wireSlackConfig({
    ...deps,
    tokenStore: createPostgresSlackConfigTokenStore(db, secretKey),
  });
  try {
    const tried = await createSlackAppCleanups({
      store: createPostgresSlackAppStore(db, secretKey),
      tokens,
      api,
      logger,
    }).drain(options);
    if (tried > 0) logger.info("Slack app cleanup pass", { tried });
  } catch (error) {
    logger.warn("Slack app cleanup pass failed", {
      error: error instanceof Error ? error.message : "error",
    });
  }
}
