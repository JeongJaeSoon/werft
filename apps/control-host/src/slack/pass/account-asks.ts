import { slackAccountAskStep } from "../account-asks.ts";
import type { SlackRole } from "../role.ts";
import type { PassCalls } from "./calls.ts";
import type { PassStart } from "./start.ts";

export async function askAccounts(parts: SlackRole & PassStart & PassCalls) {
  const {
    environment,
    logger,
    pool,
    db,
    catalog,
    send,
    secretKey,
    slackApi,
    outbox,
    settings,
    deadline,
  } = parts;
  await slackAccountAskStep(
    {
      environment,
      logger,
      pool,
      db,
      catalog,
      ...send,
      secretKey,
      slack: slackApi,
      outbox,
    },
    { limit: settings.batchSize, deadline },
  );
}
