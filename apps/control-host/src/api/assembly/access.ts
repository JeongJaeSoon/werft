import {
  createPostgresAgentStore,
  createPostgresSecretStore,
  createPostgresSessionShareStore,
  createPostgresSlackOutboxStore,
  createPostgresSurfaceBindingStore,
} from "@werft-ai/db";
import { wireAuthorization } from "../../wiring/authorization.ts";
import { wireChannelReads } from "../../wiring/channel-reading.ts";
import { hearingPrivateChannels } from "../../wiring/private-channel-heard.ts";
import {
  slackRemovalStores,
  wireSlackBot,
  wireSlackSessionPlace,
} from "../../wiring/slack-api.ts";
import type { CheckpointStorage } from "./checkpoint-storage.ts";
import type { Databases } from "./databases.ts";
import type { Environment } from "./environment.ts";

export type Access = ReturnType<typeof wireAccess>;

/** Who may do what, with Slack asked about people and channels. */
export function wireAccess(parts: Environment & Databases & CheckpointStorage) {
  const { db, secretKey, deletionRecords, outbound, logger } = parts;
  const sessionShares = createPostgresSessionShareStore(db);
  const slackSecretStore = () => createPostgresSecretStore(db, secretKey);
  const slackStores = slackRemovalStores(db, secretKey, deletionRecords);
  const slackReads = {
    db,
    secretKey,
    ...hearingPrivateChannels({ ...outbound.slack, db, secretKey, logger }),
    appStore: slackStores.apps,
    secrets: slackSecretStore,
    logger,
  };
  const access = wireAuthorization(slackReads);
  const channelReads = wireChannelReads({ ...slackReads, access }, secretKey);
  const { authorization, channelMembers: slackChannelMembers } = access;
  const agentStore = createPostgresAgentStore(db, deletionRecords);
  const surfaceBindingStore = createPostgresSurfaceBindingStore(db);
  const {
    api: slackBotApi,
    join: slackJoin,
    welcome: slackWelcome,
    ...slackLookups
  } = wireSlackBot({
    ...slackReads,
    bindings: surfaceBindingStore,
    agents: agentStore,
    outbox: createPostgresSlackOutboxStore(db),
    members: slackChannelMembers,
  });
  // Asked for every turn, and by MCP calls and keys once Slack's word is old.
  const sessionPlace = wireSlackSessionPlace({
    ...slackReads,
    bindings: surfaceBindingStore,
    members: slackChannelMembers,
  });
  const { tools } = sessionPlace;
  return {
    sessionShares,
    slackSecretStore,
    slackStores,
    slackReads,
    access,
    channelReads,
    authorization,
    slackChannelMembers,
    agentStore,
    surfaceBindingStore,
    slackBotApi,
    slackJoin,
    slackWelcome,
    slackLookups,
    sessionPlace,
    tools,
  };
}
