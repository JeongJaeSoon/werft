import { CONVERSATION_WAIT_TOOL } from "@werft-ai/contracts/conversation-waits";
import { createPostgresThreadWaitWakes } from "@werft-ai/db";
import {
  type AgentRepositoriesOf,
  type DueThreadWait,
  type FollowUpStore,
  type ThreadWaitJudged,
  WAITS,
} from "@werft-ai/platform";
import {
  createThreadWakes,
  type SlackWakeDeps,
  slackFollowUpPlaces,
  threadWakeDeps,
} from "./follow-up-wakes.ts";

type ThreadWaitPassResult = {
  /** Turns queued; waits put back to waiting, held for a person, and ended. */
  queued: number;
  waiting: number;
  held: number;
  ended: number;
  failed: number;
};

/**
 * The pass's step that moves the waits armed in threads on: one whose thing
 * happened wakes the agent there, and one that may not go on is held or
 * ended, with what its thread is told. The API's pass read GitHub for them;
 * this one runs in the Slack role, which may ask who is in the channel and
 * who shares it, before the outbox is drained.
 */
export function slackThreadWaitWakes(
  deps: SlackWakeDeps & {
    repositoriesOf: AgentRepositoriesOf;
    waits?: typeof WAITS;
  },
) {
  const store = createPostgresThreadWaitWakes(deps.db);
  const placeOf = slackFollowUpPlaces(deps.db, deps);

  async function wake(
    due: DueThreadWait,
  ): Promise<keyof ThreadWaitPassResult | null> {
    const { workspaceId, agentId } = due.followUp;
    const repositories = await deps.repositoriesOf(workspaceId, agentId);
    const repositoryStands = repositories.some(
      ({ id }) => id === due.repositoryId,
    );
    const did: { as?: Extract<ThreadWaitJudged, { as: unknown }>["as"] } = {};
    const waits: Pick<FollowUpStore, "wakeAtomic"> = {
      async wakeAtomic({ block, asker, sharing, turn }) {
        const judged = await store.judge({
          workspaceId,
          block,
          asker,
          sharing,
          turn,
          waitId: due.waitId,
          repositoryStands,
        });
        if (judged.outcome !== "settled") return judged;
        did.as = judged.as;
        return { outcome: "gone" };
      },
    };
    const woke = await createThreadWakes(threadWakeDeps(deps, waits), {
      wait_tools: [CONVERSATION_WAIT_TOOL],
    })(due, {
      attempt: 1,
      dryRun: false,
      place: await placeOf(due),
      text: due.text,
    });
    return did.as ?? (woke.outcome === "queued" ? "queued" : null);
  }

  return async (options: {
    limit: number;
    deadline: number;
  }): Promise<ThreadWaitPassResult> => {
    const result = { queued: 0, waiting: 0, held: 0, ended: 0, failed: 0 };
    if ((deps.waits ?? WAITS) === "off") return result;
    let page = await store.due(options.limit);
    while (page.length > 0) {
      for (const due of page) {
        if (Date.now() >= options.deadline) return result;
        try {
          const did = await wake(due);
          if (did !== null) result[did] += 1;
        } catch (error) {
          result.failed += 1;
          deps.logger.warn("Thread wait not advanced", {
            wait_id: due.waitId,
            error: error instanceof Error ? error.message : "error",
          });
        }
      }
      if (page.length < options.limit) break;
      page = await store.due(options.limit, page.at(-1));
    }
    return result;
  };
}
