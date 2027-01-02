import {
  type ConversationRuntimeId,
  type ConversationScheduledWorkToolResponse,
  type ConversationTurnId,
  type ConversationTurnLeaseId,
  conversationRefusalError,
  SCHEDULED_WORK_TOOL,
  type ScheduledWorkRefusal,
  type ScheduledWorkToolArgs,
} from "@werft-ai/contracts";
import { type AgentError, agentError } from "@werft-ai/contracts/agent-error";
import type { Caller } from "../access-control/index.ts";
import { errorResult, jsonResult } from "../extensions/index.ts";
import type { ConversationRuntimeTokenCaller } from "../ports/conversation-turn-queue.ts";
import {
  CHANNEL_NOT_THERE,
  COVERS_READ_SO,
  cardUp,
  DONE_NOW,
  listZone,
  localTime,
  type NamedChannel,
  newRoutineUp,
  ONE_TIME_BY,
  ownWorkAnswer,
  ROUTINES_READ_SO,
  type RoutineCards,
  type RoutinesCovered,
  routineChangesOf,
  routinePages,
  routineRefusalError,
  type ScheduledWorkArgs,
  type TalkWorkArgs,
  type ToldRoutine,
  talkWorkTool,
  toldChannelNames,
  toldRoutine,
} from "../routines/index.ts";
import {
  type PlaceMembers,
  personInPlace,
} from "../surface/ports/person-in-place.ts";
import type { ChannelReadAudience } from "./channel-read-gate.ts";
import { fittedReadResult } from "./conversation-read-tools.ts";
import type { TurnChannelSharingNow } from "./conversation-repository-reads.ts";
import type {
  ConversationReadToolStore,
  ConversationToolTurn,
} from "./ports/conversation-read-tool-store.ts";
import type { FollowUpAskedBy } from "./ports/follow-up-store.ts";

/** A reminder: one look back at a thread. */
export type LookBack = {
  kind: "follow_up";
  id: string;
  channelId: string | null;
  /** Its channel is known to be public now. */
  public: boolean;
  /** Who asked for it: a name, or a Slack mention of them. */
  madeBy: string | null;
  /** Null where it may not be told: its turn read another channel. */
  note: string | null;
  /** The turn that wrote the note. */
  armedTurnId: string;
  dueAt: Date;
  askedBy: FollowUpAskedBy;
};

/** What an agent does at a set time: a routine, or one look back at a thread. */
export type ScheduledWork = ToldRoutine | LookBack;

/** Who asks, as Slack and their linked account say at the time of the call. */
export type ScheduledWorkAsker = {
  /** `unconfirmed`: not known to be the workspace's own member. */
  standing: "confirmed" | "unlinked" | "unconfirmed";
  /** As the console judges them; null unless they are confirmed. */
  caller: Caller | null;
  /**
   * What the console lists for them, by id. `unread`: whether they are in one
   * of the `privateChannels` could not be told, so what is there is left out.
   */
  shown(
    privateChannels: readonly string[],
  ): Promise<{ ids: ReadonlySet<string>; unread: boolean }>;
  /** Whether they asked for the look back. */
  asked(work: LookBack): boolean;
  /** Whether they may stop a look back another person asked for. */
  manages(): Promise<boolean>;
  /** Stops it as this person, by the rule its button and the Home tab have. */
  stopLookBack(work: LookBack): Promise<
    | "stopped"
    | "already_stopped"
    // Theirs, and the agent or its place is out of their sight now.
    | "out_of_sight"
    | "unavailable"
  >;
  /**
   * Werft's line in the turn's thread: that this person stopped it, or what
   * the button under the line asks for. None where there is no such thread.
   */
  say(work: ScheduledWork, what: "stopped" | "asked"): Promise<void>;
};

export type ScheduledWorkToolOutcome =
  | ConversationScheduledWorkToolResponse
  | { outcome: "unknown_turn" | "not_holder" | "lease_expired" };

type Acted =
  | { outcome: "listed"; text: string }
  /** `asked`: a button of its own asks for it, and no card. */
  | { outcome: "stopped" | "started" | "asked" | "not_holder" }
  | { outcome: "card"; up: ReturnType<typeof cardUp> }
  | {
      outcome: "to_do_themselves";
      told:
        | NonNullable<ReturnType<typeof ownWorkAnswer>>
        | (typeof ONE_TIME_BY)["conversation"];
    }
  | { outcome: "not_made"; error: AgentError }
  | { outcome: "refused"; reason: ScheduledWorkRefusal | "place_needed" };

const LIST_READ_SO = [
  ROUTINES_READ_SO,
  "A reminder is 리마인드 in Korean and リマインド in Japanese; it is turned off, a routine is stopped. One whose person can no longer see you or its channel needs no stopping: at its time it is closed and you do not come back.",
  COVERS_READ_SO,
].join(" ");

const OWN_ROUTINES_ELSEWHERE =
  "Not listed here: the routines this person set with you. Never say they have none. Start a task to read or change them, or send them to Routines beside their talk with you on the web.";

const toldToMembersAlone = (work: ScheduledWork) =>
  work.kind === "routine" && work.closedToGuests;

const refused = <Reason extends ScheduledWorkRefusal>(reason: Reason) =>
  ({ outcome: "refused", reason }) as const;

/**
 * What an agent does at set times, told and changed in words, for a person's
 * message. In a channel only what everyone who reads it may see is told: the
 * channel's own, and that of public channels where no guest is known to read;
 * there alone, a routine no guest is to know of. In a channel another
 * organization shares nothing is told, and the person is sent to a direct
 * message. What is not told is never changed, nor said to be there. A stop and a run are judged for the person who said it, as they say
 * it, and done at once; when the turn answers more than their words, and for
 * all else, a card goes up that a person presses.
 */
export function createScheduledWorkTool(deps: {
  store: Pick<
    ConversationReadToolStore,
    | "admit"
    | "askersOf"
    | "keepUpdatesTold"
    | "markInternalRead"
    | "markNotesRead"
  >;
  /** Whether a turn's requester is in its private channel now. */
  door: PlaceMembers;
  /** Whether another organization shares a channel turn's channel now. */
  sharingOf: TurnChannelSharingNow;
  outsidersIn?: ChannelReadAudience["outsidersIn"] | undefined;
  /** All of the agent's that has not ended. */
  workOf(turn: ConversationToolTurn): Promise<ScheduledWork[]>;
  /** Null for a turn no person's message asked for. */
  askerOf(turn: ConversationToolTurn): Promise<ScheduledWorkAsker | null>;
  routineCards: Pick<RoutineCards, "offer" | "doNow" | "makesInTalk">;
  /** The channel's name for whoever the turn answers; null when not told. */
  channelName(
    turn: ConversationToolTurn,
    channelId: string,
  ): Promise<string | null>;
  /** The time zone of whoever the turn answers; null when it is not known. */
  timeZoneOf(turn: ConversationToolTurn): Promise<string | null>;
  consoleOrigin: string | null;
  /** Whether the turn is of the assistant, whose routines are its person's own. */
  ofAssistant(turn: ConversationToolTurn): Promise<boolean>;
  /** The team whose talk with the agent is open now; null for none. */
  talkTeamOf(agent: {
    workspaceId: string;
    agentId: string;
  }): Promise<string | null>;
  /** The channel by the name the person gave, if it may be told to them. */
  channelNamed(
    turn: ConversationToolTurn,
    caller: Caller,
    name: string,
  ): Promise<NamedChannel>;
  /** Whether the person has the assistant to ask instead. */
  hasAssistant(workspaceId: string, userId: string): Promise<boolean>;
  /** Whether the agent has a Slack app of its own to ask in. */
  hasSlackApp(workspaceId: string, agentId: string): Promise<boolean>;
  now?: () => Date;
}) {
  const now = deps.now ?? (() => new Date());

  async function onlyMembersRead(turn: ConversationToolTurn): Promise<boolean> {
    const { place, installationId } = turn;
    if (place.kind !== "channel" || installationId === null) return false;
    const outsiders = await deps.outsidersIn?.({
      workspaceId: turn.workspaceId,
      agentId: turn.agentId,
      installationId,
      teamId: place.teamId,
      channelId: place.channelId,
    });
    return outsiders === "absent";
  }

  /** What may be told where the turn is, and how far that goes. */
  async function told(
    turn: ConversationToolTurn,
    asker: ScheduledWorkAsker,
  ): Promise<{
    covers: RoutinesCovered;
    items: ScheduledWork[];
    unread?: boolean;
  }> {
    const all = await deps.workOf(turn);
    const { place } = turn;
    if (place.kind === "team") {
      return {
        covers: "public_channels",
        items: all.filter(
          (work) => work.public || (work.kind === "routine" && work.inTeamTalk),
        ),
      };
    }
    if (place.kind === "dm") {
      if (asker.standing !== "confirmed") {
        return {
          covers: "public_channels",
          items: all.filter((work) => work.public),
        };
      }
      const { ids, unread } = await asker.shown([
        ...new Set(
          all.flatMap((work) =>
            work.public || work.channelId === null ? [] : [work.channelId],
          ),
        ),
      ]);
      return {
        covers: "all_the_asker_may_see",
        items: all.filter((work) => ids.has(work.id) || work.public),
        unread,
      };
    }
    const here = (work: ScheduledWork) => work.channelId === place.channelId;
    return (await onlyMembersRead(turn))
      ? {
          covers: "public_channels",
          items: all.filter((work) => here(work) || work.public),
        }
      : {
          covers: "this_channel",
          items: all.filter((work) => here(work) && !toldToMembersAlone(work)),
        };
  }

  async function list(
    turn: ConversationToolTurn,
    asker: ScheduledWorkAsker,
    { covers, items, unread }: Awaited<ReturnType<typeof told>>,
  ): Promise<Acted> {
    // Some of it was asked for in a DM, by a turn that may have held notes.
    if (turn.place.kind === "dm") await deps.store.markNotesRead(turn.turnId);
    // Kept before it is handed on: a channel that is shared later hears
    // no more of what was read for its members alone.
    if (
      covers !== "this_channel" &&
      !(await deps.store.markInternalRead(turn.turnId))
    ) {
      return { outcome: "not_holder" };
    }
    const routineIds = items.filter(toldToMembersAlone).map(({ id }) => id);
    const turnIds = items.flatMap((work) =>
      work.kind === "follow_up" && work.note !== null ? [work.armedTurnId] : [],
    );
    if (
      routineIds.length + turnIds.length > 0 &&
      !(await deps.store.keepUpdatesTold(turn.turnId, { routineIds, turnIds }))
    ) {
      return { outcome: "not_holder" };
    }
    const [own, names, ofAssistant] = await Promise.all([
      deps.timeZoneOf(turn),
      toldChannelNames(items, (channelId) => deps.channelName(turn, channelId)),
      deps.ofAssistant(turn),
    ]);
    const zone = listZone(
      own,
      items.find((work) => work.kind === "routine"),
    );
    return {
      outcome: "listed",
      text: fittedReadResult(
        {
          read: SCHEDULED_WORK_TOOL,
          covers,
          time_zone: zone,
          ...(ofAssistant
            ? { own_routines: OWN_ROUTINES_ELSEWHERE }
            : routinePages(deps.consoleOrigin, turn.agentId)),
          ...(unread === true ? { may_be_missing: true } : {}),
        },
        "work",
        items.map((work) => {
          const channel = names.get(work.channelId) ?? null;
          return work.kind === "routine"
            ? toldRoutine(work, { zone, channel, now: now() })
            : {
                id: work.id,
                channel,
                asked_by: work.madeBy,
                kind: "reminder",
                name: work.note,
                due_at: localTime(work.dueAt, zone),
                asked_by_this_person: asker.asked(work),
              };
        }),
        (kept) => {
          kept.pop();
        },
      ),
    };
  }

  const denied = (asker: ScheduledWorkAsker) =>
    refused(asker.standing === "unlinked" ? "account_not_linked" : "no_right");

  async function stopLookBack(
    asker: ScheduledWorkAsker,
    work: LookBack,
  ): Promise<Acted> {
    if (!asker.asked(work)) {
      if (!(await asker.manages())) return denied(asker);
      await asker.say(work, "asked");
      return { outcome: "asked" };
    }
    const result = await asker.stopLookBack(work);
    if (result !== "stopped") return refused(result);
    await asker.say(work, "stopped");
    return { outcome: "stopped" };
  }

  /** Whether the turn answers the words of its requester and of nobody else. */
  const oneSpoke = async (turn: ConversationToolTurn): Promise<boolean> => {
    try {
      return (await deps.store.askersOf(turn)).kind === "none";
    } catch {
      return false;
    }
  };

  async function changeRoutine(
    turn: ConversationToolTurn,
    asker: ScheduledWorkAsker,
    work: ToldRoutine,
    args: Exclude<ScheduledWorkArgs, { action: "list" }>,
  ): Promise<Acted> {
    const { caller } = asker;
    if (caller === null) return denied(asker);
    const { agentId, topicId, turnId } = turn;
    const place = { topicId, turnId };
    const { action } = args;
    if ((action === "stop" || action === "run_now") && (await oneSpoke(turn))) {
      const did = await deps.routineCards.doNow(caller, action, work.id, {
        agentId,
        place,
      });
      if (did.outcome === "refused") return did;
      if (action === "run_now") return { outcome: "started" };
      await asker.say(work, "stopped");
      return { outcome: "stopped" };
    }
    const offered = await deps.routineCards.offer(caller, {
      place,
      routineId: work.id,
      ...routineChangesOf(args, await deps.talkTeamOf(turn)),
    });
    return offered.outcome === "refused"
      ? offered
      : { outcome: "card", up: cardUp(offered) };
  }

  /**
   * New work at a set time, asked for in a talk with the agent. Results for
   * the person alone are a task they make in Slack, never a routine of the
   * agent's; in a channel, or the agent's talk with its team, they are a
   * routine's, whose card goes up here. Asked for in that talk, they go there.
   */
  async function make(
    turn: ConversationToolTurn,
    asker: ScheduledWorkAsker,
    { routine, channel, teamTalk }: Extract<TalkWorkArgs, { action: "make" }>,
  ): Promise<Acted> {
    const { workspaceId, agentId, topicId, turnId, place } = turn;
    if (place.kind === "channel" || (await deps.ofAssistant(turn))) {
      return refused("tool_not_allowed");
    }
    const { caller } = asker;
    const own = await deps.timeZoneOf(turn);
    const talkTeamId =
      channel === undefined && (teamTalk || place.kind === "team")
        ? await deps.talkTeamOf(turn)
        : null;
    if (channel === undefined && talkTeamId === null) {
      const { schedule } = routine;
      if (schedule.kind === "once") {
        return { outcome: "to_do_themselves", told: ONE_TIME_BY.conversation };
      }
      const userId = caller?.actor?.userId ?? null;
      const hasApp = await deps.hasSlackApp(workspaceId, agentId);
      const told = ownWorkAnswer(
        { ...routine, schedule },
        {
          timeZone: own,
          assistant:
            userId !== null && (await deps.hasAssistant(workspaceId, userId)),
          hasApp,
          teamTalk:
            !hasApp &&
            caller !== null &&
            (await deps.routineCards.makesInTalk(
              caller,
              agentId,
              await deps.talkTeamOf(turn),
              { schedule, timeZone: routine.time_zone ?? own ?? "UTC" },
            )),
        },
        now(),
      );
      return told === null
        ? { outcome: "not_made", error: agentError("SCHEDULE_UNCLEAR") }
        : { outcome: "to_do_themselves", told };
    }
    if (caller === null) return denied(asker);
    const timeZone = routine.time_zone ?? own;
    if (timeZone === null) {
      return { outcome: "not_made", error: agentError("SCHEDULE_UNCLEAR") };
    }
    const named =
      channel === undefined
        ? null
        : await deps.channelNamed(turn, caller, channel);
    if (named === "unavailable") return refused("unavailable");
    const target =
      named !== null
        ? { ...named, threadTs: null }
        : talkTeamId !== null
          ? { talkTeamId }
          : null;
    if (target === null) {
      return { outcome: "not_made", error: CHANNEL_NOT_THERE() };
    }
    const { name, instructions, schedule } = routine;
    const offered = await deps.routineCards.offer(caller, {
      act: "make",
      place: { topicId, turnId },
      agentId,
      words: { name, instructions, schedule, timeZone },
      target: { ...target, runTokenMax: null },
    });
    return offered.outcome === "refused"
      ? offered
      : { outcome: "card", up: newRoutineUp(offered) };
  }

  async function act(
    turn: ConversationToolTurn,
    args: TalkWorkArgs,
  ): Promise<Acted> {
    const { kind, id } = turn.requester;
    if (kind !== "user" && kind !== "slack_user") {
      return refused("tool_not_allowed");
    }
    const { workspaceId, agentId, installationId, place } = turn;
    const asker = await deps.askerOf(turn);
    if (asker === null) return refused("tool_not_allowed");
    if (place.kind === "channel") {
      const inside = await personInPlace(deps.door, {
        workspaceId,
        agentId,
        place,
        person: kind === "user" ? { kind, id } : { kind, id, installationId },
      });
      if (inside !== "open" && inside !== "member") {
        return refused("not_channel_member");
      }
      if ((await deps.sharingOf(turn, "recall")) !== "internal") {
        return refused("shared_channel");
      }
    } else if (asker.standing === "unconfirmed") {
      return refused("person_unconfirmed");
    }
    if (args.action === "make") return make(turn, asker, args);
    const shown = await told(turn, asker);
    if (args.action === "list") return list(turn, asker, shown);
    const work = shown.items.find((one) => one.id === args.id.toLowerCase());
    if (work === undefined) return refused("not_found");
    if (work.kind === "routine") return changeRoutine(turn, asker, work, args);
    return args.action === "stop"
      ? stopLookBack(asker, work)
      : refused("not_found");
  }

  return {
    /** As a conversation's turn calls it with the tools it carries whole. */
    tool: talkWorkTool(
      async (args, { turn }: { turn: ConversationToolTurn }) => {
        const acted = await act(turn, args);
        switch (acted.outcome) {
          case "listed":
            return {
              content: [
                { type: "text", text: `${LIST_READ_SO}\n${acted.text}` },
              ],
            };
          case "stopped":
            return jsonResult(DONE_NOW.stop);
          case "started":
            return jsonResult(DONE_NOW.run_now);
          case "asked":
            return jsonResult({
              state: "asked",
              note: "Nothing has changed yet: a line with a button for it is in this thread. Say in your answer that it takes a press of that button.",
            });
          case "card":
            return jsonResult(acted.up);
          case "to_do_themselves":
            return jsonResult(acted.told);
          case "not_made":
            return errorResult(acted.error);
          case "not_holder":
          case "refused":
            return errorResult(
              acted.outcome === "refused"
                ? routineRefusalError(acted.reason)
                : conversationRefusalError("scheduled_work", {
                    reason: "turn_not_held",
                  }),
            );
        }
      },
    ),

    /** As a runtime from before the turn carried it calls it. */
    async call(
      request: {
        runtimeId: ConversationRuntimeId;
        turnId: ConversationTurnId;
        leaseId: ConversationTurnLeaseId;
        args: ScheduledWorkToolArgs;
      } & ConversationRuntimeTokenCaller,
    ): Promise<ScheduledWorkToolOutcome> {
      const { args, ...lease } = request;
      const admitted = await deps.store.admit({
        ...lease,
        tool: SCHEDULED_WORK_TOOL,
        now: now(),
      });
      switch (admitted.outcome) {
        case "tool_call_limit":
          return refused("tool_call_limit");
        case "thread_read_limit":
          throw new Error("The scheduled work tool is not a thread read");
        case "admitted":
          break;
        default:
          return admitted;
      }
      const acted = await act(admitted.turn, args);
      switch (acted.outcome) {
        case "card":
          return { outcome: "asked" };
        case "started":
        case "to_do_themselves":
        case "not_made":
          throw new Error("A runtime from before it asks for no such thing");
        case "refused":
          return refused(
            acted.reason === "place_needed" ? "not_runnable" : acted.reason,
          );
        case "listed":
          return acted;
        default:
          return { outcome: acted.outcome };
      }
    },
  };
}
export type ScheduledWorkTool = ReturnType<typeof createScheduledWorkTool>;
