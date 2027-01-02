import type { ScheduledWorkRefusal } from "@werft-ai/contracts";
import { agentError } from "@werft-ai/contracts/agent-error";
import type { Caller } from "../access-control/index.ts";
import {
  errorResult,
  jsonResult,
  type WerftMcpCall,
  type WerftMcpPart,
  type WerftMcpToolResult,
} from "../extensions/index.ts";
import { aloneThere, outsidersRead } from "../sessions/index.ts";
import type { SessionPlaceReaders } from "../sessions/ports/session-place-readers.ts";
import type { WorkReadStore } from "../sessions/ports/work-store.ts";
import { ONE_TIME_BY, ownWorkAnswer } from "./own-work-how-to.ts";
import { proposeRoutineTool } from "./propose-routine-definition.ts";
import type {
  RoutineCards,
  RoutineRequest,
  RoutineRequestRefusal,
} from "./routine-cards.ts";
import { scheduledWorkTool, TEAM_TALK } from "./scheduled-work-definition.ts";
import {
  CHANNEL_NOT_THERE,
  COVERS_READ_SO,
  cardUp,
  listZone,
  type NamedChannel,
  ROUTINES_READ_SO,
  type RoutinesCovered,
  routineChangesOf,
  routinePages,
  routineRefusalError,
  type ToldRoutine,
  toldChannelNames,
  toldRoutine,
} from "./told-routines.ts";

/** `Omit` of each member of a union, which keeps what tells them apart. */
type OmitOfEach<Union, Key extends PropertyKey> = Union extends unknown
  ? Omit<Union, Key>
  : never;

type Turn = NonNullable<Awaited<ReturnType<WorkReadStore["callingTurn"]>>>;
type Person = { workspaceId: string; agentId: string; userId: string };
type Offered = Awaited<ReturnType<RoutineCards["offer"]>>;

const refused = (reason: ScheduledWorkRefusal | RoutineRequestRefusal) =>
  errorResult(routineRefusalError(reason));

/**
 * An agent's routines in a session: told to those who read it, as a
 * conversation tells them, and made or changed by a card that a person
 * presses, whoever asked and whatever for. A session doing work it was handed
 * and a turn no person's own message started put up none.
 */
export function sessionRoutinesPart(deps: {
  cards: Pick<RoutineCards, "offer" | "makesInTalk">;
  reads: Pick<WorkReadStore, "callingTurn" | "tellOfRoutines">;
  readers: SessionPlaceReaders;
  /** The agent's routines that have not ended. */
  routinesOf(agent: {
    workspaceId: string;
    agentId: string;
  }): Promise<ToldRoutine[]>;
  /**
   * What the console lists for the person, by id. `unread`: whether they are
   * in one of the `privateChannels` could not be told.
   */
  shownTo(
    person: Person,
    privateChannels: readonly string[],
  ): Promise<{ ids: ReadonlySet<string>; unread: boolean }>;
  /** The Slack thread the session answers in; null for none in a channel. */
  threadOf(sessionId: string): Promise<{
    bindingId: string;
    channelId: string;
    threadTs: string;
  } | null>;
  /** The team whose talk with the agent is open now; null for none. */
  talkTeamOf(agent: {
    workspaceId: string;
    agentId: string;
  }): Promise<string | null>;
  /** Whether the session is a thread of that talk. */
  inTeamTalk(sessionId: string): Promise<boolean>;
  /** The channel's name for the person, or for anyone; null when not told. */
  channelName(
    person: Omit<Person, "userId"> & { userId: string | null },
    channelId: string,
  ): Promise<string | null>;
  /** Of the person, on whose clock the call's turn is read. */
  timeZoneOf(person: Person, call: WerftMcpCall): Promise<string | null>;
  /** The channel by the name a person gave, if it may be told as `channelName` has it. */
  channelNamed(
    person: Omit<Person, "userId"> & { userId: string | null },
    name: string,
  ): Promise<NamedChannel>;
  /** Whether the person has the assistant to ask instead. */
  hasAssistant(workspaceId: string, userId: string): Promise<boolean>;
  /** Whether the agent has a Slack app of its own to ask in. */
  hasSlackApp(workspaceId: string, agentId: string): Promise<boolean>;
  /** The person as the console judges them. */
  callerOf(workspaceId: string, userId: string, requestId: string): Caller;
  consoleOrigin: string | null;
  now?: () => Date;
}): WerftMcpPart {
  const now = deps.now ?? (() => new Date());

  /** What everyone who reads the session's answers may be told. */
  async function told({
    workspaceId,
    agentId,
    audiences,
    askers,
  }: Turn): Promise<{
    covers: RoutinesCovered;
    items: ToldRoutine[];
    unread: boolean;
  }> {
    const all = await deps.routinesOf({ workspaceId, agentId });
    const alone = aloneThere(audiences, askers);
    if (alone !== null) {
      const { ids, unread } = await deps.shownTo(
        { workspaceId, agentId, userId: alone },
        [
          ...new Set(
            all.flatMap(({ public: open, channelId }) =>
              open || channelId === null ? [] : [channelId],
            ),
          ),
        ],
      );
      return {
        covers: "all_the_asker_may_see",
        items: all.filter(
          (routine) =>
            ids.has(routine.id) || (routine.public && !routine.closedToGuests),
        ),
        unread,
      };
    }
    const [first, ...rest] = audiences;
    // One channel's session, whose own routines everyone in it sees.
    const here =
      rest.length === 0 && first?.kind === "channel" ? first.channelId : null;
    // Read by the managing team alone, who all read the talk it has.
    const team =
      audiences.length > 0 &&
      audiences.every(({ kind }) => kind === "managing_team");
    return {
      covers: "public_channels",
      // A guest may read there, or be let in later.
      items: all.filter(
        (routine) =>
          !routine.closedToGuests &&
          (routine.public ||
            (here !== null && routine.channelId === here) ||
            (team && routine.inTeamTalk)),
      ),
      unread: false,
    };
  }

  async function list(
    call: WerftMcpCall,
    turn: Turn,
    { covers, items, unread }: Awaited<ReturnType<typeof told>>,
  ): Promise<WerftMcpToolResult> {
    const { workspaceId, agentId, audiences, askers } = turn;
    const channels = items.map(({ channelId }) => channelId);
    const kept = await deps.reads.tellOfRoutines(call, {
      channels: channels.includes(null)
        ? null
        : [...new Set(channels.filter((channel) => channel !== null))],
      closed: items.flatMap(({ closedToGuests, id }) =>
        closedToGuests ? [id] : [],
      ),
    });
    if (!kept) return errorResult(agentError("TURN_OVER"));
    const agent = { workspaceId, agentId };
    const [asker] = askers;
    const [own, names] = await Promise.all([
      asker === undefined
        ? null
        : deps.timeZoneOf({ ...agent, userId: asker }, call),
      toldChannelNames(items, (channelId) =>
        deps.channelName(
          { ...agent, userId: aloneThere(audiences, askers) },
          channelId,
        ),
      ),
    ]);
    const zone = listZone(own, items[0]);
    return jsonResult({
      note: `${ROUTINES_READ_SO} ${COVERS_READ_SO}`,
      covers,
      time_zone: zone,
      ...routinePages(deps.consoleOrigin, agentId),
      ...(unread ? { may_be_missing: true } : {}),
      routines: items.map((routine) =>
        toldRoutine(routine, {
          zone,
          channel: names.get(routine.channelId) ?? null,
          now: now(),
        }),
      ),
    });
  }

  /** The card, for whichever of those whose messages are in the turn may do it. */
  async function offerFor(
    { workspaceId, askers, sequence }: Turn,
    call: WerftMcpCall,
    request: OmitOfEach<RoutineRequest, "place">,
  ): Promise<WerftMcpToolResult> {
    let why: RoutineRequestRefusal = "no_right";
    for (const [at, userId] of askers.entries()) {
      const offered: Offered = await deps.cards.offer(
        deps.callerOf(workspaceId, userId, call.requestId),
        {
          ...request,
          place: { sessionId: call.sessionId, turnSequence: sequence },
        },
      );
      if (offered.outcome === "shown") return jsonResult(cardUp(offered));
      if (at === 0) why = offered.reason;
    }
    return refused(why);
  }

  /** Whether one of those whose messages are in the turn may make one in the talk. */
  async function someMakesInTalk(
    { workspaceId, agentId, askers }: Turn,
    call: WerftMcpCall,
    times: Parameters<RoutineCards["makesInTalk"]>[3],
  ): Promise<boolean> {
    const talkTeamId = await deps.talkTeamOf({ workspaceId, agentId });
    for (const userId of askers) {
      const caller = deps.callerOf(workspaceId, userId, call.requestId);
      if (await deps.cards.makesInTalk(caller, agentId, talkTeamId, times)) {
        return true;
      }
    }
    return false;
  }

  /** The turn, where its people may have a routine made or changed at all. */
  async function turnThatMay(
    call: WerftMcpCall,
    changes: boolean,
  ): Promise<{ turn: Turn } | { refused: WerftMcpToolResult }> {
    await deps.readers.settle({ sessionId: call.sessionId });
    const turn = await deps.reads.callingTurn(call);
    if (turn === null) return { refused: errorResult(agentError("TURN_OVER")) };
    if (outsidersRead(turn.audiences)) {
      return { refused: refused("shared_channel") };
    }
    if (changes && turn.handed) {
      return { refused: errorResult(agentError("ROUTINE_HANDED")) };
    }
    if (changes && (!turn.spoken || turn.askers.length === 0)) {
      return { refused: errorResult(agentError("NO_PERSON_ASKED")) };
    }
    return { turn };
  }

  return {
    tools: [
      scheduledWorkTool<WerftMcpCall>("session", async (args, call) => {
        const may = await turnThatMay(call, args.action !== "list");
        if ("refused" in may) return may.refused;
        const { turn } = may;
        const shown = await told(turn);
        if (args.action === "list") return list(call, turn, shown);
        const id = args.id.toLowerCase();
        // What is not told is not said to be there either.
        if (!shown.items.some((routine) => routine.id === id)) {
          return refused("not_found");
        }
        return offerFor(turn, call, {
          routineId: id,
          ...routineChangesOf(args, await deps.talkTeamOf(turn)),
        });
      }),
      proposeRoutineTool<WerftMcpCall>(async (args, call) => {
        const may = await turnThatMay(call, true);
        if ("refused" in may) return may.refused;
        const { turn } = may;
        const { workspaceId, agentId, audiences, askers } = turn;
        const [asker = ""] = askers;
        const own = await deps.timeZoneOf(
          { workspaceId, agentId, userId: asker },
          call,
        );
        const thread = await deps.threadOf(call.sessionId);
        const { name, instructions, schedule, results_in } = args;
        const talkTeamId =
          args.channel === undefined &&
          (results_in === TEAM_TALK ||
            (thread === null && (await deps.inTeamTalk(call.sessionId))))
            ? await deps.talkTeamOf(turn)
            : null;
        if (
          args.channel === undefined &&
          thread === null &&
          talkTeamId === null
        ) {
          if (schedule.kind === "once") return jsonResult(ONE_TIME_BY.session);
          const alone = aloneThere(audiences, askers);
          const hasApp = await deps.hasSlackApp(workspaceId, agentId);
          const told = ownWorkAnswer(
            { ...args, schedule },
            {
              timeZone: own,
              assistant:
                alone === null
                  ? null
                  : await deps.hasAssistant(workspaceId, alone),
              hasApp,
              teamTalk:
                !hasApp &&
                (await someMakesInTalk(turn, call, {
                  schedule,
                  timeZone: args.time_zone ?? own ?? "UTC",
                })),
            },
            now(),
          );
          return told === null
            ? errorResult(agentError("SCHEDULE_UNCLEAR"))
            : jsonResult(told);
        }
        const timeZone = args.time_zone ?? own;
        if (timeZone === null) {
          return errorResult(agentError("SCHEDULE_UNCLEAR"));
        }
        if (talkTeamId !== null) {
          return offerFor(turn, call, {
            act: "make",
            agentId,
            words: { name, instructions, schedule, timeZone },
            target: { talkTeamId, runTokenMax: null },
          });
        }
        const target =
          args.channel === undefined
            ? thread
            : await deps.channelNamed(
                {
                  workspaceId,
                  agentId,
                  userId: aloneThere(audiences, askers),
                },
                args.channel,
              );
        if (target === null) return errorResult(CHANNEL_NOT_THERE());
        if (target === "unavailable") return refused("unavailable");
        const here = target.channelId === thread?.channelId;
        return offerFor(turn, call, {
          act: "make",
          agentId,
          words: { name, instructions, schedule, timeZone },
          target: {
            bindingId: target.bindingId,
            channelId: target.channelId,
            threadTs: here && results_in === "thread" ? thread.threadTs : null,
            runTokenMax: null,
          },
        });
      }),
    ],
  };
}
