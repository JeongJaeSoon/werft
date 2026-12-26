import {
  createPostgresTopicHandoffWakes,
  type DueTopicReturns,
} from "@werft-ai/db";
import { type FollowUpStore, givingToolDefinitions } from "@werft-ai/platform";
import {
  createThreadWakes,
  type SlackWakeDeps,
  slackFollowUpPlaces,
  threadWakeDeps,
} from "./follow-up-wakes.ts";

type HandoffWakePassResult = {
  /** Turns queued with what came back, and what no turn is told of any more. */
  queued: number;
  given_up: number;
  /** Turns that decided nothing, whose words the next is told. */
  again: number;
  failed: number;
};

/**
 * The pass's step that brings what other agents wrote back to the threads
 * their work was handed on from: each wakes the agent there with one turn. It
 * runs in the Slack role, which may ask who is in the channel and who shares
 * it, before the outbox is drained.
 */
export function slackHandoffWakes(deps: SlackWakeDeps) {
  const store = createPostgresTopicHandoffWakes(deps.db);
  const placeOf = slackFollowUpPlaces(deps.db, deps);
  const tools = { handoff_tools: givingToolDefinitions() };

  async function wake(
    due: DueTopicReturns,
  ): Promise<"queued" | "given_up" | null> {
    let gaveUp = false;
    const wakes: Pick<FollowUpStore, "wakeAtomic"> = {
      async wakeAtomic({ block, asker, sharing, turn }) {
        const judged = await store.judge(due, { block, asker, sharing, turn });
        if (judged.outcome !== "given_up") return judged;
        gaveUp = true;
        return { outcome: "gone" };
      },
    };
    const woke = await createThreadWakes(threadWakeDeps(deps, wakes), tools)(
      due,
      {
        attempt: due.returns.try.attempt,
        dryRun: false,
        place: await placeOf(due),
        text: due.text,
      },
    );
    if (gaveUp) return "given_up";
    return woke.outcome === "queued" ? "queued" : null;
  }

  return async (options: {
    deadline: number;
  }): Promise<HandoffWakePassResult> => {
    // First, so that what a failed turn was told is due again in this pass.
    const result = { queued: 0, failed: 0, ...(await store.settleEnded()) };
    for (const due of await store.due()) {
      if (Date.now() >= options.deadline) return result;
      try {
        const did = await wake(due);
        if (did !== null) result[did] += 1;
      } catch (error) {
        result.failed += 1;
        deps.logger.warn("Handoff returns not brought to their thread", {
          conversation_id: due.returns.conversationId,
          error: error instanceof Error ? error.message : "error",
        });
      }
    }
    return result;
  };
}
