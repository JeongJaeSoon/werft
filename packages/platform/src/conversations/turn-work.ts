import type {
  ConversationHandoffTool,
  ConversationRuntimeTurn,
} from "@werft-ai/contracts";
import type { AuthorizationPolicy } from "../access-control/index.ts";
import {
  addressReaderOf,
  findWorkTool,
  type StatusToolDeps,
  statusTool,
} from "../extensions/index.ts";
import {
  type AgentWorkFinder,
  aloneThere,
  assistantThere,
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

type TurnReach = NonNullable<Awaited<ReturnType<TurnPeople["reachOf"]>>>;

type TurnReadersDeps = {
  people: TurnPeople;
  reads: Pick<WorkReadStore, "conversationAudiences">;
  readers: SessionPlaceReaders;
};

/**
 * Who reads what a turn answers, as last heard, and whom it answers; null
 * where one of those may see no task, or that cannot be told now.
 */
async function turnReaders(
  { people, reads, readers }: TurnReadersDeps,
  turn: ConversationToolTurn,
) {
  const { workspaceId, agentId, conversationId } = turn;
  const member = await people.doorOf(turn);
  if (member === "shut") return null;
  const reach = await people.reachOf(turn, member);
  if (reach === null) return null;
  await readers.settle({ agentId, parentConversationId: conversationId });
  const audiences = await reads.conversationAudiences({
    workspaceId,
    agentId,
    conversationId,
  });
  return { reach, audiences };
}

/** Whom the turn answers, as the console would show each of them its work. */
async function turnViewers(
  authorization: PrivateChannelReader,
  { workspaceId, place }: ConversationToolTurn,
  { viewer, askers }: TurnReach,
) {
  return place.kind === "dm"
    ? [await personViewer(authorization, workspaceId, place.personUserId)]
    : [...(viewer === null ? [] : [viewer]), ...askers];
}

/** `aloneThere` of the people the turn answers. */
const aloneAsker = (
  audiences: Parameters<typeof aloneThere>[0],
  { viewer, askers }: TurnReach,
) =>
  aloneThere(
    audiences,
    [viewer, ...askers].flatMap((person) => person?.userId ?? []),
  );

/** Every source the stored sets list. */
const keysOf = (stored: readonly unknown[]): SourceKey[] =>
  stored.flatMap((one) => {
    const { direct, inherited } = sourceSetOf(one);
    return [...direct, ...inherited];
  });

/** Lists them as read by the turn; false for one that can read no more. */
const keepSources = async (
  turns: Pick<ConversationReadToolStore, "addDirectSources">,
  { turnId }: ConversationToolTurn,
  keys: readonly SourceKey[],
): Promise<boolean> =>
  keys.length === 0 || (await turns.addDirectSources(turnId, keys, []));

/** `get_status` in a conversation's turn: of the agent and its thread's task. */
export function conversationStatusTool(
  deps: Omit<
    StatusToolDeps<{ turn: ConversationToolTurn; requestId: string }>,
    "askOf" | "keepRead"
  > &
    TurnReadersDeps & {
      reads: Pick<WorkReadStore, "openTo">;
      turns: Pick<
        ConversationReadToolStore,
        "threadTask" | "addDirectSources" | "markInternalRead" | "markNotesRead"
      >;
    },
) {
  return statusTool<{ turn: ConversationToolTurn; requestId: string }>({
    ...deps,
    keepRead: ({ turn }, sources) =>
      keepSources(deps.turns, turn, keysOf(sources)),
    async askOf({ turn }) {
      const { workspaceId, agentId, topicId, turnId } = turn;
      const at = { workspaceId, agentId, topicId };
      const there = await turnReaders(deps, turn);
      if (there === null || outsidersRead(there.audiences)) {
        return {
          ...at,
          sessionId: null,
          alone: null,
          outsiders: true,
          opens: false,
        };
      }
      const { reach, audiences } = there;
      // A channel shared later hears no more of what is told to members alone.
      if (!(await deps.turns.markInternalRead(turnId))) return null;
      const task = await deps.turns.threadTask({ turn, ...reach });
      const ask = {
        ...at,
        sessionId: task?.sessionId ?? null,
        alone: aloneAsker(audiences, reach),
        ...assistantThere(audiences),
        outsiders: false,
        opens:
          task === null ||
          (await deps.reads.openTo(
            {
              workspaceId,
              agentId,
              audiences,
              viewers: await turnViewers(deps.authorization, turn, reach),
            },
            task.sessionId,
          )),
      };
      // A wait's note was written by a turn that may have held the DM's notes.
      if (
        turn.place.kind === "dm" &&
        (await deps.store.waits(ask)).some(({ note }) => note !== null)
      ) {
        await deps.turns.markNotesRead(turnId);
      }
      return ask;
    },
  });
}

/**
 * `find_work` in a conversation's turn: in a channel, what everyone there and
 * each person the turn answers may see; in a DM, what the console shows its
 * person. Where someone from outside may read, only the thread's own task.
 */
export function conversationWorkTool(
  deps: TurnReadersDeps & {
    turns: Pick<
      ConversationReadToolStore,
      "threadTask" | "addDirectSources" | "markInternalRead" | "markNotesRead"
    >;
    finder: AgentWorkFinder;
    reads: Pick<WorkReadStore, "keepForTurn">;
    authorization: AuthorizationPolicy;
  },
) {
  type Call = { turn: ConversationToolTurn; requestId: string };

  return findWorkTool<Call, WorkPlace, StoredWork>({
    finder: deps.finder,
    async placeOf({ turn, requestId }) {
      const { workspaceId, agentId, conversationId, place } = turn;
      const outsiders = { readers: "outsiders", here: null } as const;
      const there = await turnReaders(deps, turn);
      if (there === null) return outsiders;
      const { reach, audiences } = there;
      if (outsidersRead(audiences)) {
        const task = await deps.turns.threadTask({ turn, ...reach });
        if (task === null) return outsiders;
        if (!(await keepSources(deps.turns, turn, task.titleSources))) {
          return null;
        }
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
          viewers: await turnViewers(deps.authorization, turn, reach),
          except: null,
          handsOnFrom: { conversationId, personUserId: person },
          addressReader: await addressReaderOf(
            deps.authorization,
            { workspaceId, agentId },
            aloneAsker(audiences, reach),
            requestId,
          ),
        },
      };
    },
    async keep({ turn }, _place, works) {
      const keys = keysOf(works.flatMap(({ sources }) => sources));
      if (works.some(({ staysPrivate }) => staysPrivate)) {
        await deps.turns.markNotesRead(turn.turnId);
      }
      return (
        (await deps.turns.markInternalRead(turn.turnId)) &&
        (await deps.reads.keepForTurn(turn.turnId, works)) &&
        (await keepSources(deps.turns, turn, keys))
      );
    },
  });
}
