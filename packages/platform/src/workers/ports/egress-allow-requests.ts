import type {
  EgressAllowRequest,
  EgressAllowRequestScope,
  EgressDestinationId,
  EgressDestinationNetwork,
  EgressEntryMethod,
} from "@werft-ai/contracts";
import type { SessionViewer } from "../../sessions/ports/session-share-store.ts";
import type { EgressDestinationChange } from "./egress-destinations.ts";

/** One page of requests, the latest asked first. */
export type EgressAllowRequestPage = {
  items: EgressAllowRequest[];
  nextCursor: string | null;
};

/** Whose viewable sessions the turns of a request's asks are counted of. */
type ReadBy = { viewer: SessionViewer };

export type EgressAllowRequestStore = {
  /**
   * The session, of those the viewer may view, where the agent was refused
   * host:port in a turn that ran the person's own request; null for none, and
   * for anyone who is no member of the workspace.
   */
  refusedTurnAskedBy(
    input: ReadBy & {
      userId: string;
      workspaceId: string;
      agentId: string;
      address: { host: string; port: number };
    },
  ): Promise<string | null>;
  /**
   * The agent's ask for host:port, on the open request for that address or
   * a new one, with its receipt. Refused, writing nothing, when the agent is
   * no live agent of the workspace, when the person neither manages it nor
   * asked for a turn it was refused in (`refusedTurnAskedBy`), when an allowed
   * address of the workspace or that agent already covers host:port, or when
   * the agent has no recorded refusal of it; `presentTeamOnly` reads no
   * refusal of before its managing team came to it.
   */
  create(
    input: ReadBy & {
      principal: EgressDestinationChange["principal"];
      actorUserId: string;
      workspaceId: string;
      agentId: string;
      presentTeamOnly?: boolean;
      host: string;
      port: number;
      note: string | null;
    },
  ): Promise<
    | {
        outcome: "created" | "joined" | "already_requested";
        request: EgressAllowRequest;
      }
    | {
        outcome:
          | "agent_not_found"
          | "already_allowed"
          | "not_denied"
          | "address_blocked";
      }
  >;
  /**
   * The workspace's open requests, or its closed ones, and how many are
   * open. With `agentId`, the requests that agent asked, every state, and
   * only that agent's ask on each; null when it is no live agent.
   * `presentTeamOnly` leaves out those of before its managing team came to it.
   * The days of its refusals are those of `timeZone`; UTC's without it.
   */
  list(
    input: ReadBy & {
      timeZone?: string;
      workspaceId: string;
      state?: "open" | "closed";
      agentId?: string;
      presentTeamOnly?: boolean;
      cursor?: string;
      limit: number;
    },
  ): Promise<(EgressAllowRequestPage & { openCount: number }) | null>;
  /**
   * Allows an open request in one transaction: the allowed addresses (one
   * for the workspace, or one per agent that asked and is not archived), the
   * request closed and its receipt; any refusal leaves all of it as it was.
   * For the agents when every one that asked is archived:
   * requesters_archived, and the request stays open.
   */
  allow(
    input: EgressDestinationChange &
      ReadBy & {
        id: string;
        scope: EgressAllowRequestScope;
        network: EgressDestinationNetwork;
        /** Null: every method. */
        methods: EgressEntryMethod[] | null;
        newId: () => EgressDestinationId;
      },
  ): Promise<
    | { outcome: "allowed"; request: EgressAllowRequest }
    | {
        outcome:
          | "not_found"
          | "closed"
          | "actor_inactive"
          | "agent_not_found"
          | "packages_redirect_host"
          | "requesters_archived"
          /** An owner's block row shuts the address. */
          | "address_blocked";
      }
  >;
  /** Returns an open request with a reason, and its receipt. */
  return(
    input: EgressDestinationChange & ReadBy & { id: string; reason: string },
  ): Promise<
    | { outcome: "returned"; request: EgressAllowRequest }
    | { outcome: "not_found" | "closed" | "actor_inactive" }
  >;
  /** Returns every open request of the workspace with one reason. */
  returnOpen(
    input: EgressDestinationChange & { reason: string },
  ): Promise<
    { outcome: "returned"; returned: number } | { outcome: "actor_inactive" }
  >;
  /** The open request's host:port, for judging it before it is allowed. */
  openAddress(
    workspaceId: string,
    id: string,
  ): Promise<{ host: string; port: number } | "closed" | null>;
};
