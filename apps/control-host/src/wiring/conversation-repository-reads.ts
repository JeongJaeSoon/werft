import type { ConversationRuntimeTurn } from "@werft-ai/contracts";
import {
  createPostgresConversationReadToolStore,
  createPostgresFollowUpStore,
  createPostgresTeamStore,
  type Database,
} from "@werft-ai/db";
import {
  channelSharingNow,
  createConversationReadTools,
  createConversationRepositoryReads,
  createFollowUpTool,
  createTopicSessionChecks,
} from "@werft-ai/platform";

type RepositoryReadDeps = Parameters<
  typeof createConversationRepositoryReads
>[0];
type ReadToolDeps = Parameters<typeof createConversationReadTools>[0];
type FollowUpToolDeps = Parameters<typeof createFollowUpTool>[0];

/**
 * An agent's repository reads for its own conversation turns: answered by
 * the read tools, and asked by the topic session checks what the turn's
 * agent may read now.
 */
export function wireConversationRepositoryReads(deps: RepositoryReadDeps) {
  const reads = createConversationRepositoryReads(deps);
  return {
    reads,
    readable: (turn: ConversationRuntimeTurn) =>
      reads.readable(turn.scope.workspace_id, turn.scope.agent_id),
  };
}

/**
 * A turn's read tools, answered here: the runtime holds no Slack token. The
 * agent's own turns read its repositories through the GitHub gate. Beside
 * them, what a topic's live session read, in this process's memory. The
 * stores the tools read are built here, on `db`.
 */
export function wireConversationReads(
  db: Database,
  deps: Omit<RepositoryReadDeps, "store"> &
    Omit<ReadToolDeps, "store" | "repositories" | "contexts"> & {
      contexts: ReadToolDeps["contexts"] &
        Parameters<typeof createTopicSessionChecks>[0]["contexts"];
    } & Pick<FollowUpToolDeps, "agents">,
) {
  const store = createPostgresConversationReadToolStore(db);
  const repositories = wireConversationRepositoryReads({ ...deps, store });
  return {
    store,
    // A person's call in a channel sets its thread's follow-up; a woken
    // turn's chain reads as quiet, so it sets none.
    followUpTool: createFollowUpTool({
      store,
      followUps: createPostgresFollowUpStore(db),
      sharingOf: channelSharingNow({
        store,
        sharing: deps.sharing,
        now: () => new Date(),
      }),
      agents: deps.agents,
      budgets: createPostgresTeamStore(db),
    }),
    topicSessionChecks: createTopicSessionChecks({
      contexts: deps.contexts,
      turns: store,
      repositoryReads: repositories.readable,
    }),
    readTools: createConversationReadTools({
      store,
      threads: deps.threads,
      door: deps.door,
      contexts: deps.contexts,
      events: deps.events,
      repositories: repositories.reads,
    }),
  };
}
