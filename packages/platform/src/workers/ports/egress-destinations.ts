import type {
  EgressDestinationId,
  EgressDestinationNetwork,
  EgressDestinationSource,
  EgressEntryMethod,
  EgressPresetId,
} from "@werft-ai/contracts";
import type { Principal } from "../../access-control/index.ts";
import type { InstallationHostsCause } from "../../extensions/index.ts";

export type EgressDestinationRecord = {
  id: EgressDestinationId;
  workspaceId: string;
  /** Null: the whole workspace. */
  agentId: string | null;
  host: string;
  port: number;
  kind: "allow" | "block";
  /** Null for a block. */
  network: EgressDestinationNetwork | null;
  source: EgressDestinationSource;
  /** Null: every method. */
  methods: EgressEntryMethod[] | null;
  /** None: every path. */
  pathPatterns: string[];
  createdBy: { userId: string; displayName: string } | null;
  createdAt: Date;
  /**
   * The UTC date the agent last reached this row's address, null when it never
   * did: a use counts for every row the name falls under, whichever let it
   * out. On the rows of one agent's list only, a block's aside.
   */
  lastUsedOn?: string | null;
};

/** The person changing the list, whose role the store reads again under lock. */
export type EgressDestinationChange = {
  principal: Principal;
  actorUserId: string;
  workspaceId: string;
};

export type EgressDestinationStore = {
  list(workspaceId: string): Promise<EgressDestinationRecord[]>;
  /**
   * The rows that apply to one agent: the whole workspace's and its own.
   * Null when it is no live agent of the workspace. `presentTeamOnly` tells
   * no use of before its managing team came to it.
   */
  listOfAgent(input: {
    workspaceId: string;
    agentId: string;
    presentTeamOnly?: boolean;
  }): Promise<EgressDestinationRecord[] | null>;
  /**
   * Adds the row with its receipt, or answers the row the workspace already
   * has for that scope, host:port, methods and path patterns, writing
   * nothing.
   */
  add(
    input: EgressDestinationChange & {
      id: EgressDestinationId;
      agentId: string | null;
      host: string;
      port: number;
      /** Left out: an allow. A block has no network, method or path. */
      kind?: "block";
      network: EgressDestinationNetwork | null;
      /** Left out: every method and every path. */
      methods?: EgressEntryMethod[] | null;
      pathPatterns?: string[];
      /** The address set the console brought the row in from: receipt only. */
      preset?: EgressPresetId;
      /** The receipt's id, for a caller that names it. */
      receiptId?: string;
    },
  ): Promise<
    | { outcome: "added"; record: EgressDestinationRecord }
    | { outcome: "existing"; record: EgressDestinationRecord }
    | { outcome: "actor_inactive" }
    | { outcome: "agent_not_found" }
    /** A package download host saved since the address was judged. */
    | { outcome: "packages_redirect_host" }
  >;
  remove(
    input: EgressDestinationChange & { id: EgressDestinationId },
  ): Promise<{ outcome: "removed" | "not_found" | "actor_inactive" }>;
  /** Every model connection's endpoint URL, enabled or not. */
  connectionEndpoints(): Promise<string[]>;
  /** Every repository's git URL that is not removed. */
  repositoryUrls(): Promise<string[]>;
};

/**
 * What a host:port resolves to, judged as a model endpoint is: every address
 * public, or every one private, or why it may not be added.
 */
export type EgressDestinationNetworkCheck = (url: string) => Promise<
  | { network: EgressDestinationNetwork }
  | {
      problem:
        | "address_not_allowed"
        | "unreachable"
        | "installation_hosts_unavailable"
        | "installation_hosts_pending";
      cause?: InstallationHostsCause;
    }
>;
