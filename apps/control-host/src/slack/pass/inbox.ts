import {
  createPostgresSlackInboundEventStore,
  type Database,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import type { SecretBox } from "@werft-ai/platform";
import {
  createOutboxSlackNoticeSink,
  createSlackAudienceCache,
  drainSlackInbox,
  withEditedText,
} from "../../wiring/chat-slack.ts";
import { tracedSlackInbound } from "../../wiring/slack-tracing.ts";
import { slackInboxPassSettings } from "../pass-settings.ts";
import type { SlackRole } from "../role.ts";
import { SLACK_INBOX_CONCURRENCY } from "../role.ts";
import { slackSessionHandler } from "../session-handler.ts";
import type { PassStart } from "./start.ts";

/** The inbox a pass drains. */
export function slackInbox(
  db: Database,
  logger: Pick<StructuredLogger, "info" | "warn">,
  secretKey: SecretBox,
) {
  return createPostgresSlackInboundEventStore(db, {
    logger,
    editedTexts: { secretKey, rewrite: withEditedText },
  });
}

const audienceCache = createSlackAudienceCache();

export type PassInbox = Awaited<ReturnType<typeof drainInbox>>;

/** The events Slack sent, up to half of the pass's time. */
export async function drainInbox(parts: SlackRole & PassStart) {
  const {
    config,
    logger,
    db,
    secretKey,
    tracer,
    pool,
    environment,
    send,
    settings,
    outbox,
    catalog,
    started,
  } = parts;
  const inboxSettings = await slackInboxPassSettings(config, logger);
  const drain = await drainSlackInbox({
    inbox: slackInbox(db, logger, secretKey),
    handler: tracedSlackInbound(
      tracer,
      slackSessionHandler({
        db,
        pool,
        environment,
        logger,
        secretKey,
        ...send,
        leaseMs: settings.leaseMs,
        notices: createOutboxSlackNoticeSink(outbox),
        catalog,
        audienceCache,
        ...inboxSettings,
      }),
    ),
    logger,
    concurrency: SLACK_INBOX_CONCURRENCY,
    leaseMs: settings.leaseMs,
    deadline: started + settings.passBudgetMs / 2,
  });
  if (drain.claimed > 0) logger.info("Slack inbox pass", drain);
  return { drain };
}
