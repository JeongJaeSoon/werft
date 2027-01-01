import {
  type ConversationTurnId,
  DEFAULT_USER_LOCALE,
  type SlackNotice,
  slackNoticeSaid,
} from "@werft-ai/contracts";
import {
  agentNameOf,
  createPostgresConversationRoutes,
  createPostgresConversationStore,
  createPostgresConversationTasks,
  createPostgresSecretStore,
  createPostgresSessionLinkStore,
  createPostgresSlackAppStore,
  type Database,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type ConversationRouteOutcome,
  type ConversationTaskOutcome,
  createThreadSessionRouter,
  type PendingConversationTask,
  routeConversationTurn,
  type SecretBox,
  type SurfaceOutboxWriter,
  spawnConversationTask,
} from "@werft-ai/platform";
import type { Pool } from "pg";
import { consoleOriginFrom, slackApiUrlFrom } from "../api/slack-config.ts";
import {
  type SlackAuthorApi,
  slackCarriedAuthors,
} from "../wiring/carried-authors.ts";
import {
  agentSlackBotToken,
  createOutboxSlackNoticeSink,
  postWerftEphemeral,
  slackWerftNoticeEphemeral,
} from "../wiring/chat-slack.ts";
import { agentRepositoriesOn } from "../wiring/github-agent-context.ts";
import { slackConnectUrl } from "../wiring/slack-shared.ts";
import type { SlackOutbound } from "../wiring/slack-worker.ts";
import { wireTaskReads } from "../wiring/talk-folding.ts";
import type { slackCatalog } from "./catalog.ts";
import { linkToldInDm } from "./link-told-in-dm.ts";
import { slackSessionServices } from "./session-services.ts";
import { withWebTasks } from "./web-tasks.ts";

type Environment = Readonly<Record<string, string | undefined>>;

/**
 * What a mention turn that decided spawn_task opens, or hands to an open task
 * when it decided route_to_task: judged again here, as the turn ends, on the
 * Slack subject the mention was judged on.
 */
type TaskRequester = Pick<
  PendingConversationTask,
  "turnId" | "workspaceId" | "agentId" | "subject"
> & {
  thread: Pick<
    PendingConversationTask["thread"],
    "appId" | "teamId" | "channelId" | "threadTs" | "messageTs" | "aboutTs"
  >;
};

/**
 * A task or route refusal told to its requester alone, now rather than
 * queued; false when it was not taken, and the line falls back to the thread.
 */
export async function tellSlackRequester(
  deps: {
    logger: Pick<StructuredLogger, "warn">;
    slack: Pick<SlackOutbound["api"], "postEphemeral">;
    botToken: SlackOutbound["botToken"];
    outbox: Pick<SurfaceOutboxWriter, "readerLocale">;
    agentName(agentId: string): Promise<string | null>;
  },
  task: TaskRequester,
  notice: SlackNotice,
): Promise<boolean> {
  const slackUserId = task.subject?.slackUserId;
  if (slackUserId === undefined || task.thread.appId === null) return false;
  try {
    const token = await deps.botToken(task.workspaceId, task.thread.appId);
    if (token === null) return false;
    // A requester unlinked or never linked has no Werft language, so
    // reads the deployment's: Slack events carry no locale, and asking
    // users.info for one would spend a call on every such refusal.
    const locale =
      (await deps.outbox.readerLocale({
        workspaceId: task.workspaceId,
        teamId: task.thread.teamId,
        surfaceUserId: slackUserId,
      })) ?? DEFAULT_USER_LOCALE;
    const { message, ...link } = notice;
    const from = { botToken: token, agentId: task.agentId, locale };
    const sent = await postWerftEphemeral(deps, from, {
      channelId: task.thread.channelId,
      userId: slackUserId,
      // Asked in the channel itself: nobody has opened its thread yet.
      threadTs:
        task.thread.threadTs === (task.thread.aboutTs ?? task.thread.messageTs)
          ? ""
          : task.thread.threadTs,
      ...slackWerftNoticeEphemeral(
        { ...slackNoticeSaid(locale, { message }), locale, ...link },
        task.thread.channelId,
      ),
    });
    const body = sent.body as { ok?: unknown } | null;
    return sent.httpStatus === 200 && body?.ok === true;
  } catch (error) {
    deps.logger.warn("Task refusal not sent to its requester", {
      conversation_turn_id: task.turnId,
      error: error instanceof Error ? error.name : "error",
    });
    return false;
  }
}

export function slackConversationTasks(deps: {
  db: Database;
  pool: Pick<Pool, "connect">;
  environment: Environment;
  logger: StructuredLogger;
  secretKey: SecretBox;
  catalog: ReturnType<typeof slackCatalog>;
  slack: Pick<SlackOutbound["api"], "postEphemeral"> & SlackAuthorApi;
  botToken: SlackOutbound["botToken"];
  outbox: SurfaceOutboxWriter;
  slackApiUrl?: string;
  fetch?: typeof fetch;
}): {
  spawn(turnId: ConversationTurnId): Promise<ConversationTaskOutcome>;
  route(turnId: ConversationTurnId): Promise<ConversationRouteOutcome>;
} {
  const { db, logger } = deps;
  const { authorization, sessions, channelMembers, codeChannels } =
    slackSessionServices(deps);
  const apps = createPostgresSlackAppStore(db, deps.secretKey);
  const shared = {
    links: createPostgresSessionLinkStore(db),
    authorization,
    sessions,
    carriedAuthors: slackCarriedAuthors({
      db,
      slack: deps.slack,
      botToken: (workspaceId, agentId) =>
        agentSlackBotToken(
          { apps, secrets: createPostgresSecretStore(db, deps.secretKey) },
          workspaceId,
          agentId,
        ),
      logger,
    }),
    connectUrl: slackConnectUrl(consoleOriginFrom(deps.environment)),
    logger,
    tellRequester: (task: TaskRequester, notice: SlackNotice) =>
      tellSlackRequester(
        { ...deps, agentName: (agentId) => agentNameOf(db, agentId) },
        task,
        notice,
      ),
  };
  const reads = wireTaskReads({
    db,
    apiUrl: deps.slackApiUrl ?? slackApiUrlFrom(deps.environment),
    ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
    appStore: apps,
    secrets: () => createPostgresSecretStore(db, deps.secretKey),
    logger,
    access: { authorization, channelMembers },
  });
  const tasks = {
    ...shared,
    threads: createThreadSessionRouter({
      links: shared.links,
      sessions,
      conversations: createPostgresConversationStore(db),
    }),
    store: createPostgresConversationTasks(db, deps.secretKey),
    repositoriesOf: agentRepositoriesOn(db, deps.catalog),
    ...reads,
    tellLinkInDm: linkToldInDm(createOutboxSlackNoticeSink(deps.outbox)),
  };
  const routes = {
    ...shared,
    ...reads,
    codeChannels: codeChannels.gate,
    store: createPostgresConversationRoutes(db, deps.secretKey),
  };
  return withWebTasks(
    {
      spawn: (turnId) => spawnConversationTask(tasks, turnId),
      route: (turnId) => routeConversationTurn(routes, turnId),
    },
    { ...tasks, db, secretKey: deps.secretKey },
  );
}
