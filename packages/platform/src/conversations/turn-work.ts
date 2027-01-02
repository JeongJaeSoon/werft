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
  WORK_PAGE_SIZE,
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
import { sourcesOfWorks } from "./source-sets.ts";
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

/** Lists them as read by the turn; false for one that can read no more. */
const keepSources = async (
  turns: Pick<ConversationReadToolStore, "addDirectSources">,
  { turnId }: ConversationToolTurn,
  { keys, cut }: ReturnType<typeof sourcesOfWorks>,
): Promise<boolean> =>
  (keys.length === 0 && !cut) ||
  (await turns.addDirectSources(turnId, keys, [], cut));

/** `get_status` in a conversation's turn: of the agent and its thread's task. */
export function conversationStatusTool(
  deps: Omit<
    StatusToolDeps<{ turn: ConversationToolTurn; requestId: string }>,
    "askOf" | "keepRead" | "keepHeard"
  > &
    TurnReadersDeps & {
      reads: Pick<WorkReadStore, "openTo">;
      turns: Pick<
        ConversationReadToolStore,
        | "threadTask"
        | "addDirectSources"
        | "keepUpdatesTold"
        | "markInternalRead"
        | "markNotesRead"
      >;
    },
) {
  return statusTool<{ turn: ConversationToolTurn; requestId: string }>({
    ...deps,
    keepRead: ({ turn }, sources) =>
      keepSources(deps.turns, turn, sourcesOfWorks([{ sources }])),
    keepHeard: ({ turn }, from) =>
      deps.turns.keepUpdatesTold(turn.turnId, {
        sessionIds: from.flatMap((by) =>
          "sessionId" in by ? [by.sessionId] : [],
        ),
        turnIds: from.flatMap((by) => ("turnId" in by ? [by.turnId] : [])),
      }),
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

type TurnCall = { turn: ConversationToolTurn; requestId: string };
type TurnWorkDeps = TurnReadersDeps & {
  turns: Pick<
    ConversationReadToolStore,
    "threadTask" | "addDirectSources" | "markInternalRead" | "markNotesRead"
  >;
  finder: AgentWorkFinder;
  reads: Pick<WorkReadStore, "keepForTurn">;
  authorization: AuthorizationPolicy;
};

/**
 * What of the agent's work a conversation's turn is told: in a channel, what
 * everyone there and each person the turn answers may see; in a DM, what the
 * console shows its person. Where someone from outside may read, only the
 * thread's own task.
 */
const turnWork = (
  deps: TurnWorkDeps,
): Parameters<typeof findWorkTool<TurnCall, WorkPlace, StoredWork>>[0] => ({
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
      if (
        !(await keepSources(deps.turns, turn, {
          keys: task.titleSources,
          cut: false,
        }))
      ) {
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
    if (works.some(({ staysPrivate }) => staysPrivate)) {
      await deps.turns.markNotesRead(turn.turnId);
    }
    return (
      (await deps.turns.markInternalRead(turn.turnId)) &&
      (await deps.reads.keepForTurn(turn.turnId, works)) &&
      (await keepSources(deps.turns, turn, sourcesOfWorks(works)))
    );
  },
});

/** `find_work` in a conversation's turn. */
export const conversationWorkTool = (deps: TurnWorkDeps) =>
  findWorkTool(turnWork(deps));

/**
 * One work as `find_work` tells the turn of it, and kept as read by it. Null
 * for one the turn is not told of.
 */
export type WorkToldInTurn = (
  call: TurnCall,
  id: string,
) => Promise<
  Pick<StoredWork, "title" | "request" | "startedAt"> | "turn_over" | null
>;

export function workToldInTurn(deps: TurnWorkDeps): WorkToldInTurn {
  const { finder, placeOf, keep } = turnWork(deps);
  return async (call, id) => {
    const at = await placeOf(call);
    if (at === null) return "turn_over";
    if (at.readers === "outsiders") return null;
    const work = await finder.read(at.place, id);
    if (work === null) return null;
    return (await keep(call, at.place, [work])) ? work : "turn_over";
  };
}

/** What goes on of the work a turn is told of, one the turn has not read yet. */
export type WorkRunningInTurn = {
  /**
   * `here` is the thread's own task where the turn is told of no other work;
   * "turn_over" as above.
   */
  running(call: TurnCall): Promise<
    | {
        works: StoredWork[];
        here: { id: string; title: string | null } | null;
      }
    | "turn_over"
  >;
  /** Kept as read by the turn; false for one that can read no more. */
  keep(call: TurnCall, works: readonly StoredWork[]): Promise<boolean>;
};

export function workRunningInTurn(deps: TurnWorkDeps): WorkRunningInTurn {
  const { finder, placeOf, keep } = turnWork(deps);
  return {
    async running(call) {
      const at = await placeOf(call);
      if (at === null) return "turn_over";
      if (at.readers === "outsiders") return { works: [], here: at.here };
      const works: StoredWork[] = [];
      for (let after: string | null = null; ; ) {
        const found = await finder.search(
          { ...at.place, ownOnly: true },
          {
            words: [],
            from: null,
            to: null,
            states: ["in_progress", "waits_for_a_person"],
            routine: null,
            after,
            limit: WORK_PAGE_SIZE,
          },
        );
        works.push(...found.works);
        after = found.works.at(-1)?.cursor ?? null;
        if (!found.more || after === null) return { works, here: null };
      }
    },
    async keep(call, works) {
      const at = await placeOf(call);
      return (
        at !== null &&
        at.readers === "known" &&
        (await keep(call, at.place, works))
      );
    },
  };
}
