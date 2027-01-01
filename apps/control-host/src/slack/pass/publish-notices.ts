import {
  slackPublishDms,
  slackPublishNoticeStep,
  slackPublishNotices,
} from "../publish-notices.ts";
import type { SlackRole } from "../role.ts";
import type { PassCalls } from "./calls.ts";
import type { PassStart } from "./start.ts";

export async function tellPublished(parts: SlackRole & PassStart & PassCalls) {
  const {
    db,
    secretKey,
    members,
    calling,
    consoleOrigin,
    logger,
    settings,
    outbox,
  } = parts;
  await slackPublishNoticeStep(
    () =>
      slackPublishNotices({
        db,
        secretKey,
        members,
        ...calling,
        logger,
      })({ limit: settings.batchSize }),
    logger,
  );
  // A step of its own: a notice that fails or waits on a channel leaves the
  // publisher's direct message its pass.
  await slackPublishNoticeStep(
    () =>
      slackPublishDms({ db, outbox, consoleOrigin, logger })({
        limit: settings.batchSize,
      }),
    logger,
    "DMs",
  );
}
