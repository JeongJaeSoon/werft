import type {
  AgentIdentityStore,
  SurfaceBindingLookup,
} from "@werft-ai/platform";
import { agentForSlackEvent } from "./slack-decision.ts";

/**
 * Whether the pressed card's channel is one the bot was removed from, or
 * one Slack deleted.
 */
export const createChannelLeftFor =
  (deps: {
    agents: Pick<AgentIdentityStore, "resolveSlackEvent">;
    bindings: Pick<SurfaceBindingLookup, "findLiveSlackChannel">;
  }) =>
  async (
    agentId: string,
    app: { appId: string },
    input: { teamId: string; channelId: string },
  ): Promise<boolean> => {
    if (input.channelId.startsWith("D")) return false;
    const agent = await agentForSlackEvent(deps.agents, {
      appId: app.appId,
      teamId: input.teamId,
      agentId,
    });
    if (agent.status === "dropped") return false;
    const live = await deps.bindings.findLiveSlackChannel(
      agent.installationId,
      input.channelId,
    );
    return live?.status === "left" || live?.status === "gone";
  };

/** What `work` came to; "late" once `ms` have passed, whatever it comes to. */
export async function within<T>(
  ms: number,
  work: Promise<T>,
): Promise<T | "late"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work,
    new Promise<"late">((done) => {
      timer = setTimeout(() => done("late"), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}
