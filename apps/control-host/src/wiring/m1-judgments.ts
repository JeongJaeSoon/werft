import {
  type AgentRelease,
  type AgentVersion,
  judgmentInstructionsOf,
} from "@werft-ai/contracts";
import {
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
  createConversationCalls,
  createM1Judge,
  createM1JudgmentRunner,
  createSummaryFolder,
  createUnsolicitedTurnSpeaker,
  judgmentCallOf,
  judgmentInstructions,
  type M1Release,
  type SessionCatalog,
  storedRuntimeRuns,
} from "@werft-ai/platform";
import { installedRuntimeKinds } from "../api/catalog-config.ts";
import { createUnsolicitedConversationTurns } from "../api/conversation-runtime.ts";
import { judgmentBufferDiskBytesFromEnv } from "../judgment-buffer-disk.ts";
import { agentSlackBotToken } from "./chat-slack.ts";
import { wireConversationCallExecutor } from "./conversation-calls.ts";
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
const BOT_KINDS_KEPT = 10_000;

/**
 * M1's judge over PostgreSQL: the buffer's batches and the replies of bound or
 * lately engaged threads, judged on the agent's active release and recorded;
 * one that spoke is answered by the agent's own turn once its rollout is on,
 * and one read as starting its thread's proposal starts it.
 * A summary a batch's line takes past its cap is folded on the same release's
 * judgment model.
 */
export function wireM1JudgmentRunner(deps: Deps) {
  const store = createPostgresM1JudgmentStore(deps.db);
  const executor = wireConversationCallExecutor(deps);
  const gate = (subject: Parameters<typeof store.gateOpen>[0]) =>
    store.gateOpen(subject);
  async function release(subject: {
    workspaceId: string;
    agentId: string;
  }): Promise<M1Release> {
    const agent = await deps.agents.get(subject.workspaceId, subject.agentId);
    if (!agent?.active_release) return { outcome: "no_active_release" };
    return m1ReleaseOf(
      deps.catalog,
      agent.active_release,
      agent.versions,
      installedRuntimeKinds,
    );
  }
  const apps = createPostgresSlackAppStore(deps.db, deps.secretKey);
  // What Slack told of an account's kind, which never changes; a refusal is
  // not kept, and is asked again.
  const botKinds = new Map<string, boolean>();
  const judge = createM1Judge({
    gate,
    release,
    async bots({ workspaceId, agentId, teamId }) {
      const facts = await apps.getAllowedBots(workspaceId, agentId);
      const install = facts?.install;
      return {
        own: install?.teamId === teamId ? [install.botUserId] : [],
        known: facts?.werftBotUserIds ?? [],
        async isBot(slackUserId) {
          const key = `${teamId}:${slackUserId}`;
          const kept = botKinds.get(key);
          if (kept !== undefined) return kept;
          try {
            const token = await agentSlackBotToken(
              { apps, secrets: deps.proposals.secrets() },
              workspaceId,
              agentId,
            );
            if (token === null) return false;
            const user = await deps.proposals.botApi.userInfo(
              token,
              slackUserId,
            );
            if (botKinds.size >= BOT_KINDS_KEPT) botKinds.clear();
            botKinds.set(key, user.is_bot === true);
            return user.is_bot === true;
          } catch (error) {
            deps.logger.warn("Slack account named in a post not told apart", {
              agent_id: agentId,
              error: error instanceof Error ? error.name : "error",
            });
            return false;
          }
        },
      };
    },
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
    // Read at startup: a value not read stops the api.
    diskBytes: judgmentBufferDiskBytesFromEnv(process.env),
    logger: deps.logger,
  });
}
