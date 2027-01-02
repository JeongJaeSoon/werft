import type {
  CodeChannelAskRefusal,
  CodeChannelId,
  CodeChannelRefusal,
  UserLocale,
} from "@werft-ai/contracts";
import type { StoredSourceSet } from "../../conversations/index.ts";
import type { SurfaceOutboxKind } from "../../ports/surface-outbox-store.ts";
import type { SurfaceToldPlace } from "./told-place.ts";

/** The app and team a Slack event names, which are one installation. */
export type CodeChannelApp = { appId: string; teamId: string };

/** Work and the person who asked to move it to a code channel. */
export type CodeChannelAsk = {
  sessionId: string;
  /** Null for a Slack account no member linked. */
  requestedBy: string | null;
  slackUserId: string;
  locale: UserLocale;
};

export type CodeChannelAsked =
  | { outcome: "asked"; id: CodeChannelId }
  /** Asked before, and Slack has not answered yet. */
  | { outcome: "opening" }
  /** The work is in a code channel already. */
  | { outcome: "there"; channelId: string }
  /** The work was begun in another's code channel, and stays there. */
  | { outcome: "nested" }
  | { outcome: "refused"; reason: CodeChannelAskRefusal };

/** Where a code channel's lines go: the thread the work came from. */
type CodeChannelPlace = {
  id: CodeChannelId;
  workspaceId: string;
  agentId: string;
  slackAppId: string;
  installationId: string;
  teamId: string;
  sessionId: string;
  originChannelId: string;
  originThreadTs: string;
  requestedSlackUserId: string;
  locale: UserLocale;
};

/** An ask Slack is to be put to. */
export type CodeChannelToOpen = CodeChannelPlace & {
  /** The channel Slack said on an earlier try; null when it said none. */
  channelId: string | null;
  /** What the work is called, which the channel is named after. */
  title: string | null;
  attempts: number;
};

/** What became of an ask, or of its channel, that nobody was told yet. */
export type CodeChannelToTell = CodeChannelPlace & {
  /** The `session_links` row the work is under now. */
  linkId: string | null;
} & (
    | {
        state: "open";
        channelId: string;
        openedAt: Date;
        /** The thread's progress message says where the work went. */
        onProgress: boolean;
      }
    | { state: "refused"; reason: CodeChannelRefusal }
    | { state: "returned" }
  );

/** Work that ended in its code channel. */
export type CodeChannelToEnd = CodeChannelPlace & {
  channelId: string;
  linkId: string;
  /**
   * `ended_on_web`: a person ended the session there. `abandoned`: its time
   * rules closed it. `completed` also when nothing says why it ended.
   */
  reason: "completed" | "cancelled" | "failed" | "abandoned" | "ended_on_web";
  attempts: number;
};

/** A channel of a conversation deleted for good. */
export type CodeChannelToShut = {
  id: CodeChannelId;
  workspaceId: string;
  slackAppId: string;
  channelId: string;
  attempts: number;
};

/**
 * How far the origin thread is told of the end. `told`: Slack has the line, or
 * the thread is no longer the session's to be told, or a day went by without
 * its getting there. `waiting`: it is on its way. `none`: nothing was queued, or what was did not go out.
 */
export type CodeChannelEndTold = "told" | "waiting" | "none";

/**
 * Who a row may be read by: words of the session go to its code channel, or to
 * the thread it came from, only while everyone in the code channel is in the
 * origin channel too. Null for a row no such rule holds back.
 */
export type CodeChannelAudience = {
  id: CodeChannelId;
  workspaceId: string;
  agentId: string;
  installationId: string;
  channelId: string;
  originChannelId: string;
  /** Whether the row goes to the origin thread, not to the code channel. */
  toOrigin: boolean;
};

export type CodeChannelRowAudience = CodeChannelAudience & {
  /** The last of the session's words that went to the row's place, if any. */
  lastWent: string | null;
};

type PullRequestLink = { url: string; repository: string; number: number };

export type CodeChannelUnsaid = {
  /**
   * What the work's last turn before the move said, when no place was ever
   * given it: a turn asked meanwhile had held it back.
   */
  result: {
    turnId: number;
    sources: StoredSourceSet | null;
    events: { payload: unknown }[];
  } | null;
  /** The work's newest pull request. */
  pullRequest: PullRequestLink | null;
};

export type CodeChannelPullRequest = CodeChannelPlace &
  PullRequestLink & {
    channelId: string;
    linkId: string;
    /** What decides whether the session, told of other channels, may speak there. */
    told: SurfaceToldPlace | null;
    state: "open" | "merged" | "closed";
    /** What `pullRequestShown` is told once Slack shows it. */
    shows: string;
  };

export interface CodeChannelStore {
  /** Keeps a person's ask, or says why the work stays in its thread. */
  ask(input: CodeChannelAsk): Promise<CodeChannelAsked>;
  /** Asks to put to Slack now, each held from other passes for `leaseMs`. */
  toOpen(limit: number, leaseMs: number): Promise<CodeChannelToOpen[]>;
  /** Keeps the channel Slack opened for the ask, before anything else. */
  opened(id: CodeChannelId, channelId: string): Promise<void>;
  /**
   * Moves the work to the channel, in one transaction: its thread's link
   * closes, the channel is the agent's and approved as the origin was, and the
   * work's new link is of the channel. `gone`: the work ended, or left its
   * thread, while Slack was asked. `hidden`: an owner hid it meanwhile, and the
   * ask waits with the channel as it is. `kinds` is what Slack says of the two
   * now.
   */
  move(
    id: CodeChannelId,
    kinds: { originPrivate: boolean; isPrivate: boolean },
  ): Promise<"moved" | "gone" | "hidden">;
  refuse(id: CodeChannelId, reason: CodeChannelRefusal): Promise<void>;
  /** Looks at the ask, the end or the pull request again after `delayMs`. */
  retry(id: CodeChannelId, delayMs: number): Promise<void>;
  toTell(limit: number): Promise<CodeChannelToTell[]>;
  told(id: CodeChannelId): Promise<void>;
  /**
   * Takes the work back to its thread: a person archived or deleted the
   * channel. The session to stop, null when the channel is no open one of
   * Werft's. One taken back since `heardAt`, when Werft was told of it, is
   * answered again: the stop after it did not go through.
   */
  returnToThread(
    app: CodeChannelApp,
    channelId: string,
    heardAt?: Date,
  ): Promise<{ id: CodeChannelId; sessionId: string } | null>;
  /** Marks the channels whose work closed; how many. */
  markEnded(): Promise<number>;
  toEnd(limit: number, leaseMs: number): Promise<CodeChannelToEnd[]>;
  endTold(id: CodeChannelId): Promise<CodeChannelEndTold>;
  /**
   * Queues the last answer for the origin thread, again after one Slack did
   * not take. False when the work gave none there, or its last one went to the
   * thread. What a turn that only asked for the move was answered is none.
   */
  queueResult(id: CodeChannelId): Promise<boolean>;
  /** What is left to tell of finished work that `queueResult` queued none of. */
  unsaidOfEnd(id: CodeChannelId): Promise<CodeChannelUnsaid>;
  archived(id: CodeChannelId): Promise<void>;
  /**
   * Channels whose conversation an owner hid and the primary owner deleted,
   * once the deletion is carried out: to archive, with nothing told. While it
   * is only hidden, no step above takes its channel.
   */
  toShut(limit: number, leaseMs: number): Promise<CodeChannelToShut[]>;
  /**
   * Done with a channel of `toShut`. `failed` is the code of why Slack never
   * archived it: it stays as it is, and a receipt says only that.
   */
  shut(id: CodeChannelId, failed?: string): Promise<void>;
  /**
   * What a channel is to an event from it: a code channel, when it opened, or
   * was given up without, whether its work goes on, and whether an owner hid
   * that; `opening` while an ask of the app's waits for Slack, whose channel
   * may be this one; else null.
   */
  channelOf(
    app: CodeChannelApp,
    channelId: string,
  ): Promise<
    { openedAt: Date; open: boolean; hidden: boolean } | "opening" | null
  >;
  /** Whether the channel is one with work in it now. */
  isOpen(app: CodeChannelApp, channelId: string): Promise<boolean>;
  /**
   * The link the work of a thread went on under in a code channel, if any;
   * none for hidden work, which takes nothing more.
   */
  movedLink(
    app: CodeChannelApp,
    channelId: string,
    threadTs: string,
  ): Promise<string | null>;
  /**
   * Whether everyone in the code channel is in the origin channel too, by the
   * member lists held now; false when that is not known.
   */
  allInOrigin(id: CodeChannelId): Promise<boolean>;
  /** What decides whether an outbox row may go; null for one nothing holds. */
  audienceOfRow(rowId: string): Promise<CodeChannelRowAudience | null>;
  /** The open code channel under a link; null for any other link. */
  audienceOfLink(linkId: string): Promise<CodeChannelAudience | null>;
  /** Pull requests whose tab does not show what they are now. */
  pullRequestsToShow(limit: number): Promise<CodeChannelPullRequest[]>;
  pullRequestShown(id: CodeChannelId, shows: string): Promise<void>;
}

/** What the key of each row that tells the origin thread of the end begins with. */
export const CODE_CHANNEL_END_PREFIX = "code_channel_end:";

/** The outbox keys of what a code channel's work tells, one row each. */
export const codeChannelKeys = {
  opened: (id: CodeChannelId) => `code_channel_opened:${id}`,
  moved: (id: CodeChannelId) => `code_channel_moved:${id}`,
  refused: (id: CodeChannelId) => `code_channel_refused:${id}`,
  returned: (id: CodeChannelId) => `code_channel_returned:${id}`,
  pullRequest: (id: CodeChannelId, url: string) =>
    `code_channel_pull_request:${id}:${url}`,
  /** The end as the origin thread is told it; `n` counts its tries. */
  end: (id: CodeChannelId, n: number) => `${CODE_CHANNEL_END_PREFIX}${id}:${n}`,
  /**
   * The fixed line in place of the row `dedupeKey`: one for all that is held
   * since words last went there, and one for an end, which is told on its own.
   */
  held: (
    {
      id,
      toOrigin,
      lastWent,
    }: Pick<CodeChannelRowAudience, "id" | "toOrigin" | "lastWent">,
    dedupeKey: string,
  ) =>
    dedupeKey.startsWith(CODE_CHANNEL_END_PREFIX)
      ? `${CODE_CHANNEL_END_PREFIX}${id}:held:${dedupeKey}`
      : `code_channel_held:${id}:${toOrigin ? "thread" : "channel"}:${lastWent ?? "first"}`,
} as const;

/** Whether a closed link's row is the end its origin thread is told. */
export const isCodeChannelEnd = (dedupeKey: string): boolean =>
  dedupeKey.startsWith(CODE_CHANNEL_END_PREFIX);

/**
 * What of a session goes out by an outbox row of each kind, and so what a code
 * channel's rule holds back. `held`: the session's words, kept from a place
 * someone could not read them in the origin. `elsewhere`: goes to no code
 * channel and no origin thread of one. A new kind does not compile until it is
 * here.
 */
export const CODE_CHANNEL_OUTBOX_PLACES = {
  instruction: "held",
  reply: "held",
  input_notice: "held",
  failure_notice: "held",
  action_notice: "held",
  model_notice: "held",
  progress: "held",
  reaction: "held",
  handoff_line: "held",
  thread_post: "held",
  conversation_reply: "elsewhere",
  notice: "elsewhere",
  welcome: "elsewhere",
  input_mirror: "elsewhere",
  channel_notice: "elsewhere",
  emergency_stop_notice: "elsewhere",
  approval_dm: "elsewhere",
  task_proposal: "elsewhere",
  routine_notice: "elsewhere",
  routine_proposal: "elsewhere",
  channel_introduction: "elsewhere",
  publish_notice: "elsewhere",
  channel_scope_notice: "elsewhere",
  agent_admin_dm: "elsewhere",
  listen_change: "elsewhere",
  publish_dm: "elsewhere",
  look_around_post: "elsewhere",
  look_around_proposal: "elsewhere",
  budget_notice: "elsewhere",
  finish_dm: "elsewhere",
  file_post: "held",
} as const satisfies Record<SurfaceOutboxKind, "held" | "elsewhere">;
