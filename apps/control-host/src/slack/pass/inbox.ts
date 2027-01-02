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
import { slackRequestMarksStep } from "../request-marks.ts";
import type { SlackRole } from "../role.ts";
import { SLACK_INBOX_CONCURRENCY } from "../role.ts";
import { slackSessionHandler } from "../session-handler.ts";
import type { PassCalls } from "./calls.ts";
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

/**
 * The events Slack sent, up to half of the pass's time. What calls an agent
 * among them shows that it came in meanwhile, however long its turn takes to
 * come up; `markRequests` has it show what became of it.
 */
export async function drainInbox(parts: SlackRole & PassStart & PassCalls) {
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
    slackApi,
    botToken,
  } = parts;
  const deadline = started + settings.passBudgetMs / 2;
  const marked = slackRequestMarksStep({
    db,
    slack: slackApi,
    botToken,
    logger,
    limit: settings.batchSize,
    deadline,
  });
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
    deadline,
  });
  await marked;
  if (drain.claimed > 0) logger.info("Slack inbox pass", drain);
  return { drain };
}
