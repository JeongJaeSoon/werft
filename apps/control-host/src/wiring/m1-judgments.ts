import {
  type AgentRelease,
  type AgentVersion,
  judgmentInstructionsOf,
} from "@werft-ai/contracts";
import {
  createPostgresBoundReplyStore,
  createPostgresConversationCalls,
  createPostgresConversationTurnQueue,
  createPostgresJudgmentAnswers,
  createPostgresJudgmentBatchStore,
  createPostgresJudgmentContexts,
  createPostgresLinkedAccountStore,
  createPostgresM1JudgmentStore,
  createPostgresMentionTurnStatuses,
  createPostgresSlackAppStore,
  createPostgresSummaryFoldContexts,
  createPostgresSummaryFoldStore,
} from "@werft-ai/db";
import {
  type AgentStore,
  type BoundReplyStore,
  createConversationCalls,
  createM1Judge,
  createM1JudgmentRunner,
  createSummaryFolder,
  createUnsolicitedTurnSpeaker,
  judgmentCallOf,
  judgmentInstructions,
  type M1Release,
  type NamedAccount,
  type SessionCatalog,
  storedRuntimeRuns,
} from "@werft-ai/platform";
import { installedRuntimeKinds } from "../api/catalog-config.ts";
import { createUnsolicitedConversationTurns } from "../api/conversation-runtime.ts";
import { judgmentBufferDiskBytesFromEnv } from "../judgment-buffer-disk.ts";
import {
  agentSlackBotToken,
  slackNamedAccount,
  slackQuestionBefore,
} from "./chat-slack.ts";
import { wireConversationCallExecutor } from "./conversation-calls.ts";
import { slackOpenQuestions } from "./open-questions.ts";
import {
  type SlackProposalStartDeps,
  slackReplyProposalStarter,
} from "./slack-proposal-start.ts";

type ExecutorDeps = Parameters<typeof wireConversationCallExecutor>[0];
type Deps = Omit<ExecutorDeps, "logger"> & {
  agents: Parameters<typeof createUnsolicitedConversationTurns>[0]["agents"] &
    Pick<AgentStore, "get">;
  catalog: Parameters<typeof createUnsolicitedConversationTurns>[0]["catalog"] &
    Pick<SessionCatalog, "connections"> &
    SlackProposalStartDeps["catalog"];
  /** The key the turn queue seals what it holds with. */
  secretKey: Parameters<typeof createPostgresConversationTurnQueue>[1];
  /** What a reply read as starting its thread's proposal starts it with. */
  proposals: Omit<
    SlackProposalStartDeps,
    "db" | "links" | "logger" | "catalog"
  >;
  wakeup: Parameters<typeof createM1JudgmentRunner>[0]["wakeup"];
  logger: ExecutorDeps["logger"] &
    Parameters<typeof createM1JudgmentRunner>[0]["logger"] &
    SlackProposalStartDeps["logger"];
};

/**
 * The release as M1 calls it, with the agent's `agents_md` and the
 * instructions its snapshot holds. A release with neither is judged on the
 * fixed rules alone. A release whose stored runtime no installed engine runs
 * (an older replica's Codex release) is unavailable, whatever connection took
 * its connection's id since.
 */
export function m1ReleaseOf(
  catalog: Pick<SessionCatalog, "connections">,
  release: Pick<
    AgentRelease,
    | "id"
    | "version_id"
    | "connection_id"
    | "runtime_config_snapshot"
    | "instructions_snapshot"
  >,
  /** The agent's versions: the release's own holds its `agents_md`. */
  versions: readonly Pick<AgentVersion, "id" | "card">[],
  runtimeKinds: readonly string[],
): M1Release {
  if (!storedRuntimeRuns(release.runtime_config_snapshot, runtimeKinds)) {
    return { outcome: "unavailable", releaseId: release.id };
  }
  const call = judgmentCallOf(catalog, release);
  return call.outcome === "ready"
    ? {
        ...call,
        instructions: judgmentInstructions(
          versions.find(({ id }) => id === release.version_id)?.card
            .agents_md ?? "",
          judgmentInstructionsOf(release.instructions_snapshot) ?? "",
        ),
      }
    : { outcome: "unavailable", releaseId: release.id };
}

/** How many accounts' kinds are kept before they are asked anew. */
const ACCOUNTS_KEPT = 10_000;
/** How long a bot's kind is kept: its app may be deleted, or come back. */
const BOT_KEPT_MS = 10 * 60_000;

/**
 * Whom an agent's Slack team has, for its judgments: `accountOf` and
 * `questionBefore` ask Slack with the agent's token, and say null when it
 * does not answer. A person stays one, a bot is asked of again in a while,
 * and a refusal is not kept.
 */
export function createTeamBots(deps: {
  allowedBots(
    workspaceId: string,
    agentId: string,
  ): Promise<{
    install?: { teamId: string; botUserId: string } | null | undefined;
    werftBotUserIds: readonly string[];
  } | null>;
  token(workspaceId: string, agentId: string): Promise<string | null>;
  slack: Parameters<typeof slackNamedAccount>[0] &
    Parameters<typeof slackQuestionBefore>[0];
  ownPosts: BoundReplyStore["ownPosts"];
  logger: { warn(message: string, fields: Record<string, unknown>): void };
  now?: () => number;
}): Parameters<typeof createM1Judge>[0]["bots"] {
  const now = deps.now ?? Date.now;
  const accounts = new Map<string, { kind: NamedAccount; till: number }>();
  return async ({ workspaceId, agentId, teamId, channelId, threadTs }) => {
    const facts = await deps.allowedBots(workspaceId, agentId);
    const install = facts?.install;
    const own = install?.teamId === teamId ? install.botUserId : null;
    const asked = async <T>(
      ask: (token: string) => Promise<T>,
    ): Promise<T | null> => {
      try {
        const token = await deps.token(workspaceId, agentId);
        return token === null ? null : await ask(token);
      } catch (error) {
        deps.logger.warn("Slack not read for whom a post names", {
          agent_id: agentId,
          error: error instanceof Error ? error.name : "error",
        });
        return null;
      }
    };
    return {
      own: own === null ? [] : [own],
      known: facts?.werftBotUserIds ?? [],
      async accountOf(slackUserId) {
        const key = `${teamId}:${slackUserId}`;
        const kept = accounts.get(key);
        if (kept !== undefined && now() < kept.till) return kept.kind;
        const kind = await asked((token) =>
          slackNamedAccount(deps.slack, token, slackUserId),
        );
        if (kind === null) return null;
        if (accounts.size >= ACCOUNTS_KEPT) accounts.clear();
        accounts.set(key, {
          kind,
          till:
            kind === "person" ? Number.POSITIVE_INFINITY : now() + BOT_KEPT_MS,
        });
        return kind;
      },
      questionBefore: async (ts) =>
        threadTs === undefined || own === null
          ? null
          : asked((token) =>
              slackQuestionBefore(
                deps.slack,
                token,
                { channelId, threadTs, ts },
                {
                  botUserId: own,
                  sent: (tss) =>
                    deps.ownPosts({ workspaceId, agentId, channelId }, tss),
                },
              ),
            ),
    };
  };
}

/**
 * M1's judge over PostgreSQL: the buffer's batches and the replies of bound or
 * lately engaged threads, judged on the agent's active release and recorded;
 * one that spoke is answered by the agent's own turn once its rollout is on,
 * and one read as starting its thread's proposal starts it.
 * A summary a batch's line takes past its cap is folded on the same release's
 * judgment model.
 */
/** The active release of an agent as it is now, as M1 calls it. */
export const activeM1Release =
  (deps: {
    agents: Pick<AgentStore, "get">;
    catalog: Pick<SessionCatalog, "connections">;
  }) =>
  async (subject: {
    workspaceId: string;
    agentId: string;
  }): Promise<M1Release> => {
    const agent = await deps.agents.get(subject.workspaceId, subject.agentId);
    if (!agent?.active_settings) return { outcome: "no_active_release" };
    return m1ReleaseOf(
      deps.catalog,
      agent.active_settings,
      agent.versions,
      installedRuntimeKinds,
    );
  };

/**
 * Starts M1, which judges unmentioned Slack posts, and answers what to close
 * at a stop. Without an egress URL nothing starts, and the posts wait for the
 * disk's floor.
 */
export function startM1Judgments(
  deps: Omit<Deps, "egressUrl"> & { egressUrl: string | null },
) {
  const { egressUrl } = deps;
  if (egressUrl === null) return [];
  const runner = wireM1JudgmentRunner({ ...deps, egressUrl }).start();
  return [{ name: "m1-judgments", close: () => runner.stop() }];
}

function wireM1JudgmentRunner(deps: Deps) {
  const store = createPostgresM1JudgmentStore(deps.db);
  const executor = wireConversationCallExecutor(deps);
  const gate = (subject: Parameters<typeof store.gateOpen>[0]) =>
    store.gateOpen(subject);
  const release = activeM1Release(deps);
  const apps = createPostgresSlackAppStore(deps.db, deps.secretKey);
  const judge = createM1Judge({
    gate,
    release,
    bots: createTeamBots({
      allowedBots: (workspaceId, agentId) =>
        apps.getAllowedBots(workspaceId, agentId),
      token: (workspaceId, agentId) =>
        agentSlackBotToken(
          { apps, secrets: deps.proposals.secrets() },
          workspaceId,
          agentId,
        ),
      slack: deps.proposals.botApi,
      ownPosts: createPostgresBoundReplyStore(deps.db).ownPosts,
      logger: deps.logger,
    }),
    context: createPostgresJudgmentContexts(deps.db),
    executor,
  });
  return createM1JudgmentRunner({
    batches: createPostgresJudgmentBatchStore(deps.db),
    store,
    judge,
    folder: createSummaryFolder({
      gate,
      release,
      context: createPostgresSummaryFoldContexts(deps.db),
      store: createPostgresSummaryFoldStore(deps.db),
      executor,
    }),
    speaker: createUnsolicitedTurnSpeaker({
      start: createUnsolicitedConversationTurns({
        slackGrant: createPostgresSlackAppStore(deps.db, deps.secretKey)
          .findForAgent,
        calls: createConversationCalls({
          store: createPostgresConversationCalls(deps.db),
          catalog: deps.catalog,
        }),
        queue: createPostgresConversationTurnQueue(deps.db, deps.secretKey),
        statuses: createPostgresMentionTurnStatuses(deps.db),
        agents: deps.agents,
        catalog: deps.catalog,
        runtimeKinds: installedRuntimeKinds,
      }).start,
      answers: createPostgresJudgmentAnswers(deps.db),
      logger: deps.logger,
    }),
    proposals: slackReplyProposalStarter({
      ...deps.proposals,
      catalog: deps.catalog,
      db: deps.db,
      links: createPostgresLinkedAccountStore(deps.db),
      logger: deps.logger,
    }),
    questions: slackOpenQuestions({
      db: deps.db,
      secrets: deps.proposals.secrets,
      slack: deps.proposals.botApi,
    }),
    // Read at startup: a value not read stops the api.
    diskBytes: judgmentBufferDiskBytesFromEnv(process.env),
    wakeup: deps.wakeup,
    logger: deps.logger,
  });
}
