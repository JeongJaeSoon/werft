import { type AgentRelease, judgmentInstructionsOf } from "@werft-ai/contracts";
import {
  createPostgresJudgmentBatchStore,
  createPostgresJudgmentContexts,
  createPostgresM1JudgmentStore,
  createPostgresSummaryFoldContexts,
  createPostgresSummaryFoldStore,
} from "@werft-ai/db";
import {
  type AgentStore,
  createM1Judge,
  createM1JudgmentRunner,
  createSummaryFolder,
  judgmentCallOf,
  type M1Release,
  type M1Speaker,
  type SessionCatalog,
  storedRuntimeRuns,
} from "@werft-ai/platform";
import { installedRuntimeKinds } from "../api/catalog-config.ts";
import { judgmentBufferDiskBytesFromEnv } from "../judgment-buffer-disk.ts";
import { wireConversationCallExecutor } from "./conversation-calls.ts";

type ExecutorDeps = Parameters<typeof wireConversationCallExecutor>[0];
type Deps = Omit<ExecutorDeps, "logger"> & {
  agents: Pick<AgentStore, "get">;
  catalog: Pick<SessionCatalog, "connections">;
  /** Makes the agent's unasked turn of a judgment that spoke. */
  speaker?: M1Speaker;
  /** The installation's slots, which conversation turns take from too. */
  slots: NonNullable<Parameters<typeof createM1JudgmentRunner>[0]["slots"]>;
  logger: ExecutorDeps["logger"] &
    Parameters<typeof createM1JudgmentRunner>[0]["logger"];
};

/**
 * The release as M1 calls it, with the instructions its snapshot holds. A
 * release without one (no repository, a failed read, made before snapshots)
 * is judged on the fixed rules alone. A release whose stored runtime no
 * installed engine runs (an older replica's Codex release) is unavailable,
 * whatever connection took its connection's id since.
 */
export function m1ReleaseOf(
  catalog: Pick<SessionCatalog, "connections">,
  release: Pick<
    AgentRelease,
    "id" | "connection_id" | "runtime_config_snapshot" | "instructions_snapshot"
  >,
  runtimeKinds: readonly string[],
): M1Release {
  if (!storedRuntimeRuns(release.runtime_config_snapshot, runtimeKinds)) {
    return { outcome: "unavailable", releaseId: release.id };
  }
  const call = judgmentCallOf(catalog, release);
  return call.outcome === "ready"
    ? {
        ...call,
        instructions:
          judgmentInstructionsOf(release.instructions_snapshot) ?? "",
      }
    : { outcome: "unavailable", releaseId: release.id };
}

/**
 * M1's judge over PostgreSQL: the buffer's batches and the replies of bound or
 * lately engaged threads, judged on the agent's active release and recorded;
 * one that spoke goes to `speaker`, which answers it once the agent's rollout
 * is on. A summary a batch's line takes past its cap is folded on the same
 * release's judgment model.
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
    const active = agent?.active_release ?? null;
    if (active === null) return { outcome: "no_active_release" };
    return m1ReleaseOf(deps.catalog, active, installedRuntimeKinds);
  }
  const judge = createM1Judge({
    gate,
    release,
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
    ...(deps.speaker === undefined ? {} : { speaker: deps.speaker }),
    slots: deps.slots,
    // Read at startup: a value not read stops the api.
    diskBytes: judgmentBufferDiskBytesFromEnv(process.env),
    logger: deps.logger,
  });
}
