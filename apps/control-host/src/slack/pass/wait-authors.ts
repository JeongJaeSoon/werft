import {
  createPostgresSlackAppStore,
  createPostgresWaitAuthorStore,
} from "@werft-ai/db";
import { slackCarriedAuthors } from "../../wiring/carried-authors.ts";
import {
  agentSlackBotToken,
  checkWaitAuthors,
} from "../../wiring/chat-slack.ts";
import type { SlackRole } from "../role.ts";
import type { PassCalls } from "./calls.ts";
import type { PassStart } from "./start.ts";

export async function checkAuthors(parts: SlackRole & PassStart & PassCalls) {
  const { db, slackApi, secretKey, secrets, logger, settings } = parts;
  await checkWaitAuthors({
    store: createPostgresWaitAuthorStore(db),
    ask: (agent, authors) =>
      slackCarriedAuthors({
        db,
        slack: slackApi,
        botToken: (workspaceId, agentId) =>
          agentSlackBotToken(
            { apps: createPostgresSlackAppStore(db, secretKey), secrets },
            workspaceId,
            agentId,
          ),
        authorsOf: async () => authors,
        logger,
      })(agent, null),
    logger,
    limit: settings.batchSize,
  });
}
