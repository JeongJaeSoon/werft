import { slackAppCleanupStep } from "../app-cleanups.ts";
import { cardTokenPurgeStep } from "../card-token-purge.ts";
import type { SlackRole } from "../role.ts";
import type { PassStart } from "./start.ts";

export async function cleanUp(parts: SlackRole & PassStart) {
  const { db, logger, secretKey, calling, settings, deadline } = parts;
  await cardTokenPurgeStep(db, logger);
  // Last: no answer waits for an app being taken out of Slack.
  await slackAppCleanupStep(
    { db, secretKey, ...calling, logger },
    { limit: settings.batchSize, deadline },
  );
}
