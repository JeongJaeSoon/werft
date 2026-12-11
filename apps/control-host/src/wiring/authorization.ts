import {
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresChannelMemberStore,
  createPostgresConversationAccess,
  createPostgresCredentialBindingStore,
  createPostgresDecisionLog,
  createPostgresSessionShareStore,
  createPostgresSlackGuestSetting,
  createPostgresSurfaceBindingStore,
  type Database,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  createAuthorizationPolicy,
  type SurfaceAppStore,
} from "@werft-ai/platform";
import { isStorageUnavailable } from "../api/app.ts";
import type { SlackChannelMembers } from "./chat-slack.ts";
import {
  type SecretStoreSource,
  slackApiOptions,
  wireSlackChannelMembers,
} from "./slack-api.ts";

/**
 * The one authorization policy the api and slack roles assemble, with the
 * Slack channel-member check it asks: both roles read every store, and both
 * tell a store that could not be read from a refusal.
 */
export function wireAuthorization(deps: {
  db: Database;
  apiUrl: string;
  fetch?: typeof fetch;
  appStore: SurfaceAppStore;
  secrets: SecretStoreSource;
  logger: StructuredLogger;
  /** False when the API takes every caller as signed in (AUTH_MODE=none). */
  identity: boolean;
}): {
  authorization: ReturnType<typeof createAuthorizationPolicy>;
  channelMembers: SlackChannelMembers;
} {
  const { db, logger } = deps;
  const members = createPostgresChannelMemberStore(db);
  const channelMembers = wireSlackChannelMembers({
    ...slackApiOptions(deps),
    appStore: deps.appStore,
    secrets: deps.secrets,
    store: members,
    storageUnavailable: isStorageUnavailable,
    logger,
  });
  const authorization = createAuthorizationPolicy({
    ...(deps.identity ? { identity: createDatabaseIdentityReader(db) } : {}),
    agents: createDatabaseAgentAuthority(db),
    credentials: createPostgresCredentialBindingStore(db),
    slackGuests: createPostgresSlackGuestSetting(db),
    sessions: createPostgresSessionShareStore(db),
    channelMembers,
    conversations: createPostgresConversationAccess(db, {
      members,
      channelMembers,
    }),
    bindings: createPostgresSurfaceBindingStore(db),
    decisions: createPostgresDecisionLog(db),
    storageUnavailable: isStorageUnavailable,
    logger,
  });
  return { authorization, channelMembers };
}
