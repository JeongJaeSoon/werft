import {
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresChannelMemberStore,
  createPostgresConversationAccess,
  createPostgresCredentialBindingStore,
  createPostgresDecisionLog,
  createPostgresPermissionStore,
  createPostgresSessionShareStore,
  createPostgresSlackGuestSetting,
  createPostgresSurfaceBindingStore,
  createPostgresTeamStore,
  type Database,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  createAuthorizationPolicy,
  createPermissionService,
  createTeamService,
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
    identity: createDatabaseIdentityReader(db),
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

/** Console management of permission assignments and the teams they name. */
export function wireWorkspacePermissions(
  db: Database,
  authorization: AuthorizationPolicy,
) {
  return {
    permissions: createPermissionService({
      authorization,
      store: createPostgresPermissionStore(db),
    }),
    teams: createTeamService({
      authorization,
      store: createPostgresTeamStore(db),
    }),
  };
}
