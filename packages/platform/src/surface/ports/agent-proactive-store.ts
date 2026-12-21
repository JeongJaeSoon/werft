import type { WorkspaceRole } from "@werft-ai/contracts";
import type { Principal } from "../../access-control/index.ts";
import type { ProactiveState } from "../proactive.ts";

type Place = { workspaceId: string; agentId: string };

/** Where an agent's speaking first stands, with what a screen asks about it. */
export type AgentProactiveRecord = {
  state: ProactiveState;
  /**
   * A person set the conversation switch to `off` or `shadow`, so turning
   * speaking first on raises it to `on`.
   */
  switchesMentionPath: boolean;
  /** Some conversation runtime has reported to this install. */
  runtimeReported: boolean;
};

export type SetAgentProactiveResult =
  | { outcome: "saved"; record: AgentProactiveRecord }
  /** Turning on would raise a switch no runtime has ever answered for. */
  | {
      outcome: "runtime_missing" | "not_found" | "actor_inactive" | "outranked";
    };

export interface AgentProactiveStore {
  /** The live agent's record, or null for none. */
  read(place: Place): Promise<AgentProactiveRecord | null>;
  /**
   * Under the agent row's lock, with the acting person's right read again.
   * A change writes one `set_agent_proactive` receipt in the same
   * transaction; setting the state it already holds writes nothing. Turning
   * off empties the agent's judgment buffer. Turning on an agent whose
   * conversation switch a person set to `off` or `shadow` raises it to `on`
   * in the same transaction, with its own receipt.
   */
  set(
    input: Place & {
      enabled: boolean;
      /** The signed-in person making the change. */
      userId: string;
      principal: Principal;
      managerRoles: readonly WorkspaceRole[];
    },
  ): Promise<SetAgentProactiveResult>;
}
