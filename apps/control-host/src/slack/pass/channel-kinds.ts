import {
  slackChannelKindCheck,
  slackChannelKindCheckStep,
} from "../channel-kind-check.ts";
import type { SlackRole } from "../role.ts";
import type { PassStart } from "./start.ts";

export async function checkChannelKinds(parts: SlackRole & PassStart) {
  const { db, secretKey, config, calling, logger } = parts;
  // Before the outbox, so a line a changed channel writes goes out now.
  await slackChannelKindCheckStep(
    slackChannelKindCheck({
      db,
      secretKey,
      config,
      ...calling,
      logger,
    }),
    logger,
  );
}
