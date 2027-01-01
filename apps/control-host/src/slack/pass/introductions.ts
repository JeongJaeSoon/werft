import {
  slackChannelIntroductionStep,
  slackChannelIntroductions,
} from "../channel-introductions.ts";
import { taskProposalOpenForMs } from "../mention-turn-endings.ts";
import type { SlackRole } from "../role.ts";
import type { PassCalls } from "./calls.ts";
import type { PassStart } from "./start.ts";

export async function introduceToChannels(
  parts: SlackRole & PassStart & PassCalls,
) {
  const {
    db,
    secretKey,
    catalog,
    members,
    calling,
    logger,
    settings,
    deadline,
  } = parts;
  await slackChannelIntroductionStep(
    () =>
      slackChannelIntroductions({
        db,
        secretKey,
        catalog,
        members,
        ...calling,
        logger,
        claimMs: 2 * settings.passBudgetMs,
        openForMs: taskProposalOpenForMs(db, logger),
      })({ limit: settings.batchSize, deadline }),
    logger,
  );
}
