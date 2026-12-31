import {
  createPostgresAgentStore,
  createPostgresCallerLimitGate,
  createPostgresCodeChannelStore,
  createPostgresSecretStore,
  createPostgresSessionControl,
  createPostgresSessionReader,
  createPostgresSessionUnitOfWork,
  createPostgresSlackAppStore,
  createPostgresSurfaceBindingStore,
  type Database,
  newSessionGitHubReaders,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  agentReleaseReaders,
  createSessionService,
  type registryCatalog,
  type SecretBox,
} from "@werft-ai/platform";
import type { Pool } from "pg";
import { extensionDepsFor } from "../api/extension-deps.ts";
import { eventNeutralizer } from "../api/neutral-fields.ts";
import { slackApiUrlFrom } from "../api/slack-config.ts";
import { wireAuthorization } from "../wiring/authorization.ts";
import { wireCodeChannelGate } from "../wiring/channel-reading.ts";
import { slackOriginWording } from "../wiring/chat-slack.ts";
import { installationConfigOf } from "../wiring/installation-config.ts";
import { wireCompanyMasking } from "../wiring/masking-rules.ts";
import { wireSlackSessionPlace } from "../wiring/slack-api.ts";

/**
 * The policy and the session service a Slack input and a turn's task both
 * go through: the same task.spawn judgment and the same session admission.
 */
export function slackSessionServices(deps: {
  db: Database;
  pool: Pick<Pool, "connect">;
  environment: Readonly<Record<string, string | undefined>>;
  logger: StructuredLogger;
  secretKey: SecretBox;
  slackApiUrl?: string;
  fetch?: typeof fetch;
  catalog: ReturnType<typeof registryCatalog>;
}) {
  const { db, environment, logger, catalog } = deps;
  const send = deps.fetch === undefined ? {} : { fetch: deps.fetch };
  // A press on a card outside the session's channel asks Slack.
  const reads = {
    db,
    apiUrl: deps.slackApiUrl ?? slackApiUrlFrom(environment),
    ...send,
    appStore: createPostgresSlackAppStore(db, deps.secretKey),
    secrets: () => createPostgresSecretStore(db, deps.secretKey),
    logger,
  };
  const access = wireAuthorization(reads);
  const { authorization, channelMembers, guestPauses, channelGuests } = access;
  const agentStore = createPostgresAgentStore(db);
  const controls = createPostgresSessionControl(db, {
    connect: () => deps.pool.connect(),
    logger,
  });
  const place = wireSlackSessionPlace({
    apiUrl: deps.slackApiUrl ?? slackApiUrlFrom(environment),
    ...send,
    appStore: createPostgresSlackAppStore(db, deps.secretKey),
    secrets: () => createPostgresSecretStore(db, deps.secretKey),
    bindings: createPostgresSurfaceBindingStore(db),
    db,
    members: channelMembers,
    logger,
  });
  const sessions = createSessionService({
    originWording: slackOriginWording,
    authorization,
    inputs: createPostgresSessionUnitOfWork(db, deps.secretKey),
    controls,
    reader: createPostgresSessionReader(db, {
      logger,
      neutralize: eventNeutralizer(logger),
      line: installationConfigOf(db, logger).lineRules(),
    }),
    catalog,
    releases: {
      ...agentReleaseReaders(agentStore, catalog),
      ...newSessionGitHubReaders(db),
    },
    extensions: extensionDepsFor(db),
    callerLimits: createPostgresCallerLimitGate(db, logger),
    limits: installationConfigOf(db, logger).sessionLimits,
    place,
    tools: place.tools,
    rulesOf: wireCompanyMasking(db).rulesOf,
  });
  return {
    authorization,
    controls,
    sessions,
    channelMembers,
    guestPauses,
    channelGuests,
    codeChannels: {
      store: createPostgresCodeChannelStore(db),
      gate: wireCodeChannelGate({ ...reads, access }),
    },
  };
}
