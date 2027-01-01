import { createPostgresUnsureAnswerStore } from "@werft-ai/db";
import { settleUnsureAnswers } from "../../wiring/chat-slack.ts";
import type { SlackRole } from "../role.ts";
import type { PassCalls } from "./calls.ts";
import type { PassStart } from "./start.ts";

export async function settleAnswers(parts: SlackRole & PassStart & PassCalls) {
  const { db, slackApi, botToken, logger, settings } = parts;
  // Before the outbox: an answer Slack does not hold goes again now.
  await settleUnsureAnswers({
    store: createPostgresUnsureAnswerStore(db),
    slack: slackApi,
    botToken,
    logger,
    limit: settings.batchSize,
  });
}
