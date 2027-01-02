import type { AuthorizationSubject, ConversationId } from "@werft-ai/contracts";
import type { Caller, SessionServiceError } from "../access-control/index.ts";
import type { ConversationStore } from "../conversations/ports/conversation-store.ts";
import type { RoutineStore, TalkRoutineRecord } from "./ports/routine-store.ts";
import type { RoutineRunBlock } from "./routine-pass.ts";
import { agentRunBlock, type routineRunPlaces } from "./routine-run-place.ts";

// A routine whose runs go to an agent's talk with its team: each run is a
// session that opens as a new thread there. Slack has no part in it.

/** Where a run in a talk opens: the talk, and the agent's release now. */
export type TalkRunPlace = {
  conversationId: ConversationId;
  releaseId: string;
};

export type TalkRunPlaces = (
  routine: TalkRoutineRecord,
) => Promise<
  | { block: RoutineRunBlock; writerGone?: true }
  | { block: null; place: TalkRunPlace }
>;

/**
 * Reads why no run of the routine may open now, or where one opens: as
 * `routineRunPlaces` does of what it asks of any agent, with the talk in the
 * channel's place. The talk is its team's while that team manages the agent,
 * and the run opens there for who put the routine in it: `writerGone` says
 * they may write there no more, though it is open.
 */
export function talkRunPlaces(
  deps: Pick<
    Parameters<typeof routineRunPlaces>[0],
    "holdOf" | "agents" | "budgets" | "providerRefused"
  > & {
    talkStanding: RoutineStore["talkStanding"];
    conversations: Pick<ConversationStore, "findOrCreateConversation">;
  },
): TalkRunPlaces {
  return async (routine) => {
    const { workspaceId, agentId, talk } = routine;
    const hold = await deps.holdOf(routine.id);
    if (hold !== null) return { block: hold };
    const detail = await deps.agents.get(workspaceId, agentId);
    const release = detail?.active_settings ?? null;
    if (detail?.agent.status !== "active" || release === null) {
      return { block: "agent_stopped" };
    }
    if (detail.agent.without_manager) return { block: "no_agent_admin" };
    const standing = await deps.talkStanding(routine.id);
    if (standing === "closed") return { block: "place_unreachable" };
    // Made before anything else is asked: a run that does not open is told of
    // there.
    const { id } = await deps.conversations.findOrCreateConversation({
      kind: "team",
      workspaceId,
      agentId,
      managingTeamId: talk.teamId,
    });
    if (standing === "writer_gone") {
      return { block: "place_unreachable", writerGone: true };
    }
    const held = await agentRunBlock(deps, workspaceId, agentId, release);
    if (held !== null) return held;
    return {
      block: null,
      place: { conversationId: id, releaseId: release.id },
    };
  };
}

/** The caller its run asks as: the routine itself, for its agent, no person. */
export function talkRunCaller(
  routine: TalkRoutineRecord,
  requestId: string,
): Caller {
  const { id, workspaceId, agentId, instructions } = routine;
  const subject: AuthorizationSubject = {
    principal: {
      kind: "installation",
      id,
      owner_id: workspaceId,
      workspace_id: workspaceId,
      scopes: ["sessions:read", "sessions:write"],
    },
    surface: { kind: "web", agent_id: agentId, routine_id: id },
  };
  return {
    ownerId: workspaceId,
    actor: {
      principal: { kind: "installation", id },
      userId: null,
      workspaceId,
      apiKeyId: null,
      agentId,
      routineId: id,
      routineInstructions: instructions,
    },
    subject,
    requestId,
  };
}

/** The acceptance found the talk closed to the routine since it was asked. */
export const talkClosed = (error: SessionServiceError): boolean =>
  (error.details as { reason_code?: unknown } | null | undefined)
    ?.reason_code === "talk_closed";
