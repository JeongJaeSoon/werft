import { slackMemberNoticeStep } from "../member-notices.ts";
import type { SlackRole } from "../role.ts";
import type { PassCalls } from "./calls.ts";
import type { PassStart } from "./start.ts";

export async function tellMembers(parts: SlackRole & PassStart & PassCalls) {
  const { db, slackApi, botToken, consoleOrigin, logger, settings, deadline } =
    parts;
  await slackMemberNoticeStep(
    { db, slack: slackApi, botToken, consoleOrigin, logger },
    { limit: settings.batchSize, deadline },
  );
}
