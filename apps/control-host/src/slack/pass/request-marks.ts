import {
  slackFinishTellsStep,
  slackRequestMarksStep,
} from "../request-marks.ts";
import type { SlackRole } from "../role.ts";
import type { PassCalls } from "./calls.ts";
import type { PassStart } from "./start.ts";

export async function markRequests(parts: SlackRole & PassStart & PassCalls) {
  const { db, slackApi, botToken, logger, settings, deadline, outbox } = parts;
  const marking = {
    db,
    slack: slackApi,
    botToken,
    logger,
    limit: settings.batchSize,
    deadline,
  };
  await slackRequestMarksStep(marking);
  await slackFinishTellsStep({ ...marking, outbox });
}
