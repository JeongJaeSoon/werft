import type {
  ConversationInputId,
  ConversationTopicId,
  EngagementKind,
  SlackInboundDropFields,
  SlackInboundDropReason,
  ThreadReplyRule,
} from "@werft-ai/contracts";
import type { SurfaceOutboxEntry } from "../../ports/surface-outbox-said.ts";

/** How posts that waited too long end: how old, and the line for their writers. */
export type SurfaceInboundExpiry = {
  olderThanMs: number;
  line: (writers: string[]) => SurfaceOutboxEntry;
};

/**
 * One event as the events route stored it. A `dropped` row has a reason,
 * the sender fields and no payload; the others keep the envelope as Slack
 * sent it, but an edit or a delete, which keeps none.
 */
export type SurfaceInboundEventInput = {
  workspaceId: string;
  /** The agent the request URL named. */
  agentId: string;
  slackAppId: string;
  teamId: string;
  appId: string;
  eventId: string;
  eventType: string;
  eventSubtype: string | null;
  eventTime: Date | null;
  /** The delivering request's traceparent; left out without a request span. */
  traceContext?: string;
} & (
  | {
      status: "dropped";
      dropReason: SlackInboundDropReason;
      dropFields: SlackInboundDropFields;
    }
  | {
      status: "received" | "processed";
      payload: Record<string, unknown>;
      /** slackConversationKey of the event; null outside a channel message. */
      conversationKey: string | null;
      /**
       * The post is a stop word alone, its mention of the agent aside. Left
       * out, the claim reads it as no stop word, as a row an older image
       * wrote.
       */
      stopWord?: boolean;
    }
  | {
      // Handled where it arrived, and nothing of it is kept: an edit or a
      // delete, which leaves only its mark.
      status: "processed";
      payload: null;
      conversationKey: null;
    }
);

/** A received row the `slack` role holds until its lease ends. */
export type SurfaceInboundClaim = {
  id: string;
  claimToken: string;
  /** This claim included. */
  attempts: number;
  workspaceId: string;
  agentId: string;
  slackAppId: string;
  teamId: string;
  appId: string;
  eventId: string;
  eventType: string;
  eventSubtype: string | null;
  eventTime: Date | null;
  /** When the event was recorded; the store always gives it. */
  receivedAt?: Date;
  conversationKey: string | null;
  payload: Record<string, unknown>;
  /** The app's install in the team as of the claim; null when there is none. */
  installationStatus: "pending" | "verified" | "revoked" | null;
  /**
   * As the row was recorded with: handed on to the session or conversation
   * turn the event becomes. Null on a row written with none.
   */
  traceContext: string | null;
};

/**
 * A message a turn took before the turn's transaction took its input too,
 * taken as an input of its topic when its row completes. The row gives the
 * workspace, agent and team. A turn made since takes its input itself.
 */
export type InboundInputReceipt = {
  topicId: ConversationTopicId;
  channelId: string;
  ts: string;
  /**
   * The turn the message became: its session and its number there. The
   * input's requester is the turn's.
   */
  turn: { sessionId: string; sequence: number };
  /** How the agent took the message, kept beside the input for the session. */
  engagement: EngagementKind;
  /** An unmentioned reply M1 judges too, with what the current path's rule said. */
  judgment?: { rule: ThreadReplyRule };
};

/**
 * An unmentioned message the receive path holds for the judgment: its text and
 * poster, kept in its topic until the buffer's lifetime ends. Its row completes
 * without it when a delete mark of the message came first, or an edit whose
 * text was not kept, or the channel stopped listening meanwhile.
 */
export type BufferedInputReceipt = {
  topicId: ConversationTopicId;
  channelId: string;
  ts: string;
  buffered: {
    body: string;
    slackUserId: string;
    /** The edit `body` is the text of (ISO), one marked before it was taken. */
    editedAt?: string;
  };
  /**
   * Held for its own judgment, not a batch's: `m1_engaged`, a reply in a thread
   * the agent took part in that has no session; or a reply in a thread bound to
   * work, once the rollout is on, with what the current path's rule said: `m1`
   * for work done, which no session takes, `m1_to_task` for work going on,
   * which waits for the judgment first.
   */
  judgment?: "m1_engaged" | BoundReplyJudgment;
};

/**
 * A By The Way reply written before a stop of its work that its unasked turn
 * did not answer: the stop would have cancelled it as queued input, so its
 * held row goes, no turn is made of it, and its thread is told `line`, with
 * the row's end.
 */
export type StoppedPostReceipt = {
  stopped: {
    /** The held row of the post, which goes. */
    heldInputId: ConversationInputId;
    line: SurfaceOutboxEntry;
  };
};

/** What a handled row takes with it as it completes. */
export type SurfaceInboundReceipt =
  | InboundInputReceipt
  | BufferedInputReceipt
  | StoppedPostReceipt;

/** A bound thread's reply held for its judgment, never a session's turn yet. */
export type BoundReplyJudgment = {
  grade: "m1" | "m1_to_task";
  rule: ThreadReplyRule;
  /** Of `m1_to_task`: the session whose work it was held for. */
  workSessionId?: string;
};

/** What a write after a claim is fenced on. */
export type SurfaceInboundFence = Pick<
  SurfaceInboundClaim,
  "id" | "claimToken"
>;

/** A received row behind another in its thread's line, as it waits there. */
export type SurfaceInboundFollower = {
  id: string;
  eventId: string;
  /** Null for a channel event, which waits in the line of every thread. */
  conversationKey: string | null;
  payload: Record<string, unknown>;
  /** Slack deleted the post since: nothing takes its text. */
  deleted: boolean;
};

/**
 * The Slack inbox. `(app_id, event_id)` is unique: Slack keeps `event_id`
 * across its retries, so a retry finds the row already there.
 *
 * The `slack` role drains it: `claim` leases received rows, and every write
 * after it holds only while that lease does, judged by the database clock.
 * A write that returns false or `lost` changed nothing: the lease ended and
 * the row is someone else's, or about to be.
 */
export interface SurfaceInboundEventStore {
  seen(appId: string, eventId: string): Promise<boolean>;
  record(event: SurfaceInboundEventInput): Promise<"recorded" | "duplicate">;
  /**
   * Leases up to `limit` received rows that are due and head their
   * channel (no earlier received row of the same app and channel, and none
   * of them in flight), oldest first, each `attempts + 1`. An event that
   * names no channel heads its own line. A row whose lease ran out with
   * `maxAttempts` spent becomes `failed` instead.
   */
  claim(options: {
    limit: number;
    leaseMs: number;
    maxAttempts: number;
  }): Promise<SurfaceInboundClaim[]>;
  /**
   * Extends a held lease to `leaseMs` from now, before an effect outside
   * the inbox. Null when the lease is gone; otherwise the install's status
   * as of now.
   */
  renew(
    fence: SurfaceInboundFence,
    leaseMs: number,
  ): Promise<{
    installationStatus: SurfaceInboundClaim["installationStatus"];
  } | null>;
  /**
   * Marks the row `processed`, its payload cleared, and in the same
   * transaction takes `input`: next in its topic, or nothing when the
   * agent took that message already, and records the agent's engagement in
   * it, once per message. A buffered message is held instead, with no
   * engagement. A stopped post's held row goes, and its line is enqueued.
   * False when the lease is gone, or when a buffered message was edited while
   * it was handled: the row is then given back with its edited text.
   */
  complete(
    fence: SurfaceInboundFence,
    input?: SurfaceInboundReceipt,
  ): Promise<boolean>;
  /**
   * Ends the row `processed`, with its thread's other waiting posts received
   * more than `olderThanMs` ago, and in the same transaction enqueues `line`
   * naming their writers, bots left out. False when the lease is gone.
   */
  expire(
    fence: SurfaceInboundFence,
    expiry: SurfaceInboundExpiry,
  ): Promise<boolean>;
  /** Ends the row `dropped` for `reason`, its payload and key cleared. */
  drop(
    fence: SurfaceInboundFence,
    reason: SlackInboundDropReason,
  ): Promise<boolean>;
  /**
   * Gives the row back, due again `retryInMs` later, or ends it `failed`
   * once `maxAttempts` claims are spent.
   */
  fail(
    fence: SurfaceInboundFence,
    options: { retryInMs: number; maxAttempts: number },
  ): Promise<"retry" | "failed" | "lost">;
  /**
   * Gives the row back, due again `retryInMs` later, its claim not counted:
   * a wait for something else is no failed attempt. False when the lease
   * is gone. `answering`: it waits for the end of a By The Way reply's
   * unasked turn, which a stop word behind it in its thread does not wait
   * for.
   */
  defer(
    fence: SurfaceInboundFence,
    options: { retryInMs: number; answering?: boolean },
  ): Promise<boolean>;
  /**
   * The received rows behind the fenced one in its channel's line, oldest
   * first, at most `limit`: those of its thread, and the channel events
   * (no thread) they wait behind. What a bound thread's reply carries into
   * its work's one turn. Empty when the lease is gone or the row names no
   * thread.
   */
  followers(
    fence: SurfaceInboundFence,
    limit: number,
  ): Promise<SurfaceInboundFollower[]>;
}
