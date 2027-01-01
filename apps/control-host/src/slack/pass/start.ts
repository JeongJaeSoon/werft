import { createPostgresSlackOutboxStore } from "@werft-ai/db";
import { noopTracer } from "@werft-ai/observability";
import { CATALOG_REFRESH_MS } from "@werft-ai/platform";
import { eventNeutralizer } from "../../api/neutral-fields.ts";
import { slackApiUrlFrom } from "../../api/slack-config.ts";
import { requireDeletionsReplayed } from "../../job-database.ts";
import { installationConfigOf } from "../../wiring/installation-config.ts";
import { hearingPrivateChannels } from "../../wiring/private-channel-heard.ts";
import { slackRoleSettings } from "../pass-settings.ts";
import type { SlackRole } from "../role.ts";
import { passTracer, slackSend } from "../traced-calls.ts";

export type PassStart = Awaited<ReturnType<typeof startPass>>;

/** The pass's time, its key and its settings, read once. */
export async function startPass(parts: SlackRole) {
  const { environment, telemetry, db, openedBox, logger, registry } = parts;
  const settings = slackRoleSettings();
  const otel = await passTracer(environment, telemetry);
  const tracer = otel ?? noopTracer;
  await requireDeletionsReplayed(db);
  // Inbox and outbox share one pass budget. The inbox stops at half of it,
  // so a steady stream of mentions cannot starve the answers.
  const started = Date.now();
  const deadline = started + settings.passBudgetMs;
  const { secretKey } = await openedBox();
  const calling = hearingPrivateChannels({
    db,
    secretKey,
    logger,
    apiUrl: slackApiUrlFrom(environment),
    ...slackSend(otel),
  });
  const send = { fetch: calling.fetch };
  // The pass's one read of the console's settings: the inbox's wait now,
  // the outbox's hold and switch from the same.
  const config = installationConfigOf(db, logger);
  // Read again when a connection or a repository changed, and now and then
  // whatever the generation says: a restored database's may be lower.
  await registry.caughtUp();
  await registry.refresh(CATALOG_REFRESH_MS);
  const outbox = createPostgresSlackOutboxStore(db, {
    neutralize: eventNeutralizer(logger),
  });
  return {
    settings,
    otel,
    tracer,
    started,
    deadline,
    secretKey,
    calling,
    send,
    config,
    outbox,
  };
}
