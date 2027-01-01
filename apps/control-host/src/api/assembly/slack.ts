import {
  createDatabaseAgentAuthority,
  createPostgresSlackAppApprovalStore,
  createPostgresSlackConfigTokenStore,
  createPostgresSlackSettingsStore,
} from "@werft-ai/db";
import { searchPasses } from "@werft-ai/platform";
import { forgettingChannelsOnBindingPut } from "../../wiring/chat-slack.ts";
import {
  slackActiveReleaseWarning,
  slackEventsStores,
  wireSlackBindings,
  wireSlackChannels,
  wireSlackConfig,
  wireSlackServices,
} from "../../wiring/slack-api.ts";
import { startSlackSystemApp } from "../../wiring/slack-system-app.ts";
import type { ApiRouter } from "../app.ts";
import { slackEventsGateOf } from "../rate-limit.ts";
import { createConversationRolloutAdmin } from "../routes/surface/conversation-rollout-admin.ts";
import { registerSlackAppApprovalRoutes } from "../routes/surface/slack-app-approvals.ts";
import { registerSlackAppRoutes } from "../routes/surface/slack-apps.ts";
import { registerSlackBindingRoutes } from "../routes/surface/slack-bindings.ts";
import { registerSlackChannelRoutes } from "../routes/surface/slack-channels.ts";
import { registerSlackConversationRoutes } from "../routes/surface/slack-conversation.ts";
import { registerSlackEventRoutes } from "../routes/surface/slack-events.ts";
import { registerSlackInstallRoutes } from "../routes/surface/slack-install.ts";
import { registerSlackSecretRoutes } from "../routes/surface/slack-secrets.ts";
import { registerSlackSettingsRoutes } from "../routes/surface/slack-settings.ts";
import { registerSlackSystemAppRoutes } from "../routes/surface/slack-system-app.ts";
import { sayUnsetAddress } from "../say-unset-address.ts";
import { slackIssuerFrom } from "../slack-config.ts";
import { signInWithSlackOff } from "../slack-link.ts";
import {
  createSlackSettingsAdmin,
  SLACK_EVENTS_UNSET,
  slackEventsBaseOf,
} from "../slack-settings.ts";
import type { Access } from "./access.ts";
import type { Agents } from "./agents.ts";
import type { Catalog } from "./catalog.ts";
import type { CheckpointStorage } from "./checkpoint-storage.ts";
import type { Databases } from "./databases.ts";
import type { Environment } from "./environment.ts";

export type Slack = ReturnType<typeof wireSlack>;

export function wireSlack(
  parts: Environment &
    Databases &
    Catalog &
    CheckpointStorage &
    Access &
    Agents,
) {
  const {
    slackReads,
    slackBotApi,
    slackIdentityStore,
    slackStores,
    surfaceBindingStore,
    db,
    logger,
    authorization,
    access,
    slackChannelCalls,
    slackWelcome,
    outbound,
    secretKey,
    consoleOrigin,
    CATALOG_READ_RETRY_MS,
    installationConfig,
    deletionRecords,
    agentStore,
    catalog,
    rollouts,
  } = parts;
  const { tokenRevoked: slackTokenRevoked, channelKinds: slackChannelKinds } =
    wireSlackChannels({
      ...slackReads,
      api: slackBotApi,
      identities: slackIdentityStore,
      installs: slackStores.installs,
      bindings: surfaceBindingStore,
    });
  const slackBindings = wireSlackBindings(db, logger, {
    authorization,
    store: surfaceBindingStore,
    channels: slackChannelKinds,
    access,
    ...slackChannelCalls,
    welcome: slackWelcome,
  });
  const slackIssuer = slackIssuerFrom(process.env);
  const slackConfig = wireSlackConfig({
    ...outbound.slack,
    tokenStore: createPostgresSlackConfigTokenStore(db, secretKey),
  });
  if (consoleOrigin === null) {
    logger.warn(
      "Slack apps cannot be created (CONSOLE_ORIGIN unset): their OAuth redirect is on the console's origin",
      {},
    );
  }
  const slackLinkOff = signInWithSlackOff(consoleOrigin, true);
  if (slackLinkOff !== null) logger.warn(slackLinkOff, {});
  const slackSettingsStore = createPostgresSlackSettingsStore(db);
  const slackEventsBase = slackEventsBaseOf(slackSettingsStore, consoleOrigin);
  void sayUnsetAddress(logger, "Slack settings", {
    read: slackEventsBase,
    unset: () => logger.warn(SLACK_EVENTS_UNSET, {}),
    retryMs: CATALOG_READ_RETRY_MS,
  });
  const {
    secrets: slackSecrets,
    signingSecrets: slackSigningSecrets,
    channels: slackChannels,
    apps: slackApps,
    events: slackEvents,
    install: slackInstall,
    approvals: slackAppApprovals,
    linkApps: slackLinkApps,
    lastNotice,
  } = wireSlackServices({
    ...slackReads,
    access,
    eventsGate: slackEventsGateOf(installationConfig),
    config: slackConfig,
    botApi: slackBotApi,
    welcome: slackWelcome,
    tokenRevoked: slackTokenRevoked,
    agentAuthority: createDatabaseAgentAuthority(db),
    ...slackEventsStores(db, deletionRecords, secretKey),
    searchPasses: searchPasses(secretKey),
    identities: slackIdentityStore,
    installs: slackStores.installs,
    bindings: surfaceBindingStore,
    installStates: slackStores.installs,
    approvals: createPostgresSlackAppApprovalStore(db),
    consoleOrigin,
    eventsPublicUrl: slackEventsBase,
    activeReleaseWarning: slackActiveReleaseWarning(db, agentStore, catalog),
  });
  const slackSystemApp = startSlackSystemApp({
    ...slackReads,
    key: secretKey,
    authorization,
    config: slackConfig,
    slack: { apps: slackApps, linkApps: slackLinkApps, lastNotice },
  });
  const conversationRollouts = createConversationRolloutAdmin(
    authorization,
    rollouts,
  );
  const slackSettingsAdmin = createSlackSettingsAdmin({
    authorization,
    store: slackSettingsStore,
    consoleOrigin,
    resend: (slackAppIds, waitMs) =>
      slackApps.resendAgentAppEvents(slackAppIds, waitMs),
  });
  return {
    slackChannelKinds,
    slackBindings,
    slackIssuer,
    slackSecrets,
    slackSigningSecrets,
    slackChannels,
    slackApps,
    slackEvents,
    slackInstall,
    slackAppApprovals,
    slackLinkApps,
    slackSystemApp,
    conversationRollouts,
    slackSettingsAdmin,
  };
}

export function publicSlackRoutes(
  router: ApiRouter,
  parts: Environment & Slack,
) {
  const { slackEvents, logger } = parts;
  registerSlackEventRoutes(router, { events: slackEvents, logger });
}

export function slackRoutes(router: ApiRouter, parts: Environment & Slack) {
  const {
    slackSecrets,
    slackSettingsAdmin,
    slackBindings,
    slackChannels,
    logger,
    slackApps,
    slackInstall,
    slackSystemApp,
    slackAppApprovals,
    conversationRollouts,
  } = parts;
  registerSlackSecretRoutes(router, slackSecrets);
  registerSlackSettingsRoutes(router, slackSettingsAdmin);
  registerSlackBindingRoutes(router, {
    service: forgettingChannelsOnBindingPut(slackBindings, slackChannels),
    logger,
  });
  registerSlackChannelRoutes(router, { service: slackChannels, logger });
  registerSlackAppRoutes(router, { apps: slackApps, logger });
  registerSlackInstallRoutes(router, { service: slackInstall, logger });
  registerSlackSystemAppRoutes(router, { service: slackSystemApp, logger });
  registerSlackAppApprovalRoutes(router, {
    approvals: slackAppApprovals,
    install: slackInstall,
  });
  registerSlackConversationRoutes(router, conversationRollouts);
}
