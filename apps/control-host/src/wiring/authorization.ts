import {
  agentsBoundTo,
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresAgentAdminStore,
  createPostgresChannelMemberStore,
  createPostgresConversationAccess,
  createPostgresDecisionLog,
  createPostgresLinkedSlackAccountStore,
  createPostgresManagingTeamStore,
  createPostgresMemberCheckStore,
  createPostgresPermissionStore,
  createPostgresSessionShareStore,
  createPostgresSlackGuestSetting,
  createPostgresSlackPeopleKindStore,
  createPostgresSurfaceBindingStore,
  createPostgresSurfaceGuestPauseStore,
  createPostgresTeamStore,
  type Database,
  oneRead,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  conversationChannels,
  createAgentAdminService,
  createManagingTeamService,
  createPermissionService,
  createReadingPolicy,
  createTeamService,
  type ManagingChannels,
  type SessionStartChannels,
  type SurfaceAppStore,
} from "@werft-ai/platform";
import { isStorageUnavailable } from "../api/app.ts";
import {
  agentSlackBotToken,
  createSlackBotApi,
  createSlackLinkedKinds,
} from "./chat-slack.ts";
import {
  type SecretStoreSource,
  slackApiOptions,
  wireSettledChannelGuests,
  wireSlackChannelMembers,
} from "./slack-api.ts";

/** What the Slack accounts people linked are to their teams, asked of Slack. */
export function wireLinkedSlackKinds(deps: {
  db: Database;
  apiUrl: string;
  fetch?: typeof fetch;
  appStore: SurfaceAppStore;
  secrets: SecretStoreSource;
  logger: Pick<StructuredLogger, "info" | "warn">;
}) {
  return createSlackLinkedKinds({
    accounts: createPostgresLinkedSlackAccountStore(deps.db),
    people: createPostgresSlackPeopleKindStore(deps.db),
    // Someone opening the console may be waiting on it.
    slack: createSlackBotApi({ ...slackApiOptions(deps), timeoutMs: 3_000 }),
    tokenOf: (workspaceId, agentId) =>
      agentSlackBotToken(
        { apps: deps.appStore, secrets: deps.secrets() },
        workspaceId,
        agentId,
      ),
    storageUnavailable: isStorageUnavailable,
    logger: deps.logger,
  });
}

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
  /** The caller may end a read of Slack itself, which says nothing of the app. */
  endsReads?: boolean;
}) {
  const { db, logger } = deps;
  const members = createPostgresChannelMemberStore(db);
  const channelMembers = wireSlackChannelMembers({
    ...slackApiOptions(deps),
    appStore: deps.appStore,
    secrets: deps.secrets,
    store: members,
    storeForOneRead: () => createPostgresChannelMemberStore(oneRead(db)),
    ...(deps.endsReads ? {} : { checks: createPostgresMemberCheckStore(db) }),
    storageUnavailable: isStorageUnavailable,
    logger,
  });
  const permissionReader = createPostgresPermissionStore(db);
  const linkedSlack = wireLinkedSlackKinds(deps);
  const judgedBy = (from: Database) => ({
    identity: createDatabaseIdentityReader(from),
    permissions: createPostgresPermissionStore(from),
    agents: createDatabaseAgentAuthority(from),
    slackGuests: createPostgresSlackGuestSetting(from),
    sessions: createPostgresSessionShareStore(from),
  });
  const authorization = createReadingPolicy(
    {
      ...judgedBy(db),
      linkedSlack,
      channelMembers,
      conversations: createPostgresConversationAccess(db, {
        members,
        channelMembers,
      }),
      bindings: createPostgresSurfaceBindingStore(db),
      decisions: createPostgresDecisionLog(db),
      storageUnavailable: isStorageUnavailable,
      logger,
    },
    () => {
      const one = oneRead(db);
      return {
        ...judgedBy(one),
        linkedSlack: linkedSlack.forOneRead(
          createPostgresLinkedSlackAccountStore(one),
        ),
        channelMembers: channelMembers.forOneRead(),
      };
    },
  );
  const guestPauses = createPostgresSurfaceGuestPauseStore(db);
  // Asked with an agent that is in the channel, where there is one: no other
  // can say what a private channel is.
  const managingChannels =
    (startChannels: SessionStartChannels): ManagingChannels =>
    async (caller, channelIds, waitMs) => {
      const bound = await agentsBoundTo(db, caller.ownerId, channelIds);
      const other = channelIds.every((id) => bound.has(id))
        ? null
        : await deps.appStore.findInstalledAgentApp(caller.ownerId);
      return conversationChannels(startChannels)(
        caller,
        channelIds.map((channelId) => {
          const agentId = bound.get(channelId) ?? other?.agentId;
          return agentId ? { agentId, channelId } : null;
        }),
        waitMs,
      );
    };
  return {
    authorization,
    sessionChannels: (startChannels: SessionStartChannels) => ({
      slackChannels: startChannels,
      managingChannels: managingChannels(startChannels),
    }),
    channelMembers,
    guestPauses,
    channelGuests: wireSettledChannelGuests({
      ...slackApiOptions(deps),
      db,
      appStore: deps.appStore,
      secrets: deps.secrets,
      members: channelMembers,
      installOf: guestPauses.installOf,
      storageUnavailable: isStorageUnavailable,
      logger,
    }),
    /** What a signed-in person is told of themselves (`/v1/auth/me`). */
    signedIn: { permissionReader, slackMembers: channelMembers },
    permissions: createPermissionService({
      authorization,
      store: permissionReader,
    }),
    teams: (startChannels: SessionStartChannels) =>
      createTeamService({
        authorization,
        store: createPostgresTeamStore(db),
        channels: managingChannels(startChannels),
      }),
    agentAdmins: createAgentAdminService({
      authorization,
      store: createPostgresAgentAdminStore(db),
    }),
    managingTeams: createManagingTeamService({
      authorization,
      store: createPostgresManagingTeamStore(db),
    }),
  };
}
