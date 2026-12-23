import {
  SHADOW_DAY_RESULT_DAYS,
  SHADOW_DAY_RESULT_MAX_AGENTS,
  SHADOW_DAY_RESULT_MAX_EXAMPLES,
  type ShadowDayResult,
  type ShadowDayResults,
  slackMessageUrl,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  consoleSessionRequired,
  consoleUserOf,
  conversationViewerFor,
  wouldAllow,
} from "../access-control/index.ts";
import type {
  ShadowDayAgent,
  ShadowDayResultStore,
} from "./ports/shadow-day-result-store.ts";

const DAY_MS = 86_400_000;

// The same right that changes whether the agent speaks first, so the result
// is shown to whoever may turn it off.
const MANAGE = "binding.manage";

/**
 * What a new agent's first day heard, for the admins who may turn its
 * speaking first off: counts, and a link to each of the latest messages it
 * would have answered, of the conversations the reader may view. No message
 * text is read or sent.
 */
export function createShadowDayResultService(deps: {
  authorization: AuthorizationPolicy;
  store: ShadowDayResultStore;
}) {
  const { authorization, store } = deps;

  async function resultOf(
    caller: Caller,
    agent: ShadowDayAgent,
  ): Promise<ShadowDayResult> {
    const span = {
      workspaceId: caller.ownerId,
      agentId: agent.agentId,
      startedAt: agent.startedAt,
      endedAt: agent.endedAt,
      viewer: await conversationViewerFor(authorization, caller, [
        agent.agentId,
      ]),
    };
    const [tally, examples] = await Promise.all([
      store.tally(span),
      store.examples({ ...span, limit: SHADOW_DAY_RESULT_MAX_EXAMPLES }),
    ]);
    return {
      agent_id: agent.agentId,
      name: agent.name,
      started_at: agent.startedAt.toISOString(),
      ended_at: agent.endedAt.toISOString(),
      judged: tally.judged,
      would_speak: tally.wouldSpeak,
      quiet: tally.judged - tally.wouldSpeak,
      examples: examples.map((example) => ({
        channel_id: example.channelId,
        url: slackMessageUrl(example.channelId, example.ts),
        judged_at: example.judgedAt.toISOString(),
      })),
    };
  }

  return {
    async list(caller: Caller): Promise<ShadowDayResults> {
      if (consoleUserOf(caller) === null) {
        throw consoleSessionRequired(
          "A new agent's first day is read from a signed-in console session, not with an API key",
        );
      }
      const workspaceId = caller.ownerId;
      const now = await store.now();
      const items: ShadowDayResult[] = [];
      for (const agent of await store.agents({
        workspaceId,
        now,
        withinMs: SHADOW_DAY_RESULT_DAYS * DAY_MS,
      })) {
        if (items.length === SHADOW_DAY_RESULT_MAX_AGENTS) break;
        if (
          !(await wouldAllow(authorization, caller, MANAGE, {
            kind: "agent",
            id: agent.agentId,
          }))
        ) {
          continue;
        }
        items.push(await resultOf(caller, agent));
      }
      return { items };
    },
  };
}

export type ShadowDayResultService = ReturnType<
  typeof createShadowDayResultService
>;
