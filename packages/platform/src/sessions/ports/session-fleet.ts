import type {
  CountSessionsQuery,
  CountSessionsResponse,
} from "@werft-ai/contracts";
import type { RequestPlace, SessionViewer } from "./session-share-store.ts";

/** An open question or permission request, by where it was raised. */
export type OpenRequestRef = {
  sessionId: string;
  requestId: string;
  agentId: string | null;
};

/** What a fleet card adds to an agent from the sessions a viewer sees. */
export type AgentFleetRead = {
  /**
   * What the viewer is told of the cost of the FLEET_COST_DAYS window's
   * sessions, as a decimal string; null when it has sessions and they are told
   * nothing. Of a team's member, also what a session they do not see spent
   * while that team managed the agent.
   */
  costUsd: string | null;
  /** The newest session running or needing input; null when none is. */
  currentTask: { session_id: string; title: string | null } | null;
  /** Every session the viewer sees of the agent, whatever its status. */
  sessionCount: number;
  /** Those of them at rest whose last turn left work running. */
  backgroundCount: number;
};

/**
 * The fleet's reads across sessions. Every one reads only the sessions
 * `viewer` sees, by the predicate GET /v1/sessions lists with.
 */
export interface SessionFleetReader {
  /**
   * The requests a client can still answer in the sessions `query` counts,
   * oldest first, at most `limit`; with `agentIds`, only those agents'.
   */
  openRequests(
    ownerId: string,
    query: CountSessionsQuery,
    viewer: SessionViewer,
    limit: number,
    agentIds?: readonly string[],
  ): Promise<OpenRequestRef[]>;
  /**
   * Every request `openRequests` would list, without a limit, with where it
   * was asked: read from the open requests, so its cost follows how many
   * are open, not how many sessions there are.
   */
  openPlaces(
    ownerId: string,
    query: CountSessionsQuery,
    viewer: SessionViewer,
    agentIds?: readonly string[],
  ): Promise<(OpenRequestRef & { place: RequestPlace })[]>;
  /**
   * The cost of the sessions `query` counts created in the window, as
   * AgentFleetRead's `costUsd`.
   */
  costOf(
    ownerId: string,
    query: CountSessionsQuery,
    viewer: SessionViewer,
  ): Promise<string | null>;
  /**
   * The one read that is not the viewer's: per status, and per state with
   * `by=state`, the owner's sessions `viewer` does not see that `query` keeps,
   * counted as GET /v1/sessions/counts counts. Numbers only, for an owner;
   * never with a search, which would tell what their titles hold.
   */
  outOfViewCounts(
    ownerId: string,
    query: CountSessionsQuery,
    viewer: SessionViewer,
  ): Promise<{
    out_of_view: CountSessionsResponse["counts"];
    out_of_view_states?: CountSessionsResponse["out_of_view_states"];
  }>;
  /** Keyed by agent id; an agent with no session seen has a zero row. */
  agentFleet(
    ownerId: string,
    agentIds: readonly string[],
    viewer: SessionViewer,
  ): Promise<Map<string, AgentFleetRead>>;
}
