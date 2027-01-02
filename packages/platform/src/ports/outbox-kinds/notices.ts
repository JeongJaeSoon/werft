import type { WaitId } from "@werft-ai/contracts";
import type { SurfaceOutboxKindRows } from "./kind.ts";

export const noticeKinds = {
  /** A refusal, ephemeral to the person who typed. */
  notice: {
    send: "notify",
    aiLabelled: true,
    look: "notice",
    underStop: "ends",
  },
  /**
   * A server line in a thread for everyone there: a turn the model could not
   * finish, a reply whose send nobody can vouch for, a bot's mention the
   * thread's bot-turn limit stopped (no session then when the agent has none
   * there), or a stop's answer. Nothing counts a failure by the kind, only by
   * how its send went.
   */
  failure_notice: {
    send: "notify",
    aiLabelled: true,
    look: "notice",
    underStop: "ends",
  },
  action_notice: {
    send: "notify",
    aiLabelled: true,
    look: "notice",
    underStop: "ends",
  },
  /**
   * A session's model left the agent's allowed list or moved, or its worker
   * image was retracted, told in the session's thread with a link to the
   * session; no person is sent one directly, and a session with no thread is
   * told on the web only.
   */
  model_notice: {
    send: "notify",
    aiLabelled: true,
    look: "notice",
    underStop: "ends",
  },
} as const satisfies SurfaceOutboxKindRows;

export type NoticeBody = {
  /**
   * On the line to a person who can connect the server their work waits for:
   * whose connection it is, for its button. `again`: one that had ended.
   * `server` is its name; rows of an earlier release have none.
   */
  connects?: {
    account: "own" | "agent" | "workspace";
    again: boolean;
    server?: string;
  };
  /**
   * On the `notice` that offers to ask for a refused address: what its
   * [Ask to allow] asks for, and the agent's reason as the card shows it.
   */
  address_ask?: { host: string; port: number; why: string };
  /**
   * A `failure_notice` of an earlier release that only said work went on: a
   * muted thread gets none.
   */
  progress_only?: true;
  /**
   * On the thread line of stopped work, written with the row and moved by
   * `BoundReplyStore.holdFrom`: the earliest ts of the replies it was said
   * for, and the session's last turn then. `held_kind` `hidden`: the line of
   * a session the cleanup hides, whose mentions went unanswered too;
   * `bot_talk` the line of a bot talk that waited for a person, whose allowed
   * bots' mentions made no turn.
   */
  held_from_ts?: string;
  held_turns?: number;
  held_kind?: "hidden" | "bot_talk";
  /** On a `notice`: in the thread when Slack will not show it to its person alone. */
  thread_if_refused?: true;
  /** On a `notice`: its ephemeral goes to the channel, not under the thread. */
  alone_in_channel?: true;
  /** On a `notice`: posted in the app's DM with its person (`surfaceDmRow`). */
  by_dm?: true;
  /** On the `failure_notice` line of a wait just armed: the wait its [Turn off] names. */
  wait_id?: WaitId;
};
