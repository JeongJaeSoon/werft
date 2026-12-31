import type { SessionViewer } from "../sessions/ports/session-share-store.ts";
import {
  type PlaceMembers,
  type PlacePerson,
  personInPlace,
} from "../surface/ports/person-in-place.ts";
import type {
  ConversationReadToolStore,
  ConversationToolTurn,
} from "./ports/conversation-read-tool-store.ts";

/** The person a turn is for; null when none is behind it. */
function personOf(turn: ConversationToolTurn): PlacePerson | null {
  const { kind, id } = turn.requester;
  if (kind === "user") return { kind, id };
  return kind === "slack_user"
    ? { kind, id, installationId: turn.installationId }
    : null;
}

/** Whom a task told in a turn is seen by: its person or none, and each asker. */
export type TaskReach = {
  viewer: SessionViewer | null;
  askers: readonly SessionViewer[];
};

/** Whether a turn's person is in its private channel; null when none is asked. */
export type TurnDoor = "member" | null | "shut";

/** Whom a turn answers, by whether each may be where it answers now. */
export function createTurnPeople(deps: {
  store: Pick<ConversationReadToolStore, "askersOf">;
  /** Whether a turn's requester is in its private channel now. */
  door: PlaceMembers;
}) {
  // Who a turn's task reads are for: its person, or none.
  function viewerOf(
    turn: ConversationToolTurn,
    member: TurnDoor,
  ): SessionViewer | null {
    return turn.requester.kind === "user"
      ? {
          userId: turn.requester.id,
          apiKeyId: null,
          // The turn is the person's use of this agent, judged as it began.
          agentIds: [turn.agentId],
          privateChannels: member === "member" ? [turn.conversationId] : [],
        }
      : null;
  }

  return {
    viewerOf,

    // The private channel door, apart from the conversation's own scope: what
    // cannot be confirmed keeps it shut.
    async doorOf(turn: ConversationToolTurn): Promise<TurnDoor> {
      const person = personOf(turn);
      // No person: the turn reads in its own channel only. A DM's conversation
      // is its person's already, and a team's talk was judged as it began.
      if (person === null || turn.place.kind !== "channel") return null;
      const { workspaceId, agentId, place } = turn;
      const answer = await personInPlace(deps.door, {
        workspaceId,
        agentId,
        place,
        person,
      });
      if (answer === "open") return null;
      return answer === "member" ? "member" : "shut";
    },

    // Who the tasks told in a turn are for: its person, or none, and everyone
    // else whose words it answers. Null when one of them may see no task, or
    // that cannot be told now.
    async reachOf(
      turn: ConversationToolTurn,
      member: TurnDoor,
    ): Promise<TaskReach | null> {
      const viewer = viewerOf(turn, member);
      const { workspaceId, agentId, place } = turn;
      try {
        const asked = await deps.store.askersOf(turn);
        if (asked.kind === "others") return null;
        const askers: SessionViewer[] = [];
        for (const id of asked.kind === "none" ? [] : asked.userIds) {
          // What is said in a team's talk answers its writer alone.
          if (place.kind === "team") return null;
          const there = await personInPlace(deps.door, {
            workspaceId,
            agentId,
            place,
            person: { kind: "user", id },
          });
          if (there !== "open" && there !== "member") return null;
          askers.push({
            userId: id,
            apiKeyId: null,
            agentIds: [agentId],
            privateChannels: there === "member" ? [turn.conversationId] : [],
          });
        }
        return { viewer, askers };
      } catch {
        return null;
      }
    },
  };
}
export type TurnPeople = ReturnType<typeof createTurnPeople>;
