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
  wouldAllow,
} from "../access-control/index.ts";
import type { ChannelMemberCheckable } from "./ports/channel-member-checkable.ts";
import type {
  ShadowDayAgent,
  ShadowDayExample,
  ShadowDayResultStore,
} from "./ports/shadow-day-result-store.ts";

const DAY_MS = 86_400_000;

// Read over this many of an agent's latest `speak` judgments to find the
// examples the reader may see; a private channel they are not in is passed.
const EXAMPLE_CANDIDATES = 20;

// The same right that changes whether the agent speaks first, so the result
// is shown to whoever may turn it off.
const MANAGE = "binding.manage";

/**
 * What a new agent's first day heard, for the admins who may turn its
 * speaking first off: counts, and a link to each of the latest messages it
 * would have answered. No message text is read or sent.
 */
export function createShadowDayResultService(deps: {
  authorization: AuthorizationPolicy;
  store: ShadowDayResultStore;
  members: Pick<ChannelMemberCheckable, "cachedMembership">;
}) {
  const { authorization, store, members } = deps;

  async function mayShow(
    workspaceId: string,
    agentId: string,
    userId: string,
    example: ShadowDayExample,
  ): Promise<boolean> {
    if (example.channelKind === "public_channel") return true;
    if (example.channelKind !== "private_channel") return false;
    const membership = await members
      .cachedMembership({
        workspaceId,
        agentId,
        channelId: example.channelId,
        userId,
      })
      .catch(() => "unconfirmed" as const);
    return membership === "member";
  }

  async function resultOf(
    workspaceId: string,
    userId: string,
    agent: ShadowDayAgent,
  ): Promise<ShadowDayResult> {
    const span = {
      workspaceId,
      agentId: agent.agentId,
      startedAt: agent.startedAt,
      endedAt: agent.endedAt,
    };
    const [tally, candidates] = await Promise.all([
      store.tally(span),
      store.examples({ ...span, limit: EXAMPLE_CANDIDATES }),
    ]);
    const examples: ShadowDayResult["examples"] = [];
    for (const example of candidates) {
      if (examples.length === SHADOW_DAY_RESULT_MAX_EXAMPLES) break;
      if (!(await mayShow(workspaceId, agent.agentId, userId, example))) {
        continue;
      }
      examples.push({
        channel_id: example.channelId,
        url: slackMessageUrl(example.channelId, example.ts),
        judged_at: example.judgedAt.toISOString(),
      });
    }
    return {
      agent_id: agent.agentId,
      name: agent.name,
      started_at: agent.startedAt.toISOString(),
      ended_at: agent.endedAt.toISOString(),
      judged: tally.judged,
      would_speak: tally.wouldSpeak,
      quiet: tally.judged - tally.wouldSpeak,
      examples,
    };
  }

  return {
    async list(caller: Caller): Promise<ShadowDayResults> {
      const person = consoleUserOf(caller);
      if (person === null) {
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
        items.push(await resultOf(workspaceId, person.id, agent));
      }
      return { items };
    },
  };
}

export type ShadowDayResultService = ReturnType<
  typeof createShadowDayResultService
>;
