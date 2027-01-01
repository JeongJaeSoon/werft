import { slackMemberNoticeStep } from "../member-notices.ts";
import type { SlackRole } from "../role.ts";
import type { PassCalls } from "./calls.ts";
import type { PassMentions } from "./mentions.ts";
import type { PassStart } from "./start.ts";

export async function tellMembers(
  parts: SlackRole & PassStart & PassCalls & PassMentions,
) {
  const {
    db,
    authorization,
    slackApi,
    botToken,
    consoleOrigin,
    logger,
    settings,
    deadline,
  } = parts;
  await slackMemberNoticeStep(
    { db, authorization, slack: slackApi, botToken, consoleOrigin, logger },
    { limit: settings.batchSize, deadline },
  );
}
