import {
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresChannelMemberStore,
  createPostgresConversationAccess,
  createPostgresDecisionLog,
  createPostgresPermissionStore,
  createPostgresSessionShareStore,
  createPostgresSlackGuestSetting,
  createPostgresSlackPeopleKindStore,
  createPostgresSurfaceBindingStore,
  createPostgresSurfaceGuestPauseStore,
  createPostgresTeamStore,
  type Database,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  createAuthorizationPolicy,
  createPermissionService,
  createTeamService,
  type SurfaceAppStore,
} from "@werft-ai/platform";
import { isStorageUnavailable } from "../api/app.ts";
import {
  type SecretStoreSource,
  slackApiOptions,
  wireSlackChannelGuests,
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
}) {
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
  const permissionReader = createPostgresPermissionStore(db);
  const authorization = createAuthorizationPolicy({
    identity: createDatabaseIdentityReader(db),
    permissions: permissionReader,
    agents: createDatabaseAgentAuthority(db),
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
  const guestPauses = createPostgresSurfaceGuestPauseStore(db);
  return {
    authorization,
    channelMembers,
    guestPauses,
    channelGuests: wireSlackChannelGuests({
      ...slackApiOptions(deps),
      appStore: deps.appStore,
      secrets: deps.secrets,
      members,
      channelMembers,
      installOf: guestPauses.installOf,
      people: createPostgresSlackPeopleKindStore(db),
      storageUnavailable: isStorageUnavailable,
      logger,
    }),
    permissionReader,
    permissions: createPermissionService({
      authorization,
      store: permissionReader,
    }),
    teams: createTeamService({
      authorization,
      store: createPostgresTeamStore(db),
    }),
  };
}
