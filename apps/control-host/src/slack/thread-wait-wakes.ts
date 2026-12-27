import type { WaitId } from "@werft-ai/contracts";
import { CONVERSATION_WAIT_TOOL } from "@werft-ai/contracts/conversation-waits";
import { createPostgresThreadWaitWakes } from "@werft-ai/db";
import {
  type AgentRepositoriesOf,
  type DueThreadWait,
  type FollowUpStore,
  type ThreadReplySeen,
  type ThreadWaitJudged,
  WAITS,
} from "@werft-ai/platform";
import type { SlackLinkedKinds } from "../wiring/chat-slack.ts";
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
    kinds: Pick<SlackLinkedKinds, "ask">;
    waits?: typeof WAITS;
  },
) {
  const store = createPostgresThreadWaitWakes(deps.db);
  const placeOf = slackFollowUpPlaces(deps.db, deps);

  async function wake(
    due: DueThreadWait,
  ): Promise<keyof ThreadWaitPassResult | null> {
    const { workspaceId, agentId } = due.followUp;
    const repositoryStands =
      due.repositoryId === null ||
      // An agent with no list to judge by has none it may use.
      ((await deps.repositoriesOf(workspaceId, agentId)) ?? []).some(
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
      // What GitHub said is what a connected tool found.
      place: await placeOf(due, due.repositoryId === null ? "call" : "tools"),
      text: due.text,
    });
    return did.as ?? (woke.outcome === "queued" ? "queued" : null);
  }

  /** The reply of its first person; one Slack cannot tell the kind of waits. */
  async function take(
    reply: ThreadReplySeen,
  ): Promise<keyof ThreadWaitPassResult | null> {
    const kind = reply.author.kind ?? (await deps.kinds.ask(reply.author));
    if (kind === "unconfirmed" || kind === "unreadable") return null;
    const took = await store.takeReply(reply, kind);
    return took === "already_a_turn" ? "ended" : null;
  }

  return async (options: {
    limit: number;
    deadline: number;
  }): Promise<ThreadWaitPassResult> => {
    const result = { queued: 0, waiting: 0, held: 0, ended: 0, failed: 0 };
    if ((deps.waits ?? WAITS) === "off") return result;
    async function each<T extends { waitId: WaitId }>(
      read: (limit: number, after?: T) => Promise<T[]>,
      advance: (one: T) => Promise<keyof ThreadWaitPassResult | null>,
    ): Promise<void> {
      let page = await read(options.limit);
      while (page.length > 0) {
        for (const one of page) {
          if (Date.now() >= options.deadline) return;
          try {
            const did = await advance(one);
            if (did !== null) result[did] += 1;
          } catch (error) {
            result.failed += 1;
            deps.logger.warn("Thread wait not advanced", {
              wait_id: one.waitId,
              error: error instanceof Error ? error.message : "error",
            });
          }
        }
        if (page.length < options.limit) return;
        page = await read(options.limit, page.at(-1));
      }
    }
    // Replies first, so one that came wakes the agent in this pass.
    await each(store.replies, take);
    await each(store.due, wake);
    return result;
  };
}
