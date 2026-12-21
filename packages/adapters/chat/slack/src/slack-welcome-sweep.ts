import type { WelcomeDueStore, WelcomeOutcome } from "@werft-ai/platform";
import type { SlackInboxLogger } from "./slack-inbox.ts";

export type WelcomeSweep = {
  sent: number;
  waiting: number;
  next: string | null;
};

// Rounds of waiting for the channel's members and the install's people to be
// read, and asking again: the members first, then the people they name.
const SETTLE_ROUNDS = 2;

/**
 * The welcome's retry: the agents whose home is joined and has heard nothing
 * are asked again, a page at a time, so a welcome the API or an event could not
 * decide (`deferred`), or one held back for guests that could not be told yet,
 * goes out within one pass of the channel being ready. A channel with a guest
 * or someone of another organization stays unheard and is asked again once
 * `retryAfterMs` has gone by, so it hears once they have left.
 */
export function createSlackWelcomeSweep(deps: {
  store: WelcomeDueStore;
  welcome: {
    welcome(
      workspaceId: string,
      agentId: string,
      options: { ask: boolean },
    ): Promise<WelcomeOutcome>;
  };
  /** Settles once the reads the guest check began in the background are done. */
  settle(): Promise<void>;
  logger: Pick<SlackInboxLogger, "info" | "warn">;
  /** When each agent left waiting may be asked again, kept across passes. */
  retryAt: Map<string, number>;
  now?: () => number;
  retryAfterMs?: number;
}) {
  const now = deps.now ?? Date.now;
  const retryAfterMs = deps.retryAfterMs ?? 60_000;
  const { retryAt } = deps;

  const ask = async (target: { workspaceId: string; agentId: string }) => {
    try {
      return await deps.welcome.welcome(target.workspaceId, target.agentId, {
        ask: false,
      });
    } catch (error) {
      deps.logger.warn("Deployment welcome sweep failed", {
        agent_id: target.agentId,
        error: error instanceof Error ? error.message : "error",
      });
      return null;
    }
  };

  return {
    /**
     * One page of the agents that may owe a welcome after `after`. `next` is
     * where the following sweep starts: null after the last page.
     */
    async sweep(options: {
      limit: number;
      after: string | null;
    }): Promise<WelcomeSweep> {
      const page = await deps.store.due(options.limit, options.after);
      const result: WelcomeSweep = {
        sent: 0,
        waiting: 0,
        next:
          page.length < options.limit ? null : (page.at(-1)?.agentId ?? null),
      };
      let undecided = page.filter(
        (target) => (retryAt.get(target.agentId) ?? 0) <= now(),
      );
      for (let round = 0; undecided.length > 0; round += 1) {
        const unknown: typeof undecided = [];
        for (const target of undecided) {
          const outcome = await ask(target);
          if (outcome?.status === "guests_unknown" && round < SETTLE_ROUNDS) {
            unknown.push(target);
            continue;
          }
          if (outcome?.status === "enqueued") {
            retryAt.delete(target.agentId);
            result.sent += 1;
            continue;
          }
          // Whatever kept it from going, asking Slack's side again before
          // `retryAfterMs` has passed would only repeat it.
          retryAt.set(target.agentId, now() + retryAfterMs);
          result.waiting += 1;
        }
        if (unknown.length > 0) await deps.settle();
        undecided = unknown;
      }
      return result;
    },
  };
}

export type SlackWelcomeSweep = ReturnType<typeof createSlackWelcomeSweep>;
