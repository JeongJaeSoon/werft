import type {
  ConversationInputId,
  ConversationTopicId,
  PAUSE_REASON_VALUES,
  ThreadReplyRule,
  UserLocale,
} from "@werft-ai/contracts";
import type { ChannelConversationKey } from "../../conversations/ports/conversation-store.ts";
import type { RepliedQuestion } from "../../sessions/ports/pending-requests.ts";
import type { SurfaceInboundFence } from "./surface-inbound-event-store.ts";

/**
 * Where a person's unmentioned reply in a thread bound to work goes, once the
 * agent's rollout is `on`: `waiting` for M1's judgment, held with its text, or,
 * when M1 judged it By The Way (it only asks), for the unasked turn that
 * answers it in place of the work; `answering`, that turn made and its end
 * not known yet; `session`, the work's turn, as M1 spoke to a reply that tells
 * the work something, could not judge it within the wait, or a By The Way
 * reply's turn did not answer it (none made, none taken within the wait, or
 * one that ended with no reply); `quiet`, nowhere, as M1 kept quiet within it
 * or an unasked turn answered it. `edited`: the work's turn on the held text,
 * which an edit changed since the post. `stopped`: a By The Way reply the
 * work would take, but a stop of the work written after it ran first: as the
 * stop cancelled what was queued then, the work does not take it either.
 */
export type TaskReplyRoute =
  | "waiting"
  | "answering"
  | "session"
  | "quiet"
  | { edited: string }
  | { stopped: { stopTs: string; heldInputId: ConversationInputId } };

/** The route of a reply a work's turn takes. */
export type TakenReplyRoute = Exclude<TaskReplyRoute, { stopped: unknown }>;

/** A reply in a thread whose work is going on, as the receive path read it. */
export type TaskReply = ChannelConversationKey & {
  /** The inbox claim it came by: a claim lost writes nothing. */
  fence: SurfaceInboundFence;
  topicId: ConversationTopicId;
  ts: string;
  body: string;
  /** The edit `body` is the text of (ISO), one marked before it was taken. */
  editedAt?: string;
  slackUserId: string;
  /** What the current path's rule says, kept beside M1's judgment. */
  rule: ThreadReplyRule;
  /** How long its judgment may wait from its hold before the work takes it. */
  waitMs: number;
  /** The session whose work the receive path read the thread bound to. */
  sessionId: string;
  /**
   * The idempotency key of this channel's stop words up to their Slack ts:
   * a stop of the session under one whose ts is after the reply's ran first.
   */
  stopKeyPrefix: string;
  /**
   * It mentions the agent: M1 keeping quiet does not keep it from the work,
   * nor does an unasked turn that chose not to reply, as only its answer does.
   */
  mentioned?: true;
};

/** A Slack post of an agent's channel. */
export type BoundReplyPost = {
  agentId: string;
  teamId: string;
  channelId: string;
  ts: string;
};

/** Work that is closed, as a mention in its thread waits on it. */
export type ClosedWork = {
  /** `settling`: it may still be running, a close draining or a turn being cut. */
  state: "settling" | "done";
  /** The control that ends it; receiptIdSchema parsed, null when none is open. */
  endReceiptId: string | null;
  /** A person ended it, so its thread lets go of it whatever the settings say. */
  endedByPerson: boolean;
};

/**
 * Work that is stopped or paused, as a post in its thread finds it: work still
 * open (a stop or a pause closes nothing) whose session takes no input until
 * it is resumed, or whose person stopped it (`byPerson`).
 */
export type StoppedWork = {
  admission: "stopping" | "stopped" | "pausing" | "paused";
  /** Why the system paused it; null for a person's pause, and for a stop. */
  pauseReason: (typeof PAUSE_REASON_VALUES)[number] | null;
  /**
   * A person stopped the work and nothing holds its session: no resume is
   * needed, and it goes on once someone asks the agent.
   */
  byPerson: boolean;
  /** What a resume of it is asked against. */
  revision: number;
  /** Which stop this is: a session stopped again after a resume is in another. */
  episode: string;
  /** The number of its last turn: none is made while it is stopped. */
  turns: number;
  /**
   * Whether an emergency stop holds in a Slack channel it works in: nothing
   * but the stop's own notice is sent there, and no resume is taken.
   */
  emergencyStopHolds: boolean;
  /** The language its release fixes for its answers; null when it fixes none. */
  language: UserLocale | null;
};

/**
 * Work whose deletion is booked for being unused, or that is being deleted, as
 * a post in its thread finds it: the thread's last link, open or closed, is to
 * it. Nothing of a post there reaches it while it is.
 */
export type HiddenWork = {
  sessionId: string;
  /** The thread's link to it; null when that link is closed. */
  sessionLinkId: string | null;
  /** The notice its deletion was told by: one booked again has another. */
  noticeId: string;
  /** A person's post there calls the deletion off (`useAgain`). */
  returnable: boolean;
  /** The language its release fixes for its answers; null when it fixes none. */
  language: UserLocale | null;
};

/** The receive path's reads and holds of a bound thread's replies. */
export interface BoundReplyStore {
  /**
   * Whether the session's work is going on (`open`) or done (`closed`: closing
   * or closed), as a reply's judgment grades it.
   */
  work(sessionId: string): Promise<"open" | "closed">;
  /**
   * The session's work as a mention in its thread sees it: null while it is
   * open.
   */
  closedWork(sessionId: string): Promise<ClosedWork | null>;
  /**
   * Whether the link's thread has a progress message up, which says itself
   * that the work was stopped.
   */
  progressShown(sessionLinkId: string): Promise<boolean>;
  /**
   * The question a reply under the answer key `key` answers: the one it did
   * already, else the last the session asked that may still take an answer.
   */
  repliedQuestion(
    sessionId: string,
    key: string,
  ): Promise<RepliedQuestion | null>;
  /** The session's work when it is stopped or paused; null for any other. */
  stoppedWork(sessionId: string): Promise<StoppedWork | null>;
  /** Whether the session stands still until a person approves or answers. */
  waitsForPerson(sessionId: string): Promise<boolean>;
  /** Whether the user may only view the session now: they carry its work on nowhere. */
  viewsOnly(sessionId: string, userId: string): Promise<boolean>;
  /** The thread's work when it is hidden for being unused; null for any other. */
  hiddenWork(
    installationId: string,
    surfaceRef: string,
  ): Promise<HiddenWork | null>;
  /**
   * Calls off the booked deletion of the unused session, as the person's post
   * in its thread does: it is as it was, and its unused days start over. False
   * once its days are over.
   */
  useAgain(
    sessionId: string,
    poster: { workspaceId: string; teamId: string; slackUserId: string },
  ): Promise<boolean>;
  /**
   * What names the hiding, when an owner hid the thread or the work of its
   * last link, or `inCodeChannel` the work the channel was opened for; null
   * when none is hidden. Nothing of a post there reaches the session or a
   * conversation turn.
   */
  hiddenByAdmin(thread: {
    installationId: string;
    channelId: string;
    threadTs: string;
  }): Promise<{ id: string; inCodeChannel: boolean } | null>;
  /**
   * Marks the thread line of a stop (its outbox row, by `dedupeKey`) with
   * where the replies the stop leaves unheard begin (`ts`) and the session's
   * last turn then (`turns`), when the row has no mark, a mark of an earlier
   * turn, or one of this turn with a later ts. Nothing when the line has no
   * row. `bots`: the line is a bot talk's that waited for a
   * person, whose allowed bots' mentions made no turn.
   */
  holdFrom(hold: {
    sessionId: string;
    dedupeKey: string;
    ts: string;
    turns: number;
    bots?: true;
  }): Promise<void>;
  /**
   * Where the replies the session's stops left unheard begin, for the next
   * turn it takes from its thread: the earliest mark (`holdFrom`) of the
   * lines said since its last turn, and whether one of those lines was a bot
   * talk's that waited (`bots`), or a hidden session's (`hidden`), as an
   * earlier release marked it, whose mentions went unanswered too. Null
   * when no line was marked, or a turn was made since.
   */
  heldSince(
    sessionId: string,
  ): Promise<{ ts: string; hidden: boolean; bots: boolean } | null>;
  /** Those of the channel's posts that have a delete mark, Slack's or an owner's. */
  deletedPosts(
    place: { workspaceId: string; teamId: string; channelId: string },
    tss: readonly string[],
  ): Promise<string[]>;
  /**
   * Those of the channel's posts the agent sent as its own; not a person's
   * words its app posted for them.
   */
  ownPosts(
    place: { workspaceId: string; agentId: string; channelId: string },
    tss: readonly string[],
  ): Promise<string[]>;
  /**
   * Whether the post was held for its work's (`m1_to_task`) judgment: it
   * keeps that grade though the work closed while it waited.
   */
  heldForWork(post: BoundReplyPost): Promise<boolean>;
  /**
   * Whether an unasked turn answered the post as a reply held for its work, its
   * held row gone since or not: no session takes it then. A By The Way turn
   * answers it once it replied.
   */
  answeredUnasked(post: BoundReplyPost): Promise<boolean>;
  /**
   * The session whose work the post was held for (`m1_to_task`), as its
   * hold read it (a record from before that kept it: the thread's work as
   * of its hold); `sessionId` null when none can be named.
   * `spokeUnanswered`: M1 spoke to it and no unasked turn answered it.
   * Null: the post was never held for its work.
   */
  heldWorkSession(
    post: BoundReplyPost,
  ): Promise<{ sessionId: string | null; spokeUnanswered: boolean } | null>;
  /**
   * Has the post, which M1 spoke to, judged again now that its work is
   * closed, as an answer that never started is, unless an unasked turn
   * answered it since (`answeredUnasked`). False: its text is gone, or
   * a stop or a hide gave it up, so nothing answers it.
   */
  answerAgain(post: BoundReplyPost): Promise<boolean>;
  /**
   * Holds the reply for its `m1_to_task` judgment the first time it is
   * asked, under the gate a judgment is written under, and answers what
   * became of it each time after: once the judgment has waited `waitMs`
   * it is given up and the work takes the reply. Nothing held (the gate
   * closed, the channel stopped listening, a mark came first, the buffer's
   * limit took it) is `session` too, and a post held once is not held
   * again. A reply M1 kept quiet loses its held text. One M1 judged By The
   * Way waits, within the wait from its verdict, for a runtime to take its
   * unasked turn, then for that turn's end. A turn not made or not taken by
   * then (kept from any runtime after), or one that ended with no reply, is
   * `session` too; a turn that chose not to reply ends an unmentioned one.
   */
  taskReply(reply: TaskReply): Promise<TaskReplyRoute>;
  /**
   * Whether a turn took the post as its input: one carried into another
   * post's turn is not the work's again.
   */
  takenByTurn(post: BoundReplyPost): Promise<boolean>;
  /** Whether the agent took part in the post already: a turn of it, or of one it went with. */
  engagedBefore(post: BoundReplyPost): Promise<boolean>;
}
