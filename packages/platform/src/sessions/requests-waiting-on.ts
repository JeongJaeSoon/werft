import {
  type AuthorizationPolicy,
  type Caller,
  requesterAt,
} from "../access-control/index.ts";
import type { PendingRequestStore } from "./ports/pending-requests.ts";
import { viewerFor } from "./session-viewer.ts";

export type RequestWaitingOn = Awaited<
  ReturnType<PendingRequestStore["listOpenAcross"]>
>[number];

/**
 * The open requests of one agent that wait on the caller themselves, oldest
 * first. Of those they may answer, the ones asked in a turn of theirs, a
 * question that `calls` them, and those whose asker cannot answer: no person
 * asked, or one no longer in the workspace. The rest of what an admin may
 * answer waits on somebody else.
 */
export function createRequestsWaitingOn(deps: {
  authorization: AuthorizationPolicy;
  store: Pick<PendingRequestStore, "openPlacesAcross" | "listOpenAcross">;
  /** Those of the people named who are no longer live members. */
  departed(workspaceId: string, userIds: readonly string[]): Promise<string[]>;
}) {
  const { authorization, store } = deps;
  return async (
    caller: Caller,
    asked: { agentId: string; calls(text: string): boolean },
  ): Promise<RequestWaitingOn[]> => {
    const me = caller.actor?.userId?.toLowerCase();
    if (me === undefined) return [];
    const open = (
      (await store.openPlacesAcross?.(caller.ownerId)) ?? []
    ).filter(
      ({ place }) =>
        place.agentId?.toLowerCase() === asked.agentId.toLowerCase(),
    );
    if (open.length === 0) return [];
    const judged = await authorization.answerableAmong?.(
      caller.subject,
      caller.ownerId,
      open.map(({ place }) => place),
    );
    const mine = open.filter((_, index) => judged?.[index] === true);
    if (mine.length === 0) return [];
    const askerOf = new Map(
      mine.map(({ requestId, place }) => [
        requestId,
        requesterAt(place)?.toLowerCase() ?? null,
      ]),
    );
    const others = [...new Set(askerOf.values())].filter(
      (asker) => asker !== null && asker !== me,
    ) as string[];
    const gone = new Set(
      others.length === 0 ? [] : await deps.departed(caller.ownerId, others),
    );
    const { viewer } = await viewerFor(authorization, caller);
    const listed = await store.listOpenAcross(
      caller.ownerId,
      viewer,
      mine.length,
      mine.map(({ requestId }) => requestId),
    );
    return listed.filter(({ request }) => {
      const asker = askerOf.get(request.request_id);
      return (
        asker === me ||
        asker === null ||
        (asker !== undefined && gone.has(asker)) ||
        (request.kind === "question" &&
          request.questions.some(({ prompt }) => asked.calls(prompt)))
      );
    });
  };
}
