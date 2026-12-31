import {
  type ConversationRuntimeId,
  type ConversationScheduledWorkToolResponse,
  type ConversationTurnId,
  type ConversationTurnLeaseId,
  type RoutineRunOutcome,
  type RoutineRunReason,
  SCHEDULED_WORK_TOOL,
  type ScheduledWorkRefusal,
  type ScheduledWorkToolArgs,
} from "@werft-ai/contracts";
import type { AgentError } from "@werft-ai/contracts/agent-error";
import type { ConversationRuntimeTokenCaller } from "../ports/conversation-turn-queue.ts";
import {
  localDateTimeAt,
  RUN_REASON_WORDS,
  resolvedTimeZone,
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

export type RoutineLastRun = {
  at: Date;
  outcome: RoutineRunOutcome;
  /** Why it did not run through; null when it did, or nothing says. */
  reason: RoutineRunReason | null;
  /** How its last turn failed, for a run that failed in its work. */
  error: AgentError | null;
};

/** What an agent does at a set time: a routine, or one look back at a thread. */
export type ScheduledWork = {
  id: string;
  channelId: string | null;
  /** Its channel is known to be public now. */
  public: boolean;
  /** Who made it or asked for it: a name, or a Slack mention of them. */
  madeBy: string | null;
} & (
  | {
      kind: "routine";
      name: string;
      /** No guest is to know of it. */
      closedToGuests: boolean;
      schedule: unknown;
      timeZone: string;
      /** Null when it is paused. */
      nextRunAt: Date | null;
      paused: boolean;
      /** One of its runs is under way. */
      running: boolean;
      /** How its last time came out; null before the first. */
      last: RoutineLastRun | null;
    }
  | {
      kind: "follow_up";
      /** Null where it may not be told: its turn read another channel. */
      note: string | null;
      dueAt: Date;
      askedBy: FollowUpAskedBy;
    }
);
export type LookBack = Extract<ScheduledWork, { kind: "follow_up" }>;

/** Who asks, as Slack and their linked account say at the time of the call. */
export type ScheduledWorkAsker = {
  /** `unconfirmed`: not known to be the workspace's own member. */
  standing: "confirmed" | "unlinked" | "unconfirmed";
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
  stop(work: ScheduledWork): Promise<
    | "stopped"
    | "already_stopped"
    | "refused"
    // Theirs, and the agent or its place is out of their sight now.
    | "out_of_sight"
    | "unavailable"
  >;
  /**
   * Werft's line in the turn's thread: that this person stopped it, or what
   * the button under the line asks for.
   */
  say(work: ScheduledWork, what: "stopped" | "asked"): Promise<void>;
};

export type ScheduledWorkToolOutcome =
  | ConversationScheduledWorkToolResponse
  | { outcome: "unknown_turn" | "not_holder" | "lease_expired" };

/** How far what is listed goes, so that what is left out is never "none". */
type Covers = "this_channel" | "public_channels" | "all_the_asker_may_see";

const HALF_YEAR_MS = 182 * 86_400_000;

/** `YYYY-MM-DD HH:MM` on the zone's clock. */
function localTime(at: Date, zone: string): string {
  const { year, month, day, hour, minute } = localDateTimeAt(
    zone,
    at.getTime(),
  );
  const two = (part: number) => String(part).padStart(2, "0");
  return `${year}-${two(month)}-${two(day)} ${two(hour)}:${two(minute)}`;
}

function whyOf({ outcome, reason, error }: RoutineLastRun) {
  if (outcome === "ended") return {};
  if (reason !== null) return { why: RUN_REASON_WORDS[reason] };
  if (outcome === "stopped") return { why: "a person stopped it" };
  return { why: error?.message ?? "the cause is not known" };
}

const toldToMembersAlone = (work: ScheduledWork) =>
  work.kind === "routine" && work.closedToGuests;

const refused = (reason: ScheduledWorkRefusal) =>
  ({ outcome: "refused", reason }) as const;

/**
 * What an agent does at set times, told, stopped and offered to be turned back
 * on in words, for a person's message in Slack. In a channel only what
 * everyone who reads it may see is told: the channel's own, and that of public
 * channels where no guest is known to read; there alone, a routine no guest is
 * to know of. In a channel another organization
 * shares nothing is told, and the person is sent to a direct message. What is
 * not told is never stopped, nor said to be there. A stop is judged for the
 * person who said it, as they say it; turning back on, and stopping a look
 * back another person asked for, is left to a button a person presses.
 */
export function createScheduledWorkTool(deps: {
  store: Pick<
    ConversationReadToolStore,
    "admit" | "keepUpdatesTold" | "markInternalRead" | "markNotesRead"
  >;
  /** Whether a turn's requester is in its private channel now. */
  door: PlaceMembers;
  /** Whether another organization shares a channel turn's channel now. */
  sharingOf: TurnChannelSharingNow;
  outsidersIn?: ChannelReadAudience["outsidersIn"] | undefined;
  /** All of the agent's that has not ended. */
  workOf(turn: ConversationToolTurn): Promise<ScheduledWork[]>;
  /** Null for a turn no person's message in Slack asked for. */
  askerOf(turn: ConversationToolTurn): Promise<ScheduledWorkAsker | null>;
  /** The channel's name for whoever the turn answers; null when not told. */
  channelName(
    turn: ConversationToolTurn,
    channelId: string,
  ): Promise<string | null>;
  /** The time zone of whoever the turn answers; null when it is not known. */
  timeZoneOf(turn: ConversationToolTurn): Promise<string | null>;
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
  ): Promise<{ covers: Covers; items: ScheduledWork[]; unread?: boolean }> {
    const all = await deps.workOf(turn);
    const { place } = turn;
    if (place.kind === "team") {
      return {
        covers: "public_channels",
        items: all.filter((work) => work.public),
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

  /** Channel names by id: the model writes them out, and Slack shows no id it wrote. */
  async function channelNames(
    turn: ConversationToolTurn,
    items: ScheduledWork[],
  ): Promise<ReadonlyMap<string | null, string | null>> {
    const ids = new Set(
      items.flatMap(({ channelId }) => (channelId === null ? [] : [channelId])),
    );
    return new Map(
      await Promise.all(
        [...ids].map(async (channelId) => {
          const name = await deps.channelName(turn, channelId);
          return [channelId, name === null ? null : `#${name}`] as const;
        }),
      ),
    );
  }

  /** The one zone a list is told in: the asker's own, else its first routine's. */
  async function listZone(turn: ConversationToolTurn, items: ScheduledWork[]) {
    const own = await deps.timeZoneOf(turn);
    const first = items.find((work) => work.kind === "routine");
    return (
      (own === null ? null : resolvedTimeZone(own)) ?? first?.timeZone ?? "UTC"
    );
  }

  /** Whether the zones' clocks read the same, this half of the year and the next. */
  const sameClock = (one: string, other: string) =>
    one === other ||
    [0, HALF_YEAR_MS].every(
      (ahead) =>
        localTime(new Date(now().getTime() + ahead), one) ===
        localTime(new Date(now().getTime() + ahead), other),
    );

  /** `zone`: the list's; an item names its own only where its clock differs. */
  const itemOf = (
    asker: ScheduledWorkAsker,
    work: ScheduledWork,
    zone: string,
    channel: string | null,
  ) => {
    const shared = { id: work.id, channel, asked_by: work.madeBy };
    if (work.kind === "follow_up") {
      return {
        ...shared,
        kind: "reminder",
        name: work.note,
        due_at: localTime(work.dueAt, zone),
        asked_by_this_person: asker.asked(work),
      };
    }
    const { timeZone, nextRunAt } = work;
    return {
      ...shared,
      kind: "routine",
      name: work.name,
      schedule: work.schedule,
      ...(sameClock(timeZone, zone) ? {} : { time_zone: timeZone }),
      next_run_at: nextRunAt && localTime(nextRunAt, timeZone),
      stopped: work.paused,
      ...(work.running ? { running_now: true } : {}),
      last_run: work.last && {
        at: localTime(work.last.at, timeZone),
        result: work.last.outcome === "ended" ? "finished" : work.last.outcome,
        ...whyOf(work.last),
      },
    };
  };

  async function stop(
    asker: ScheduledWorkAsker,
    work: ScheduledWork,
  ): Promise<ConversationScheduledWorkToolResponse> {
    if (work.kind === "routine" && work.paused) {
      return refused("already_stopped");
    }
    const denied = () =>
      refused(
        asker.standing === "unlinked" ? "account_not_linked" : "no_right",
      );
    if (work.kind === "follow_up" && !asker.asked(work)) {
      if (!(await asker.manages())) return denied();
      await asker.say(work, "asked");
      return { outcome: "asked" };
    }
    const result = await asker.stop(work);
    if (result === "refused") return denied();
    if (result !== "stopped") return refused(result);
    await asker.say(work, "stopped");
    return { outcome: "stopped" };
  }

  return {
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
      const { turn } = admitted;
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
      const { covers, items, unread } = await told(turn, asker);
      if (args.action === "list") {
        // Some of it was asked for in a DM, by a turn that may have held notes.
        if (place.kind === "dm") await deps.store.markNotesRead(turn.turnId);
        // Kept before it is handed on: a channel that is shared later hears
        // no more of what was read for its members alone.
        if (
          covers !== "this_channel" &&
          !(await deps.store.markInternalRead(turn.turnId))
        ) {
          return { outcome: "not_holder" };
        }
        const routineIds = items.filter(toldToMembersAlone).map(({ id }) => id);
        if (
          routineIds.length > 0 &&
          !(await deps.store.keepUpdatesTold(turn.turnId, { routineIds }))
        ) {
          return { outcome: "not_holder" };
        }
        const [zone, names] = await Promise.all([
          listZone(turn, items),
          channelNames(turn, items),
        ]);
        return {
          outcome: "listed",
          text: fittedReadResult(
            {
              read: SCHEDULED_WORK_TOOL,
              covers,
              time_zone: zone,
              ...(unread === true ? { may_be_missing: true } : {}),
            },
            "work",
            items.map((work) =>
              itemOf(asker, work, zone, names.get(work.channelId) ?? null),
            ),
            (kept) => {
              kept.pop();
            },
          ),
        };
      }
      const work = items.find((one) => one.id === args.id.toLowerCase());
      if (work === undefined) return refused("not_found");
      if (args.action === "stop") return stop(asker, work);
      if (work.kind !== "routine") return refused("not_found");
      if (!work.paused) return refused("already_on");
      await asker.say(work, "asked");
      return { outcome: "asked" };
    },
  };
}
export type ScheduledWorkTool = ReturnType<typeof createScheduledWorkTool>;
