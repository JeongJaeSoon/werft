import { endShadowDays, raiseToAnswering } from "@werft-ai/db";
import type { SlackRole } from "../role.ts";
import { slackAnsweringStep, slackShadowDayStep } from "../shadow-days.ts";
import type { PassStart } from "./start.ts";

export async function moveAgentDays(parts: SlackRole & PassStart) {
  const { db, settings, logger } = parts;
  await slackAnsweringStep(
    () => raiseToAnswering(db, new Date(), settings.batchSize),
    logger,
  );
  await slackShadowDayStep(
    () => endShadowDays(db, new Date(), settings.batchSize),
    logger,
  );
}
