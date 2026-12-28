import type {
  ConversationHandoffTool,
  ConversationRuntimeTurn,
} from "@werft-ai/contracts";
import { findWorkTool } from "../extensions/index.ts";
import {
  type AgentWorkFinder,
  outsidersRead,
  type PrivateChannelReader,
  personViewer,
} from "../sessions/index.ts";
import type { SessionPlaceReaders } from "../sessions/ports/session-place-readers.ts";
import type {
  StoredWork,
  WorkPlace,
  WorkReadStore,
} from "../sessions/ports/work-store.ts";
import type {
  ConversationReadToolStore,
  ConversationToolTurn,
} from "./ports/conversation-read-tool-store.ts";
import { type SourceKey, sourceSetOf } from "./source-sets.ts";
import type { TurnPeople } from "./turn-people.ts";

/**
 * The turn with the tools the control host answers for every turn that may
 * say something of its own, before those it was queued with. One that
 * introduces the agent, or reads one channel for a run, does that and no more.
 */
export function withEveryTurnTools<
  Turn extends Pick<
    ConversationRuntimeTurn,
    "decision_tools" | "handoff_tools"
  >,
>(turn: Turn, tools: readonly ConversationHandoffTool[] = []): Turn {
  return tools.length === 0 ||
    turn.decision_tools?.some(
      (tool) => tool === "introduce" || tool === "report_channel",
    )
    ? turn
    : { ...turn, handoff_tools: [...tools, ...(turn.handoff_tools ?? [])] };
}

/**
 * `find_work` in a conversation's turn: in a channel, what everyone there and
 * each person the turn answers may see; in a DM, what the console shows its
 * person. Where someone from outside may read, only the thread's own task.
 */
export function conversationWorkTool(deps: {
  turns: Pick<
    ConversationReadToolStore,
    "threadTask" | "addDirectSources" | "markInternalRead"
  >;
  people: TurnPeople;
  finder: AgentWorkFinder;
  reads: Pick<WorkReadStore, "conversationAudiences" | "keepForTurn">;
  readers: SessionPlaceReaders;
  authorization: PrivateChannelReader;
}) {
  type Call = { turn: ConversationToolTurn };

  async function keepSources(
    { turnId }: ConversationToolTurn,
    keys: readonly SourceKey[],
  ): Promise<boolean> {
    return (
      keys.length === 0 || (await deps.turns.addDirectSources(turnId, keys, []))
    );
  }

  return findWorkTool<Call, WorkPlace, StoredWork>({
    finder: deps.finder,
    async placeOf({ turn }) {
      const { workspaceId, agentId, conversationId, place } = turn;
      const outsiders = { readers: "outsiders", here: null } as const;
      const member = await deps.people.doorOf(turn);
      if (member === "shut") return outsiders;
      const reach = await deps.people.reachOf(turn, member);
      if (reach === null) return outsiders;
      await deps.readers.settle({
        agentId,
        parentConversationId: conversationId,
      });
      const audiences = await deps.reads.conversationAudiences({
        workspaceId,
        agentId,
        conversationId,
      });
      if (outsidersRead(audiences)) {
        const task = await deps.turns.threadTask({ turn, ...reach });
        if (task === null) return outsiders;
        if (!(await keepSources(turn, task.titleSources))) return null;
        const { sessionId: id, title, status, ended } = task;
        return {
          readers: "outsiders",
          here: { id, title, status, open: !ended },
        };
      }
      const person = place.kind === "dm" ? place.personUserId : null;
      return {
        readers: "known",
        place: {
          workspaceId,
          agentId,
          audiences,
          viewers:
            person === null
              ? [
                  ...(reach.viewer === null ? [] : [reach.viewer]),
                  ...reach.askers,
                ]
              : [await personViewer(deps.authorization, workspaceId, person)],
          except: null,
          handsOnFrom: { conversationId, personUserId: person },
        },
      };
    },
    async keep({ turn }, _place, works) {
      const keys = works.flatMap(({ sources }) =>
        sources.flatMap((stored) => {
          const { direct, inherited } = sourceSetOf(stored);
          return [...direct, ...inherited];
        }),
      );
      return (
        (await deps.turns.markInternalRead(turn.turnId)) &&
        (await deps.reads.keepForTurn(turn.turnId, works)) &&
        (await keepSources(turn, keys))
      );
    },
  });
}
