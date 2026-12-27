import type { SlackChannelSharing } from "@werft-ai/contracts";
import {
  createPostgresChannelMemberStore,
  createPostgresChannelReadStore,
  createPostgresCodeChannelStore,
  createPostgresConversationReadToolStore,
  createPostgresSecretStore,
  createPostgresSlackAppStore,
  createPostgresSurfaceBindingStore,
  type Database,
  readByMembersOnly,
  slackThreadPlace,
} from "@werft-ai/db";
import {
  channelSharingNow,
  createChannelReadGate,
  createChannelReads,
  type SecretKey,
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

/**
 * A turn's reads of its chat's other channels: the gate, and the tools that
 * read past it, for the role that answers a turn's tool calls. Beside them,
 * whether an outsider is in a channel.
 */
export function wireChannelReads(
  deps: Parameters<typeof wireChannelReadGate>[0],
  secretKey: SecretKey,
) {
  const { db, appStore, secrets, logger } = deps;
  const gate = wireChannelReadGate(deps);
  const slack = createSlackBotApi(slackApiOptions(deps));
  const reads = createChannelReads({
    gate,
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
    threadSharingOf: slackThreadSharing(bounded),
  };
}

/**
 * Whether another organization shares the channel of a session's thread, by
 * the judgment the workspace's MCP servers go by: the word on the thread's
 * binding. One that is old, or was never had, is asked of Slack first, and
 * null is for one that is neither.
 */
export function slackThreadSharing(
  deps: Pick<
    Parameters<typeof wireAuthorization>[0],
    "db" | "appStore" | "secrets"
  > &
    Parameters<typeof slackApiOptions>[0],
): (linkId: string) => Promise<SlackChannelSharing | null> {
  const { db, appStore, secrets } = deps;
  const reader = createSlackChannelSharingReader({
    apps: appStore,
    secrets: secrets(),
    slack: createSlackBotApi(slackApiOptions(deps)),
    bindings: createPostgresSurfaceBindingStore(db),
  });
  return async (linkId) => {
    let { place, channel } = await slackThreadPlace(db, linkId);
    if ((place === "stale" || place === "unconfirmed") && channel?.channelId) {
      // What Slack says is kept on the binding, and judged from there.
      await reader
        .sharingOf(channel.workspaceId, channel.agentId, channel.channelId)
        .catch(() => null);
      ({ place } = await slackThreadPlace(db, linkId));
    }
    return place === "internal" || place === "external" ? place : null;
  };
}

/** Whether another organization shares an agent's channel now. */
export function slackSharingNow(deps: {
  db: Database;
  secretKey: SecretKey;
  slack: Parameters<typeof createSlackChannelSharingReader>[0]["slack"];
}) {
  const { db, slack } = deps;
  return channelSharingNow({
    sharing: createSlackChannelSharingReader({
      apps: createPostgresSlackAppStore(db, deps.secretKey),
      secrets: createPostgresSecretStore(db, deps.secretKey),
      slack,
      bindings: createPostgresSurfaceBindingStore(db),
    }),
  });
}

/** The same of an outbox row's channel, from its live binding's last word. */
export function slackOutboxSharing(
  deps: Parameters<typeof slackSharingNow>[0],
): Parameters<typeof drainSlackOutbox>[0]["sharingOf"] {
  const sharingNow = slackSharingNow(deps);
  const bindings = createPostgresSurfaceBindingStore(deps.db);
  return async ({ workspaceId, agentId, installationId, channelId }) =>
    sharingNow({
      ...(await bindings.findLiveSlackChannel(installationId, channelId)),
      workspaceId,
      agentId,
      channelId,
    });
}

/** Whether words may pass between a code channel and where its work came from. */
export function wireCodeChannelGate(
  deps: Parameters<typeof wireChannelReadAudience>[0],
) {
  return createCodeChannelGate({
    store: createPostgresCodeChannelStore(deps.db),
    lists: createPostgresChannelMemberStore(deps.db),
    fill: (ref) => deps.access.channelMembers.fill(ref),
    readKinds: wireOutboxOutsiders(deps),
    logger: deps.logger,
  });
}

/** The same of an outbox row's channel, in its install's own team. */
function wireOutboxOutsiders(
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
  return createChannelReadGate({
    store: createPostgresChannelReadStore(db),
    authorization: deps.access.authorization,
    audience: wireChannelReadAudience(deps),
    sharingNow: channelSharingNow({ sharing }),
    sharingOf: turnChannelSharingNow({
      store: createPostgresConversationReadToolStore(db),
      sharing,
    }),
  });
}
