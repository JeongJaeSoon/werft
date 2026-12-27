import {
  type ConversationRuntimeId,
  type ConversationScheduledWorkToolResponse,
  type ConversationTurnId,
  type ConversationTurnLeaseId,
  SCHEDULED_WORK_TOOL,
  type ScheduledWorkRefusal,
  type ScheduledWorkToolArgs,
} from "@werft-ai/contracts";
import type { ConversationRuntimeTokenCaller } from "../ports/conversation-turn-queue.ts";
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
      schedule: unknown;
      timeZone: string;
      /** Null when it is paused. */
      nextRunAt: Date | null;
      paused: boolean;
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
  /** What the console lists for them, by id. */
  shown(): Promise<ReadonlySet<string>>;
  /** Whether they asked for the look back. */
  asked(work: LookBack): boolean;
  /** Whether they may stop a look back another person asked for. */
  manages(): Promise<boolean>;
  /** Stops it as this person, by the rule its button and the Home tab have. */
  stop(
    work: ScheduledWork,
  ): Promise<"stopped" | "already_stopped" | "refused" | "unavailable">;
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

const refused = (reason: ScheduledWorkRefusal) =>
  ({ outcome: "refused", reason }) as const;

/**
 * What an agent does at set times, told, stopped and offered to be turned back
 * on in words, for a person's message in Slack. In a channel only what
 * everyone who reads it may see is told: the channel's own, and that of public
 * channels where no guest is known to read. In a channel another organization
 * shares nothing is told, and the person is sent to a direct message. What is
 * not told is never stopped, nor said to be there. A stop is judged for the
 * person who said it, as they say it; turning back on, and stopping a look
 * back another person asked for, is left to a button a person presses.
 */
export function createScheduledWorkTool(deps: {
  store: Pick<ConversationReadToolStore, "admit" | "markInternalRead">;
  /** Whether a turn's requester is in its private channel now. */
  door: PlaceMembers;
  /** Whether another organization shares a channel turn's channel now. */
  sharingOf: TurnChannelSharingNow;
  outsidersIn?: ChannelReadAudience["outsidersIn"] | undefined;
  /** All of the agent's that has not ended. */
  workOf(turn: ConversationToolTurn): Promise<ScheduledWork[]>;
  /** Null for a turn no person's message in Slack asked for. */
  askerOf(turn: ConversationToolTurn): Promise<ScheduledWorkAsker | null>;
  now?: () => Date;
}) {
  const now = deps.now ?? (() => new Date());

  async function onlyMembersRead(turn: ConversationToolTurn): Promise<boolean> {
    const { place, installationId } = turn;
    if (place.kind === "dm" || installationId === null) return false;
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
  ): Promise<{ covers: Covers; items: ScheduledWork[] }> {
    const all = await deps.workOf(turn);
    const { place } = turn;
    if (place.kind === "dm") {
      if (asker.standing !== "confirmed") {
        return {
          covers: "public_channels",
          items: all.filter((work) => work.public),
        };
      }
      const shown = await asker.shown();
      return {
        covers: "all_the_asker_may_see",
        items: all.filter((work) => work.public || shown.has(work.id)),
      };
    }
    const here = (work: ScheduledWork) => work.channelId === place.channelId;
    return (await onlyMembersRead(turn))
      ? {
          covers: "public_channels",
          items: all.filter((work) => here(work) || work.public),
        }
      : { covers: "this_channel", items: all.filter(here) };
  }

  const itemOf = (asker: ScheduledWorkAsker, work: ScheduledWork) => ({
    id: work.id,
    channel: work.channelId === null ? null : `<#${work.channelId}>`,
    asked_by: work.madeBy,
    ...(work.kind === "routine"
      ? {
          kind: "routine",
          name: work.name,
          schedule: work.schedule,
          time_zone: work.timeZone,
          next_run_at: work.nextRunAt?.toISOString() ?? null,
          stopped: work.paused,
        }
      : {
          kind: "look_back_once",
          name: work.note,
          due_at: work.dueAt.toISOString(),
          asked_by_this_person: asker.asked(work),
        }),
  });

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
      if ((kind !== "user" && kind !== "slack_user") || turn.thread === null) {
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
      const { covers, items } = await told(turn, asker);
      if (args.action === "list") {
        // Kept before it is handed on: a channel that is shared later hears
        // no more of what was read for its members alone.
        if (
          covers !== "this_channel" &&
          !(await deps.store.markInternalRead(turn.turnId))
        ) {
          return { outcome: "not_holder" };
        }
        return {
          outcome: "listed",
          text: fittedReadResult(
            { read: SCHEDULED_WORK_TOOL, covers },
            "work",
            items.map((work) => itemOf(asker, work)),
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
