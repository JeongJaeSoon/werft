import { createPostgresSlackAppStore } from "@werft-ai/db";
import { wireAuthorization } from "../../wiring/authorization.ts";
import { slackConversationTasks } from "../conversation-tasks.ts";
import { slackMentionTurnEndings } from "../mention-turn-endings.ts";
import type { SlackRole } from "../role.ts";
import type { PassCalls } from "./calls.ts";
import type { PassStart } from "./start.ts";

export type PassMentions = Awaited<ReturnType<typeof endMentions>>;

export async function endMentions(parts: SlackRole & PassStart & PassCalls) {
  const {
    consoleOrigin,
    db,
    secretKey,
    catalog,
    slackApi,
    botToken,
    calling,
    secrets,
    logger,
    pool,
    environment,
    outbox,
    send,
    settings,
    deadline,
  } = parts;
  const { authorization } = wireAuthorization({
    db,
    ...calling,
    appStore: createPostgresSlackAppStore(db, secretKey),
    secrets: () => secrets,
    logger,
  });
  // Before the outbox: a turn that ended sets its thread back now.
  const mentions = await slackMentionTurnEndings({
    consoleOrigin,
    db,
    secretKey,
    catalog,
    slack: slackApi,
    botToken,
    authorization,
    logger,
    tasks: slackConversationTasks({
      db,
      pool,
      environment,
      logger,
      secretKey,
      catalog,
      slack: slackApi,
      botToken,
      outbox,
      ...send,
    }),
    limit: settings.batchSize,
    // The pass's timeout: a pass still holding a claim then is gone.
    claimMs: 2 * settings.passBudgetMs,
    deadline,
  });
  if (
    mentions.ended + mentions.waiting + mentions.threads + mentions.failed >
    0
  ) {
    logger.info("Slack mention turns pass", mentions);
  }
  return { authorization, mentions };
}
