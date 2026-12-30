import {
  type AgentRelease,
  type ConversationTurnId,
  FOLLOW_UP_WAKING,
  SCHEDULED_TURN_GRACE_MS,
  type SlackChannelSharing,
} from "@werft-ai/contracts";
import { dataBlock } from "../data-block.ts";
import type { ChannelMembership } from "../surface/ports/channel-member-checkable.ts";
import { followUpNext } from "./follow-up-rules.ts";
import type {
  DueFollowUp,
  DueInThread,
  FollowUpBlock,
  FollowUpRecord,
  FollowUpStore,
  FollowUpWake,
} from "./ports/follow-up-store.ts";

// The pass that wakes follow-ups: reads each one whose time has come, and
// from its latest try in its thread's line waits, queues the agent's own
// turn, ends it woken, holds it for a person, or closes it as the server's
// down time.

export { FOLLOW_UP_WAKING };

/** The first line of a woken turn's input, before when it was set and its note. */
export const FOLLOW_UP_TURN_FIRST_LINE =
  'This is a follow-up you set yourself in this thread, to remind the one who asked. No one asked just now: read the thread and the state of the work again, and check what your note says. If it is still open, remind the one who asked in a line or two what is waiting, and on whom. If it is done, say once that it is done, and set no next follow-up. If there is nothing to tell, stay quiet. Never write a status that counts days, such as "still no review (day 2)". If it needs work done, open a task for it, or hand it to one already open; with neither tool, propose one if you can.';

/**
 * What a woken turn starts with: the fixed first line, when the follow-up
 * was set, and its note in a data block, which is no instruction to it. The
 * same follow-up always reads the same.
 */
export function followUpTurnInput(
  followUp: Pick<FollowUpRecord, "createdAt" | "note">,
): string {
  return [
    FOLLOW_UP_TURN_FIRST_LINE,
    `You set it at ${new Date(followUp.createdAt).toISOString()}. Your note:`,
    dataBlock(followUp.note ?? ""),
  ].join("\n");
}

/**
 * What the agent is told of a follow-up that was stopped with its work, among
 * all that came in the meantime. `note` is null where it may not be told there.
 */
export const followUpToldText = (followUp: {
  createdAt: Date;
  dueAt: Date;
  note: string | null;
}): string =>
  [
    `A reminder you set yourself in this thread at ${followUp.createdAt.toISOString()}, to look here again at ${followUp.dueAt.toISOString()}, was stopped with your work. It reminded nobody, and does not come again.`,
    followUp.note === null
      ? "Your note is left out: it rests on another channel."
      : `Your note: ${followUp.note}`,
  ].join("\n");

/** What is read of a due follow-up's place outside the store's judgment. */
export type FollowUpPlaceRead = {
  block: FollowUpBlock | null;
  /** Whether the one who asked is in the channel, where that was asked. */
  asker: ChannelMembership | null;
  /** Whether another organization shares the channel now; null: not known. */
  sharing: SlackChannelSharing | null;
  /** The release the woken turn runs on; null when the agent has none. */
  release: AgentRelease | null;
};

/** What judging a due follow-up, and queueing the turn it wakes, did. */
export type FollowUpWoke =
  // A wait on `connection` is also for a release's connection or runtime that
  // is not here now.
  | Exclude<FollowUpWake, { outcome: "issued" }>
  | { outcome: "queued"; turnId: ConversationTurnId };

export type FollowUpPassDeps = {
  store: Pick<FollowUpStore, "due" | "tryOf" | "wokenAtomic">;
  placeOf(due: DueInThread): Promise<FollowUpPlaceRead>;
  /**
   * Judges the follow-up where its conditions are judged and, when it
   * wakes, writes its turn and queues it under the follow-up's id and
   * `attempt`. `late`: nothing runs, and one that would have woken is
   * closed as the server's down time with its grey line. `dryRun`: judged
   * alone, nothing written.
   */
  wake(
    due: DueFollowUp,
    how: {
      attempt: number;
      late: boolean;
      dryRun: boolean;
      place: FollowUpPlaceRead;
      text: string;
    },
  ): Promise<FollowUpWoke>;
  logger: {
    info(message: string, fields?: Record<string, unknown>): void;
    warn(message: string, fields?: Record<string, unknown>): void;
  };
  /** The judgments a recording pass logged last, by follow-up. */
  recorded?: Map<string, { verdict: string; at: number }>;
};

export type FollowUpPassResult = {
  /** Turns queued, and follow-ups ended woken, dropped, or held for a person. */
  queued: number;
  woken: number;
  dropped: number;
  held: number;
  failed: number;
};

// One process's passes share it, so a judgment is logged when it changes.
const RECORDED = new Map<string, { verdict: string; at: number }>();

/**
 * One pass over the due follow-ups. Each gets at most one turn in its
 * thread's line per try, however often the pass runs and wherever one
 * before it stopped: the follow-up's id keys its tries, and a try waiting
 * there or out to a runtime holds the next one back. A try the line ended
 * untaken queues again while the follow-up is in time; past that nothing
 * runs late. Every due follow-up is read, a page at a time: one waiting
 * must not keep the pass from those behind it.
 */
export async function runFollowUpPass(
  deps: FollowUpPassDeps,
  options: {
    limit: number;
    deadline: number;
    now?: () => number;
    waking?: typeof FOLLOW_UP_WAKING;
  },
): Promise<FollowUpPassResult> {
  const now = options.now ?? Date.now;
  const record = (options.waking ?? FOLLOW_UP_WAKING) === "record";
  const recorded = deps.recorded ?? RECORDED;
  const result: FollowUpPassResult = {
    queued: 0,
    woken: 0,
    dropped: 0,
    held: 0,
    failed: 0,
  };

  const step = async (due: DueFollowUp) => {
    const { followUp } = due;
    const ids = { follow_up_id: followUp.id, agent_id: followUp.agentId };
    const last = await deps.store.tryOf(followUp.id);
    const next = followUpNext(last, now(), followUp.dueAt);
    if (next.do === "wait") return;
    if (next.do === "woken") {
      if (record || last === null) return;
      if (
        await deps.store.wokenAtomic({ id: followUp.id, turnId: last.turnId })
      ) {
        result.woken += 1;
        deps.logger.info("Follow-up woken", {
          ...ids,
          conversation_turn_id: last.turnId,
        });
      }
      return;
    }
    const woke = await deps.wake(due, {
      attempt: next.do === "queue" ? next.attempt : (last?.attempt ?? 0) + 1,
      late: next.do === "server_down",
      dryRun: record,
      place: await deps.placeOf(due),
      text: followUpTurnInput(followUp),
    });
    if (record) {
      const verdict =
        woke.outcome === "dropped" || woke.outcome === "held"
          ? `${woke.outcome}:${woke.reason}`
          : woke.outcome === "wait"
            ? `wait:${woke.on}`
            : woke.outcome;
      if (recorded.get(followUp.id)?.verdict !== verdict) {
        deps.logger.info("Follow-up judged, not woken", { ...ids, verdict });
      }
      recorded.set(followUp.id, { verdict, at: now() });
      return;
    }
    if (woke.outcome === "queued") {
      result.queued += 1;
      deps.logger.info("Follow-up turn queued", {
        ...ids,
        conversation_turn_id: woke.turnId,
      });
    } else if (woke.outcome === "dropped" || woke.outcome === "held") {
      result[woke.outcome] += 1;
      deps.logger.info(`Follow-up ${woke.outcome}`, {
        ...ids,
        reason: woke.reason,
      });
    }
  };

  let page = await deps.store.due(options.limit);
  while (page.length > 0) {
    for (const due of page) {
      if (now() >= options.deadline) return result;
      try {
        await step(due);
      } catch (error) {
        result.failed += 1;
        deps.logger.warn("Follow-up not advanced", {
          follow_up_id: due.followUp.id,
          error,
        });
      }
    }
    if (page.length < options.limit) break;
    page = await deps.store.due(options.limit, page.at(-1)?.followUp);
  }
  // A follow-up that left the due ones is no longer judged.
  for (const [id, { at }] of recorded) {
    if (at < now() - 2 * SCHEDULED_TURN_GRACE_MS) recorded.delete(id);
  }
  return result;
}
