import type { SlackChannelSharing } from "@werft-ai/contracts";
import {
  createPostgresChannelMemberStore,
  createPostgresChannelReadStore,
  createPostgresCodeChannelStore,
  createPostgresConversationReadToolStore,
  createPostgresSecretStore,
  createPostgresSharedChannelReader,
  createPostgresSlackAppStore,
  createPostgresSurfaceBindingStore,
  type Database,
  readByMembersOnly,
  slackThreadPlace,
  threadPosterToAsk,
} from "@werft-ai/db";
import {
  channelSharingNow,
  createChannelReadGate,
  createChannelReads,
  type PostFact,
  type SecretBox,
  searchPasses,
  turnChannelSharingNow,
} from "@werft-ai/platform";
import { wireAuthorization } from "./authorization.ts";
import {
  agentSlackBotToken,
  createChannelReadAudience,
  createCodeChannelGate,
  createSlackAudience,
  createSlackAudienceCache,
  createSlackBotApi,
  createSlackChannelPosts,
  createSlackChannelSharingReader,
  createSlackFinishReader,
  type drainSlackOutbox,
  slackBotToken,
} from "./chat-slack.ts";
import {
  slackApiOptions,
  wireSlackChannelGuests,
  wireSlackChannelMembers,
} from "./slack-api.ts";
import { turnClockNotes } from "./slack-time-zone.ts";

/**
 * A turn's reads of its chat's other channels: the gate, and the tools that
 * read past it, for the role that answers a turn's tool calls. Beside them,
 * whether an outsider is in a channel.
 */
export function wireChannelReads(
  deps: Parameters<typeof wireChannelReadGate>[0],
  secretKey: SecretBox,
) {
  const { db, appStore, secrets, logger } = deps;
  const gate = wireChannelReadGate(deps);
  const slack = createSlackBotApi(slackApiOptions(deps));
  const reads = createChannelReads({
    gate,
    timeZoneOf: turnClockNotes({ ...deps, slack }).zoneOfConversation,
    openPass: searchPasses(secretKey).open,
    store: createPostgresChannelReadStore(db),
    turns: createPostgresConversationReadToolStore(db),
    posts: createSlackChannelPosts({
      slack,
      audience: createSlackAudience({
        slack,
        bindings: createPostgresSurfaceBindingStore(db),
        logger,
        cache: createSlackAudienceCache(),
      }),
      botToken: (workspaceId, agentId) =>
        agentSlackBotToken(
          { apps: appStore, secrets: secrets() },
          workspaceId,
          agentId,
        ),
      logger,
    }),
  });
  const { outsidersIn } = wireChannelReadAudience(deps);
  return {
    ...reads,
    recheck: gate.recheck,
    standing: gate.standing,
    outsidersRead: gate.outsidersRead,
    outsidersIn,
    codeChannels: wireCodeChannelGate(deps),
  };
}

/** Who is in a channel that is about to be told of another. */
export function wireChannelReadAudience(
  deps: Parameters<typeof wireAuthorization>[0] & {
    access: Pick<ReturnType<typeof wireAuthorization>, "channelMembers">;
  },
) {
  const { appStore, secrets } = deps;
  return createChannelReadAudience({
    guests: wireSlackChannelGuests({
      ...deps,
      members: deps.access.channelMembers,
    }),
    slack: createSlackBotApi(slackApiOptions(deps)),
    botToken: (workspaceId, agentId) =>
      agentSlackBotToken(
        { apps: appStore, secrets: secrets() },
        workspaceId,
        agentId,
      ),
  });
}

/**
 * What a pass of the outbox asks as it sends: a turn's reads of other
 * channels, judged as the api judged them, and who reads a row's channel. Once
 * `over` aborts, a read still going page after page asks Slack for no more:
 * the pass that would keep its answer has ended.
 */
export function wireOutboxReadChecks(
  deps: Parameters<typeof wireAuthorization>[0],
  over: AbortSignal,
) {
  const send = deps.fetch ?? fetch;
  const bounded = {
    ...deps,
    endsReads: true,
    fetch: (async (input, init) => {
      over.throwIfAborted();
      return send(input, init);
    }) as typeof fetch,
  };
  const wired = { ...bounded, access: wireAuthorization(bounded) };
  return {
    /** Of a post made from a person's own session (`posterInChannel`). */
    posterInChannel: async (
      row: Parameters<typeof threadPosterToAsk>[1],
    ): Promise<PostFact> => {
      const asked = await threadPosterToAsk(deps.db, row);
      if (asked === null) return "yes";
      if (asked === "no_session") return "no";
      const answer = await wired.access.channelMembers.membershipNow(asked);
      return { member: "yes", not_member: "no", unconfirmed: "unknown" }[
        answer
      ] as PostFact;
    },
    mayReadFinished: createSlackFinishReader({
      slack: createSlackBotApi(slackApiOptions(bounded)),
      members: wireSlackChannelMembers({
        ...bounded,
        store: createPostgresChannelMemberStore(deps.db),
      }),
      botToken: (workspaceId, slackAppId) =>
        slackBotToken(deps.secrets(), workspaceId, slackAppId),
      teamOf: createPostgresChannelReadStore(deps.db).teamOf,
      logger: deps.logger,
    }),
    channelReads: wireChannelReadGate(wired),
    outsidersIn: wireOutboxOutsiders(wired),
    codeChannels: wireCodeChannelGate(wired),
    readByMembersOnly: (row: Parameters<typeof readByMembersOnly>[1]) =>
      readByMembersOnly(deps.db, row),
  };
}

/**
 * Whether sharing with another organization keeps files out of a session's
 * thread, by its link.
 */
export function slackThreadFiles(
  deps: Pick<
    Parameters<typeof wireAuthorization>[0],
    "db" | "appStore" | "secrets"
  > &
    Parameters<typeof slackApiOptions>[0],
): (linkId: string) => Promise<SlackChannelSharing | null> {
  const { db, appStore, secrets } = deps;
  const sharingNow = channelSharingNow({
    sharing: createSlackChannelSharingReader({
      apps: appStore,
      secrets: secrets(),
      slack: createSlackBotApi(slackApiOptions(deps)),
      bindings: createPostgresSurfaceBindingStore(db),
    }),
    switchesOf: createPostgresSharedChannelReader(db).switchesOf,
  });
  return async (linkId) => {
    const { place, channel } = await slackThreadPlace(db, linkId);
    if (place === "internal") return place;
    if (!channel?.channelId) return null;
    const { workspaceId, agentId, channelId, externalShared } = channel;
    return sharingNow(
      {
        workspaceId,
        agentId,
        channelId,
        externalShared,
        sharingObservedAt: channel.externalSharedAt,
      },
      "files",
    );
  };
}

type SlackSharingDeps = {
  db: Database;
  secretKey: SecretBox;
  slack: Parameters<typeof createSlackChannelSharingReader>[0]["slack"];
};

const slackSharing = ({ db, secretKey, slack }: SlackSharingDeps) => ({
  sharing: createSlackChannelSharingReader({
    apps: createPostgresSlackAppStore(db, secretKey),
    secrets: createPostgresSecretStore(db, secretKey),
    slack,
    bindings: createPostgresSurfaceBindingStore(db),
  }),
  switchesOf: createPostgresSharedChannelReader(db).switchesOf,
});

/** `ChannelSharingNow` of an agent's channel, asked of Slack. */
export const slackSharingNow = (deps: SlackSharingDeps) =>
  channelSharingNow(slackSharing(deps));

/** The same of what an outbox row posts, its turn's age among it. */
export function slackOutboxSharing(
  deps: SlackSharingDeps,
): Parameters<typeof drainSlackOutbox>[0]["sharingOf"] {
  const kept = createPostgresSharedChannelReader(deps.db);
  const asks = slackSharing(deps);
  const sharingNow = channelSharingNow(asks);
  return async (row, use) => {
    const { workspaceId, agentId, channelId } = row;
    // Files are not taken back once posted: Slack is asked for each answer's.
    if (
      row.kind === "file_post" &&
      (await asks.sharing
        .sharingOf(workspaceId, agentId, channelId)
        .catch(() => null)) === null
    ) {
      return null;
    }
    const channel = { workspaceId, agentId, channelId };
    const heard = await kept.lastHeard(channel);
    const sharing = await sharingNow({ ...heard, ...channel }, use);
    // Asked after Slack: its answer is what dates the share.
    const turnId = row.conversationTurnId;
    return sharing === "internal" &&
      turnId != null &&
      (await kept.sharedSinceTurn(channel, turnId))
      ? "external"
      : sharing;
  };
}

/** Whether words may pass between a code channel and where its work came from. */
export function wireCodeChannelGate(
  deps: Parameters<typeof wireChannelReadAudience>[0],
) {
  return createCodeChannelGate({
    store: createPostgresCodeChannelStore(deps.db),
    lists: createPostgresChannelMemberStore(deps.db),
    fill: (ref) => deps.access.channelMembers.fill(ref),
    refused: (ref) => deps.access.channelMembers.refused(ref),
    readKinds: wireOutboxOutsiders(deps),
    logger: deps.logger,
  });
}

/** The same of an outbox row's channel, in its install's own team. */
export function wireOutboxOutsiders(
  deps: Parameters<typeof wireChannelReadAudience>[0],
): NonNullable<Parameters<typeof drainSlackOutbox>[0]["outsidersIn"]> {
  const audience = wireChannelReadAudience(deps);
  const store = createPostgresChannelReadStore(deps.db);
  return async ({ workspaceId, agentId, installationId, channelId }) => {
    const install = { workspaceId, agentId, installationId };
    const teamId = await store.teamOf(install);
    return teamId === null
      ? "unknown"
      : audience.outsidersIn({ ...install, teamId, channelId });
  };
}

/**
 * Whether a conversation turn may read another channel, judged the same in
 * the role that reads and the one that posts what came of it.
 */
export function wireChannelReadGate(
  deps: Parameters<typeof wireChannelReadAudience>[0] & {
    access: Pick<ReturnType<typeof wireAuthorization>, "authorization">;
  },
) {
  const { db, appStore, secrets } = deps;
  const sharing = createSlackChannelSharingReader({
    apps: appStore,
    secrets: secrets(),
    slack: createSlackBotApi(slackApiOptions(deps)),
    bindings: createPostgresSurfaceBindingStore(db),
  });
  const { switchesOf } = createPostgresSharedChannelReader(db);
  return createChannelReadGate({
    store: createPostgresChannelReadStore(db),
    authorization: deps.access.authorization,
    audience: wireChannelReadAudience(deps),
    sharingNow: channelSharingNow({ sharing, switchesOf }),
    sharingOf: turnChannelSharingNow({
      store: createPostgresConversationReadToolStore(db),
      sharing,
      switchesOf,
    }),
  });
}
