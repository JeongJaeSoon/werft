import {
  type AgentSummary,
  ANSWERABLE_PENDING_REQUESTS_MAX,
  type AuthorizationResource,
  type CountSessionsQuery,
  type CountSessionsResponse,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  refusedUnlessUndecided,
} from "../access-control/index.ts";
import type {
  OpenRequestRef,
  SessionFleetReader,
} from "./ports/session-fleet.ts";
import type { SessionViewer } from "./ports/session-share-store.ts";

/**
 * Whether `actor` may answer, as far as `reach` goes past this one call: what a
 * screen offers, so nothing is recorded.
 */
export function mayAnswerRequest(
  authorization: AuthorizationPolicy,
  actor: Caller,
  sessionId: string,
  requestId?: string,
  reach: Pick<AuthorizationResource, "lasting" | "lasting_account"> = {},
): Promise<boolean> {
  return authorization
    .authorize(
      {
        subject: actor.subject,
        action: "session.approve",
        resource: {
          kind: "session",
          id: sessionId,
          owner_scope: actor.ownerId,
          ...(requestId === undefined ? {} : { pending_request_id: requestId }),
          ...reach,
        },
        request_id: actor.requestId,
      },
      { record: false },
    )
    .then(
      (answer) => answer.outcome === "allow",
      (error: unknown) => refusedUnlessUndecided(error) ?? false,
    );
}

/**
 * Of the oldest ANSWERABLE_PENDING_REQUESTS_MAX of `refs`, those `actor` may
 * answer, each judged as its answer would be; `more` when `refs` had more.
 */
export async function answerableOf<Ref extends OpenRequestRef>(
  authorization: AuthorizationPolicy,
  actor: Caller,
  refs: readonly Ref[],
): Promise<{ answerable: Ref[]; more: boolean }> {
  const looked = refs.slice(0, ANSWERABLE_PENDING_REQUESTS_MAX);
  const each = await Promise.all(
    looked.map((ref) =>
      mayAnswerRequest(authorization, actor, ref.sessionId, ref.requestId),
    ),
  );
  return {
    answerable: looked.filter((_, index) => each[index] === true),
    more: refs.length > ANSWERABLE_PENDING_REQUESTS_MAX,
  };
}

/**
 * The open requests `fleet` reads that `actor` may answer: every one judged
 * at once by the approver table where the policy can, so none is left out
 * of a count; else the oldest alone, one by one, and `more` when there were
 * more.
 */
export async function answerableIn(
  authorization: AuthorizationPolicy,
  fleet: SessionFleetReader,
  actor: Caller,
  query: CountSessionsQuery,
  viewer: SessionViewer,
  agentIds?: readonly string[],
): Promise<{ answerable: OpenRequestRef[]; more: boolean }> {
  if (
    authorization.answerableAmong !== undefined &&
    actor.subject.surface.kind !== "slack"
  ) {
    const open = await fleet.openPlaces(actor.ownerId, query, viewer, agentIds);
    const judged = await authorization.answerableAmong(
      actor.subject,
      actor.ownerId,
      open.map((ref) => ref.place),
    );
    if (judged !== null) {
      return {
        answerable: open.filter((_, index) => judged[index] === true),
        more: false,
      };
    }
  }
  const refs = await fleet.openRequests(
    actor.ownerId,
    query,
    viewer,
    ANSWERABLE_PENDING_REQUESTS_MAX + 1,
    agentIds,
  );
  return answerableOf(authorization, actor, refs);
}

/** What GET /v1/sessions/counts adds for the fleet's header. */
export async function fleetCounts(
  authorization: AuthorizationPolicy,
  fleet: SessionFleetReader,
  actor: Caller,
  query: CountSessionsQuery,
  viewer: SessionViewer,
): Promise<
  Pick<CountSessionsResponse, "cost_usd" | "awaiting_me" | "awaiting_me_more">
> {
  const [{ answerable, more }, cost] = await Promise.all([
    answerableIn(authorization, fleet, actor, query, viewer),
    fleet.costOf(actor.ownerId, query, viewer),
  ]);
  return {
    ...(cost === null ? {} : { cost_usd: cost }),
    awaiting_me: answerable.length,
    awaiting_me_more: more,
  };
}

export type AgentFleetSummary = Pick<
  AgentSummary,
  | "cost_usd"
  | "current_task"
  | "awaiting_me_count"
  | "awaiting_me_more"
  | "session_count"
  | "background_count"
>;

/** What a fleet card adds to each of `agentIds`, keyed by agent id. */
export async function fleetSummaries(
  authorization: AuthorizationPolicy,
  fleet: SessionFleetReader,
  actor: Caller,
  agentIds: readonly string[],
  viewer: SessionViewer,
): Promise<Map<string, AgentFleetSummary>> {
  if (agentIds.length === 0) return new Map();
  // One read judges the page's agents together, so when it was cut short any
  // agent's count may be short, not only the one the cut fell in.
  const [reads, { answerable, more }] = await Promise.all([
    fleet.agentFleet(actor.ownerId, agentIds, viewer),
    answerableIn(authorization, fleet, actor, {}, viewer, agentIds),
  ]);
  const awaiting = new Map<string, number>();
  for (const { agentId } of answerable) {
    if (agentId !== null)
      awaiting.set(agentId, (awaiting.get(agentId) ?? 0) + 1);
  }
  return new Map(
    agentIds.map((id) => {
      const read = reads.get(id);
      const cost = read === undefined ? "0" : read.costUsd;
      return [
        id,
        {
          ...(cost === null ? {} : { cost_usd: cost }),
          current_task: read?.currentTask ?? null,
          session_count: read?.sessionCount ?? 0,
          background_count: read?.backgroundCount ?? 0,
          awaiting_me_count: awaiting.get(id) ?? 0,
          awaiting_me_more: more,
        },
      ];
    }),
  );
}

/** `summaries` with their fleet fields; as they are without `fleet`. */
export async function withFleet(
  authorization: AuthorizationPolicy,
  fleet: SessionFleetReader | undefined,
  actor: Caller,
  summaries: Map<string, AgentSummary>,
  viewer: SessionViewer,
): Promise<Map<string, AgentSummary>> {
  if (fleet === undefined) return summaries;
  const added = await fleetSummaries(
    authorization,
    fleet,
    actor,
    [...summaries.keys()],
    viewer,
  );
  return new Map(
    [...summaries].map(([id, summary]) => [
      id,
      { ...summary, ...added.get(id) },
    ]),
  );
}
