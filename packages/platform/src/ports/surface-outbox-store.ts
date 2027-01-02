import type {
  AgentBudgetAlertLine,
  AnswerChannelsRead,
  BudgetOwnerKind,
  BudgetZeroReader,
  ConversationInputId,
  ConversationKind,
  ConversationTurnId,
  SessionRefusedLimit,
  SlackEmojiAsk,
  SlackMirrorCorrelationId,
  SlackNoticeName,
  SlackNoticeVersion,
  TaskProposalState,
  UserLocale,
} from "@werft-ai/contracts";
import type { StoredSourceSet } from "../conversations/index.ts";
import type { PendingRequestDisplay } from "../sessions/ports/pending-requests.ts";
import type { StandingMark, SurfaceCardStanding } from "../standing-notices.ts";
import type {
  SurfaceOwnerPrompt,
  SurfacePendingPrompt,
} from "../surface/ports/surface-pending-prompt.ts";
import type {
  SurfacePostFoot,
  SurfaceProgressDue,
} from "../surface/ports/surface-thread-line.ts";
import type { SurfaceThreadStatusStore } from "../surface/ports/surface-thread-status-store.ts";
import type { SurfaceTurnNotes } from "../surface/ports/surface-turn-notes.ts";
import type { SurfaceToldPlace } from "../surface/ports/told-place.ts";
import type { SurfaceCardWait } from "../waits/ports/wait-list-store.ts";
import {
  type AgentAdminBody,
  agentAdminKinds,
} from "./outbox-kinds/agent-admins.ts";
import { type AnswerBody, answerKinds } from "./outbox-kinds/answers.ts";
import { type ApprovalBody, approvalKinds } from "./outbox-kinds/approvals.ts";
import { budgetKinds } from "./outbox-kinds/budgets.ts";
import { type ChannelBody, channelKinds } from "./outbox-kinds/channels.ts";
import { type FinishBody, finishKinds } from "./outbox-kinds/finishes.ts";
import {
  type IntroductionBody,
  introductionKinds,
} from "./outbox-kinds/introductions.ts";
import type {
  SurfaceOutboxKindRow,
  SurfaceOutboxLook,
} from "./outbox-kinds/kind.ts";
import {
  type LookAroundBody,
  lookAroundKinds,
} from "./outbox-kinds/look-arounds.ts";
import { type NoticeBody, noticeKinds } from "./outbox-kinds/notices.ts";
import { type ProgressBody, progressKinds } from "./outbox-kinds/progress.ts";
import { type ProposalBody, proposalKinds } from "./outbox-kinds/proposals.ts";
import { type RoutineBody, routineKinds } from "./outbox-kinds/routines.ts";
import type { SharedBody } from "./outbox-kinds/shared.ts";
import type { SurfaceOutboxEntry } from "./surface-outbox-said.ts";

/**
 * What a posted card is redrawn from: its row's language and link, the
 * request as the database holds it now, and the Slack account of whoever
 * decided it in the card's workspace.
 */
export type SurfacePromptCard = {
  locale: UserLocale;
  /** Where a decided request was decided; null while none was. */
  decidedVia: "slack" | "web" | null;
  linkUrl: string | null;
  deciderSlackUserId: string | null;
  /** Their name, where the card's thread may be told it. */
  deciderName?: string | null;
  /** Whom the card may call, whoever asked for the work first. */
  mentionUserIds?: string[];
  display: PendingRequestDisplay;
  /** The session's parent conversation, as the outbox claim reads it. */
  conversationScope?: SurfaceConversationScope | null;
  /** More than its person sees the session. */
  sessionShared?: boolean;
};

/**
 * Every kind, in the order the database's check lists them; `outbox-kinds/`
 * says what each is. Two branches that each add one meet here on purpose: each
 * one's migration writes the whole list again.
 */
export const SURFACE_OUTBOX_KIND_VALUES = [
  "instruction",
  "reply",
  "notice",
  "failure_notice",
  "input_notice",
  "welcome",
  "action_notice",
  "model_notice",
  "input_mirror",
  "channel_notice",
  "progress",
  "reaction",
  "conversation_reply",
  "emergency_stop_notice",
  "approval_dm",
  "task_proposal",
  "routine_notice",
  "routine_proposal",
  "channel_introduction",
  "publish_notice",
  "channel_scope_notice",
  "agent_admin_dm",
  "listen_change",
  "publish_dm",
  "look_around_post",
  "look_around_proposal",
  "budget_notice",
  "finish_dm",
  "thread_post",
  "handoff_line",
  "file_post",
] as const;
export type SurfaceOutboxKind = (typeof SURFACE_OUTBOX_KIND_VALUES)[number];

/** What each kind is to a channel's sender, each from its feature's file. */
export const SURFACE_OUTBOX_KIND_TABLE = {
  ...answerKinds,
  ...progressKinds,
  ...noticeKinds,
  ...channelKinds,
  ...proposalKinds,
  ...introductionKinds,
  ...lookAroundKinds,
  ...routineKinds,
  ...approvalKinds,
  ...agentAdminKinds,
  ...budgetKinds,
  ...finishKinds,
} as const satisfies SurfaceOutboxKindTable;

/** Every kind's row of the table; a kind missing any column does not compile. */
export type SurfaceOutboxKindTable = Record<
  SurfaceOutboxKind,
  SurfaceOutboxKindRow
>;

export type { SurfaceOutboxLook } from "./outbox-kinds/kind.ts";

/** How a row is shown: its body's mark, else its kind's. */
export function surfaceOutboxLook(row: {
  kind: SurfaceOutboxKind;
  body: Pick<SurfaceOutboxBody, "look">;
}): SurfaceOutboxLook {
  return row.body.look ?? SURFACE_OUTBOX_KIND_TABLE[row.kind].look;
}

type SurfaceOutboxSend =
  (typeof SURFACE_OUTBOX_KIND_TABLE)[SurfaceOutboxKind]["send"];

/** The kinds the table sends by `send`. */
export type SurfaceOutboxKindSentBy<S extends SurfaceOutboxSend> = {
  [K in SurfaceOutboxKind]: (typeof SURFACE_OUTBOX_KIND_TABLE)[K]["send"] extends S
    ? K
    : never;
}[SurfaceOutboxKind];

/** The same kinds, in the order `SURFACE_OUTBOX_KIND_VALUES` lists them. */
export function surfaceOutboxKindsSentBy<S extends SurfaceOutboxSend>(
  send: S,
): SurfaceOutboxKindSentBy<S>[] {
  return SURFACE_OUTBOX_KIND_VALUES.filter(
    (kind): kind is SurfaceOutboxKindSentBy<S> =>
      SURFACE_OUTBOX_KIND_TABLE[kind].send === send,
  );
}

/**
 * `uncertain`: the send was under way when its lease ran out or its answer
 * never came, so Slack may hold the message; it is never sent again.
 * `voided_by_delete`: one of its sources was deleted in Slack before its
 * send began, so it was never sent (`error_code` `source_deleted`).
 */
export type SurfaceOutboxStatus =
  | "pending"
  | "sending"
  | "sent"
  | "failed"
  | "uncertain"
  | "voided_by_delete";

/** What goes out, before Slack controls are escaped. */
export type SurfaceOutboxBody = SharedBody &
  AnswerBody &
  ProgressBody &
  NoticeBody &
  ChannelBody &
  ProposalBody &
  IntroductionBody &
  LookAroundBody &
  RoutineBody &
  ApprovalBody &
  AgentAdminBody &
  FinishBody;

/** A row as it is read; `SurfaceOutboxEntry` is one to write. */
export type SurfaceOutboxRow = {
  workspaceId: string;
  agentId: string;
  appId: string;
  installationId: string;
  kind: SurfaceOutboxKind;
  channelId: string;
  threadTs: string;
  /** The ephemeral's reader; set exactly for `notice`. */
  surfaceUserId: string | null;
  /**
   * The link whose thread the row reports to, fixed when it is enqueued;
   * null for a row outside a linked thread.
   */
  sessionLinkId: string | null;
  /** The session the console link opens; null for a refusal. */
  sessionId: string | null;
  body: SurfaceOutboxBody;
  /** The same key twice enqueues once. */
  dedupeKey: string;
  /**
   * The sources of the turn the row answers or tells of, as that turn holds
   * them; absent or null for none, and for a row of no one turn.
   */
  sources?: StoredSourceSet | null;
  /**
   * That turn's public id. An overflowed set is judged by the direct sources
   * of it and the turns before it, not of turns that came later.
   */
  sourcesTurn?: number | null;
  /** The web input an `input_mirror` row shows; absent or null otherwise. */
  inputId?: ConversationInputId | null;
  /** An `input_mirror` row's value, in its post's metadata: Slack's echo names it. */
  correlationId?: SlackMirrorCorrelationId | null;
  /**
   * A row bound for this web input's mirror thread. Until the mirror's post
   * is known the row is held, unsent, and its `channelId` and `threadTs`
   * are placeholders; the post's settle writes the thread in and frees it.
   * A row enqueued once the thread is known goes there at once.
   */
  heldForInputId?: ConversationInputId | null;
  /**
   * The message a `progress` or `handoff_line` row updates; set on those alone.
   * One key is one message of the installation, named after what it reports.
   */
  progressKey?: string | null;
  /**
   * The conversation turn a `conversation_reply` row answers, or a
   * `task_proposal` row's proposal was made in; set on those alone.
   */
  conversationTurnId?: ConversationTurnId | null;
  /** How long after it is written it may go; absent for at once. */
  dueInMs?: number;
  /** Written `failed` with `row_error`: putting its words in threw too long. */
  givenUp?: true;
};

export type SurfaceOutboxFence = { id: string; claimToken: string };

/**
 * The conversation a row speaks in, as the server reads it: a channel's team
 * and channel, or a DM's team (its D… channel is not kept on the
 * conversation).
 */
export type SurfaceConversationScope = {
  kind: ConversationKind;
  teamId: string;
  channelId: string | null;
};

export type SurfaceOutboxClaim = SurfaceOutboxRow &
  SurfaceOutboxFence & {
    /** Null or absent for a session told of its own channel alone. */
    told?: SurfaceToldPlace | null;
    /**
     * Attempts so far, this one included. A claim whose lease lapses before
     * beginSend or settle does not count.
     */
    attempts: number;
    /** How long every try has ended on the row's own error; null if the last did not. */
    rowErrorForMs?: number | null;
    /** How long ago the row was queued. */
    queuedForMs?: number;
    /** On a `conversation_reply`: whether a person called for it and waits. */
    personAsked?: boolean;
    /**
     * The parent conversation of the row's session, read at claim: the only
     * Slack channel the text may link to or name. Null or absent for a row
     * with no session, or a session with no parent conversation.
     */
    conversationScope?: SurfaceConversationScope | null;
  };

/**
 * Who a row goes out as: the agent's name and, for a task (a session with a
 * Slack link), that session's title, null while it has none.
 */
export type SurfaceOutboxPostedAs = {
  agentName: string;
  taskTitle: string | null;
};

/**
 * The AI line a post of an agent whose conversation rollout is `on` ends with.
 * `requestedBy`: the Werft name of whoever sent the turn the row answers or
 * asks about; null for a row of no such turn, or a name nobody can read.
 * `askedAbove`: that person's own post opened the row's thread, so a line short
 * of room may leave the name out. `channelsRead`: the line above it, of an
 * answer made from other channels.
 */
export type SurfaceAiLabel = {
  requestedBy: string | null;
  askedAbove?: true;
  /** They asked by this emoji on a message, not in words. */
  emoji?: SlackEmojiAsk;
  channelsRead?: AnswerChannelsRead;
};

/**
 * What beginSend read for a row about to go. `progress`, on a `progress`
 * row: the ts of the post its update edits, null when it posts, and whether
 * the message was already put up again once. `aiLabel`: absent while the
 * rollout is `off` or `shadow`. `text`: what goes out in place of the row's
 * own, whose words no longer hold. `alsoInTalk`: the DM shows it once as well.
 */
export type SurfaceOutboxBegun = SurfaceOutboxPostedAs & {
  text?: string;
  alsoInTalk?: true;
  progress?: { ts: string | null; reposted: boolean };
  aiLabel?: SurfaceAiLabel;
};

/** A row the lease ran out on mid-send, now `uncertain`. */
export type SurfaceOutboxLost = SurfaceOutboxRow & { id: string };

/**
 * Where a linked session's turns answer: the link's thread. `locale`: that
 * of whoever started the session, whom the thread is in their language for.
 */
export type SurfaceLinkedTurnTarget = {
  locale: UserLocale | null;
  sessionLinkId: string;
  sessionId: string;
  workspaceId: string;
  agentId: string;
  slackAppId: string;
  installationId: string;
  channelId: string;
  threadTs: string;
};

/** An ended turn of a live linked session that has no outbox row yet. */
export type SurfaceUnansweredTurn = SurfaceLinkedTurnTarget &
  SurfaceTurnNotes & {
    /** The public turn id, 1-based within the session. */
    turnId: number;
    /** The turn's sources, which its reply or failure notice carries on. */
    sources: StoredSourceSet | null;
    state: "completed" | "failed";
    /** The Slack account linked to whoever asked for the turn, if any. */
    requesterSlackUserId: string | null;
    /**
     * A wait woke the turn and it armed none after it: its reply is the result
     * the person who asked waited for, and calls them.
     */
    endsWait?: boolean;
    /** Why a failed turn ended (`no_capacity`); null or absent when unsaid. */
    terminalReason?: string | null;
    /** The session is paused: a resume that found no room went back to it. */
    sessionPaused?: boolean;
    /** Outcome unknown, no checkpoint: the thread's next message starts over. */
    startFreshOffered?: boolean;
    /** Of the first answer after a session started over; else null or absent. */
    startedOver?: { outsideUnknown: boolean } | null;
    /**
     * When the save the session went on from was made, of the first answer
     * after it whose people were not told as it was cut off; else absent.
     */
    wentOnFrom?: Date;
    /**
     * Of the first answer after an emergency stop cut the session off before
     * its work was saved: the save it went on from, or null for a new start.
     */
    stoppedUnsaved?: { savedAt: Date | null };
    /**
     * Of a turn whose worker went away: `again`, its input runs again by
     * itself, so its notice says that in place of [Continue]; `gave_up`, the
     * turn was the last such run, so its notice says the runs did not get it
     * going. Null or absent for any other turn.
     */
    cutTurnRetry?: "again" | "gave_up" | null;
    /**
     * Of a turn cut off once its last answer was given and before its work was
     * saved: `events` hold that answer, unless the thread is muted.
     */
    answeredUnsaved?: true;
    /**
     * The routine a cut-off turn ran for, when it is not known to be a
     * member's: its notice says so to whoever may go on from it. `name` is as
     * a person wrote it, null when the routine is not found.
     */
    outsideRoutine?: { name: string | null; by: "guest" | "unconfirmed" };
    /** Of a cut-off turn a person goes on from: it may have done something
     * outside. */
    reachedOutside?: true;
    /**
     * A failed turn a budget account refused (recordBudgetAccountRefusal):
     * its notice says so in place of "try again". `first`: the session's first
     * refusal while the limit holds (no told refusal on an earlier turn since
     * the last completed one, in the same budget month), told in the thread; a
     * later one goes only to the person who asked, except in a direct message.
     * `reserveCost`: the call's reserved cost (a decimal string) when only that
     * reserve took the account over its line; null when it spent to the line,
     * or an older image kept the refusal. `timeZone`: the budget time zone its
     * month lifts in; absent when an older image kept it, which lifts in UTC.
     * `liftsOn`: the day it lifts on there, absent likewise. `zero`: the agent
     * has no budget at all, told each time to the person who asked alone,
     * except in a direct message. `held`: other calls held what the call
     * needed, `reserveCost` being its own.
     * Null or absent otherwise.
     */
    budgetRefusal?: {
      owner: BudgetOwnerKind;
      first: boolean;
      reserveCost?: string | null;
      timeZone?: string | null;
      liftsOn?: string | null;
      zero?: true;
      held?: true;
    } | null;
    /**
     * What the person who asked is to the agent, read when `budgetRefusal`;
     * null for a guest, for someone who left, and in a channel shared with
     * another organization.
     */
    budgetZeroReader?: BudgetZeroReader | null;
    /**
     * Whether the thread may be told that too little of the budget is left:
     * only the workspace reads it, and no guest asked. Absent is no.
     */
    budgetTellable?: boolean;
    /**
     * Which of the session's own limits refused a call of the turn, as
     * recordSessionLimitRefusal kept it on the turn; null or absent when none
     * did, or the turn completed.
     */
    sessionLimit?: SessionRefusedLimit | null;
    /**
     * The final attempt's top-level assistant and tool_use event payloads,
     * in order; empty unless the turn completed.
     */
    events: { type: string; payload: unknown }[];
  };

/**
 * What an engine said on its own after a turn of a live linked session
 * ended (its events marked `after_turn`), up to one `result` that ends it,
 * with no follow-up row in the link's thread yet. Found only once the
 * turn's own reply or failure notice is in and past its sends, so the
 * follow-up never goes ahead of it; or once the work went on past a turn
 * whose thread hears only of its work's ends, which gets no reply.
 */
export type SurfaceAfterTurnReply = SurfaceLinkedTurnTarget & {
  /** The public turn id, 1-based within the session. */
  turnId: number;
  /** The turn's sources, which the follow-up carries on as its reply does. */
  sources: StoredSourceSet | null;
  /** The Slack account linked to whoever asked for the turn, if any. */
  requesterSlackUserId: string | null;
  /** The ending result's sequence in its attempt: one follow-up each. */
  resultSequence: number;
  /** The ending result's event id: where the next page starts. */
  resultId: string;
  /** No work is left, some is, it ended with no word, or was stopped first. */
  telling: "ended" | "running" | "last" | "stopped";
  /**
   * The top-level assistant and tool_use payloads up to this result, in order;
   * of work stopped, those up to each earlier one not told yet before them.
   */
  said: { type: string; payload: unknown }[][];
};

/**
 * A channel the agent now reads every message of (`stillListened`): its
 * switch is raised, the binding is `ready`,
 * `on`, listening `free`, not shared with another organization, and the bot
 * is in it. `noticeVersion`: the latest version that asked to tell channels anew, so
 * a version that only rewords it is told nothing new. `attempt`: how many
 * rows the channel took for it before, all failed unsent.
 */
export type SurfaceChannelNoticeTarget = {
  workspaceId: string;
  agentId: string;
  slackAppId: string;
  installationId: string;
  teamId: string;
  channelId: string;
  noticeVersion: SlackNoticeVersion;
  attempt: number;
};

/**
 * The line of its monthly budget an agent stands at, which its home channel
 * has not been told of (`slackBudgetNoticeDedupeKey`). `short`: its work
 * stopped before the line. `locale`: the language of the agent's active
 * release, null for none.
 */
export type SurfaceBudgetNoticeTarget = {
  workspaceId: string;
  agentId: string;
  slackAppId: string;
  installationId: string;
  channelId: string;
  accountId: string;
  line: AgentBudgetAlertLine;
  short: boolean;
  locale: UserLocale | null;
};

/**
 * A request a person made in Slack that has not started a while after it
 * could: its thread hears of it once.
 */
export type SurfaceLateStart = SurfaceLinkedTurnTarget & {
  /** The line's key, one per thread and request: `start_late:<link>:<turn>`. */
  lineKey: string;
};

/**
 * What a link that hears only of its work's ends (`notify_only`,
 * `progress`) owes beside its turns' replies and failures: `started`, a
 * `notify_only` thread's one start line; `needs_input`, a request a person
 * can answer that no card shows (the link posts none), numbered by the
 * lowest turn waiting; `recovery`, the session waiting on a recovery
 * decision, numbered by its last turn. Each is said once.
 */
export type SurfaceWorkReportDue = SurfaceLinkedTurnTarget & {
  /** `unanswered`: the thread's next message starts the session over. */
  report: "started" | "needs_input" | "recovery" | "unanswered";
  /** Null for `started`. */
  turnId: number | null;
  /** For `needs_input`, the requests that turn has asked; else null. */
  round: number | null;
  /** Whoever started the work, to be called on a person needed. */
  requesterSlackUserId: string | null;
};

/**
 * A turn of a live linked session asked from the web or the API that the
 * thread has not been shown yet.
 */
export type SurfaceUnpostedInstruction = SurfaceLinkedTurnTarget & {
  turnId: number;
  sources: StoredSourceSet | null;
  channel: "web" | "api";
  message: string;
  /** Who sent it; null for an API key no person created. */
  senderName: string | null;
  /** The Slack account linked to the sender, if any. */
  senderSlackUserId: string | null;
};

/**
 * A web input still owed its Slack mirror, and where the mirror goes.
 * `known`: its topic's thread, or, for a topic Slack has not placed
 * (`threadTs` ""), the top of its channel, or of the person's DM a placed
 * topic of theirs names. `open_dm`: a DM no topic has placed yet, which the
 * app may open with `dmUserId` (`im:write`). `web_only`: a DM input that
 * stays on the web, since the DM is turned off or the app may not open it.
 */
export type UnmirroredWebInput = {
  inputId: ConversationInputId;
  workspaceId: string;
  agentId: string;
  slackAppId: string;
  installationId: string;
  body: string;
  senderName: string | null;
  /** The sender's Slack account in the installation's team, if linked. */
  senderSlackUserId: string | null;
  locale: UserLocale | null;
} & (
  | { place: "known"; channelId: string; threadTs: string }
  | { place: "open_dm"; dmUserId: string }
  | { place: "web_only"; reason: "dm_off" | "no_dm_scope" }
);

/**
 * Which card a pressed message is said to be: a permission or question
 * card by its request, a turn's notice by the turn's public id.
 */
export type SurfacePostedCardKey =
  | { kind: "prompt"; requestId: string }
  | { kind: "turn"; turnId: number };

/** Where a session's progress message is: its link, the agent and the thread. */
export type SurfaceProgressLink = {
  id: string;
  agentId: string;
  channelId: string;
  threadId: string;
};

export type SurfaceOutboxSettle =
  | { status: "sent"; slackTs: string }
  /** `retryInMs`: the wait Slack asked for, kept for a progress message's next update. */
  | { status: "failed"; errorCode: string; retryInMs?: number }
  | { status: "uncertain"; errorCode: string }
  | { status: "pending"; retryInMs: number; errorCode: string };

/**
 * What a posted card shows: its buttons (`open`, and the three words an
 * earlier version wrote for a push's), or how it ended (`done` for a turn's
 * notice from before the cards, and for a push's).
 */
export type SurfaceCardRendered =
  | CardChoice
  // A wait's line while an emergency stop holds the wait: it may open again.
  | "waitStopped"
  // The same while it goes with a person's next words.
  | "waitForWords"
  // The same once it was turned off, over its [Turn on].
  | "waitOff"
  // The same with no button, until it may be turned on again.
  | "waitOffHeld"
  | "allowed"
  | "allowedSession"
  | "denied"
  | "answered"
  | "expired"
  | "waitEnded"
  | "besideDenied"
  | "closed"
  | "stopped"
  | "workspaceStopped"
  | "done"
  | "started"
  // A routine draft's card whose routine ended with its deleted agent.
  | "ended"
  // A notice that stood until its thing ended (`STANDING_RULES`): how, over
  // its words, which stay.
  | Exclude<StandingMark, "up">
  // One still up whose row came to say something else: the notice it shows.
  | `said:${SlackNoticeName | ""}`
  // A channel introduction's card: each task's state in its order, so the
  // card drawn when the second task started is not the one the first drew.
  | `items:${string}`
  // A routine's card: which of what it has shown.
  | `card:${number}:${"open" | "done"}`
  // A reply's line of whom the work waits for, or that it names nobody.
  | `foot:${string}`;

/** A task proposal's post as its redraw reads it. */
export type SurfaceCardProposal = {
  state: TaskProposalState;
  /** Its task's session, once it opened. */
  sessionId: string | null;
  /** Its starter's linked Slack account in the post's team, if any. */
  starterSlackUserId: string | null;
  /** The post its task works under, when that is not the card's thread. */
  startPostTs?: string | undefined;
  /** The routine it turned on ended, its agent deleted. */
  agentDeleted?: true;
};

/** One task a channel introduction's card offers, as its redraw reads it. */
export type SurfaceCardIntroductionItem = SurfaceCardProposal & {
  proposalId: string;
};

export type SurfaceCardFence = { id: string; claimToken: string };

export type SurfaceCardClaim = SurfaceCardFence & {
  workspaceId: string;
  appId: string;
  sessionId: string | null;
  channelId: string;
  /** Whose channel it is; without it, who reads the card is not known. */
  install?: { agentId: string; installationId: string };
  threadTs?: string;
  messageTs: string;
  dedupeKey: string;
  body: SurfaceOutboxBody;
  rendered: SurfaceCardRendered | null;
  uncertainRev: number;
  /** An edit of unknown outcome is on record: it sends regardless. */
  uncertain: boolean;
  /** Taken over from a writer whose lease ran out: it sends regardless. */
  inherited: boolean;
  /** The line the redrawn card ends with, read at claim; see `SurfaceOutboxBegun`. */
  aiLabel?: SurfaceAiLabel;
  /** Failures so far, rate limits not counted. */
  attempts: number;
  kind: SurfaceOutboxKind;
  /** Whose direct message a `by_dm` row went to, its `channelId` the thread's. */
  surfaceUserId: SurfaceOutboxRow["surfaceUserId"];
  /** The session's parent conversation, as the outbox claim reads it. */
  conversationScope?: SurfaceConversationScope | null;
  /**
   * The thread is its session's no longer, or its channel's calls are turned
   * off: once its request ends, the card says so and neither what was asked
   * nor the answer.
   */
  detached?: boolean;
  /** As on `SurfaceOutboxClaim`: held, the card is drawn as a detached one's. */
  told?: SurfaceToldPlace | null;
};

/** A card still waiting on its request. */
type CardChoice =
  | "open"
  | "reject_only"
  | "open_requester_left"
  | "reject_only_requester_left";

/**
 * The `slack` role's redraws of posted cards. Every write after `claim` is
 * fenced by its token except `uncertain`, which must land even when the lease
 * is lost.
 */
export interface SurfaceCardSettleStore {
  /**
   * Marks `due` the sent cards whose request moved on from what they show:
   * answered or closed (web, expiry, session close), a push closed, a
   * turn's notice whose turn waits no more, a task proposal that expired, a
   * wait's line whose wait ended, any notice whose thing ended
   * (`STANDING_RULES`) or whose row says something else than its post; and the
   * replies whose line names a wait that changed. Returns how many.
   */
  markDue(): Promise<number>;
  /** Marks one card `due` (its press), unless abandoned. */
  markDueAt(card: { channelId: string; messageTs: string }): Promise<boolean>;
  /**
   * Marks `due` the push, tool permission and question cards still showing
   * a choice in one channel of an install, whose requester may have joined
   * or left it; one being drawn
   * now is drawn again `windowMs` later. Returns how many.
   */
  markChoiceCardsDueIn(input: {
    installationId: string;
    channelId: string;
    windowMs: number;
  }): Promise<number>;
  /** Edits that outlived the lease and its grace become uncertain. */
  expireInflight(input: { graceMs: number; windowMs: number }): Promise<number>;
  /**
   * `due` cards, and ones whose uncertain window passed, with no lease left
   * (after its grace) and no `settle_next_at` ahead; `only` narrows to one.
   */
  claim(input: {
    limit: number;
    leaseMs: number;
    graceMs: number;
    only?: { channelId: string; messageTs: string };
  }): Promise<SurfaceCardClaim[]>;
  /** The card's request as stored now; null when it is gone. */
  card(claim: SurfaceCardClaim): Promise<SurfacePromptCard | null>;
  /** True while the card is a turn's notice whose turn still waits. */
  turnWaits(claim: SurfaceCardClaim): Promise<boolean>;
  /** What became of the thing a notice is about, read as it is drawn. */
  standing(claim: SurfaceCardClaim): Promise<SurfaceCardStanding>;
  /**
   * The proposal a `task_proposal` or `routine_proposal` card names; null
   * for any other card, or a proposal that is gone.
   */
  proposal(claim: SurfaceCardClaim): Promise<SurfaceCardProposal | null>;
  /** The tasks a `channel_introduction` card offers, in its order; none for any other card. */
  introduction(claim: SurfaceCardClaim): Promise<SurfaceCardIntroductionItem[]>;
  /** The wait a line with a [Turn off] names; null when it is gone, or for any other card. */
  wait(claim: SurfaceCardClaim): Promise<SurfaceCardWait | null>;
  /** The edit's start, or null when the lease is lost or nearly over. */
  beginSend(
    fence: SurfaceCardFence,
    minLeaseLeftMs: number,
  ): Promise<Date | null>;
  /**
   * An edit that succeeded. An end state settles the row; the uncertainty
   * clears only as in the thread status writer.
   */
  finish(
    fence: SurfaceCardFence,
    sent: {
      rendered: SurfaceCardRendered;
      uncertainRev: number;
      windowMs: number;
    },
  ): Promise<boolean>;
  /** Shows what it showed already: release the row as drawn. */
  skip(fence: SurfaceCardFence): Promise<boolean>;
  /** An edit whose outcome is unknown; lands without the lease. */
  uncertain(
    fence: SurfaceCardFence,
    startedAt: Date,
    windowMs: number,
  ): Promise<void>;
  /** Try again no sooner than `retryInMs`; `failed` counts an attempt. */
  defer(
    fence: SurfaceCardFence,
    /** A null `error` keeps the one recorded before. */
    input: { retryInMs: number; failed: boolean; error: string | null },
  ): Promise<boolean>;
  /** Slack takes no more edits of it. */
  abandon(fence: SurfaceCardFence, error: string): Promise<boolean>;
}

export interface SurfaceOutboxStore {
  /** Absent in stores without the thread status table. */
  threadStatus?: SurfaceThreadStatusStore;
  /** What the line under row `id` says now; null for a row with none. */
  postFoot?(id: string): Promise<SurfacePostFoot | null>;
  /** Absent in stores without the card settle columns. */
  cards?: SurfaceCardSettleStore;
  /**
   * `duplicate`: a row with its key is there, or the conversation turn it is
   * of was deleted; nothing is written.
   * `link_closed`: the entry's link is closed, and the entry is not the
   * notice that one of that link's own rows went uncertain.
   * `whileHome`: insert only while that binding is the agent's live home
   * and that release is active, checked under share locks so a home move
   * or an activation committing meanwhile is waited for, not missed.
   */
  enqueue(
    entry: SurfaceOutboxEntry,
    whileHome?: { bindingId: string; releaseId: string },
  ): Promise<"enqueued" | "duplicate" | "not_home" | "link_closed">;
  /**
   * The language of the user that Slack account is linked to, if any; with
   * `agentId`, for a reader with none, the one the agent's active release
   * fixes, if it fixes one.
   */
  readerLocale(reader: {
    workspaceId: string;
    teamId: string;
    surfaceUserId: string;
    agentId?: string;
  }): Promise<UserLocale | null>;
  /**
   * Moves each live link's mark past the turns that need nothing more: those
   * with their outbox row, interrupted or cancelled, or ended before the
   * link. A turn still running or waiting stops it. Returns links moved.
   */
  advanceAnswered(): Promise<number>;
  /**
   * Closes, oldest first and at most `limit`, the open links of closed
   * sessions that are owed nothing more (their last report is in), revoked
   * ones aside: `completed` after the owner's close, else `abandoned`.
   * `ended_by_person`: only of those a person ended. Returns links closed.
   */
  closeFinishedLinks(
    limit: number,
    which?: "all" | "ended_by_person",
  ): Promise<number>;
  /**
   * Linked turns past the link's mark, asked from the web or the API after
   * the link, with no `instruction` row yet; neither cancelled nor
   * interrupted.
   */
  unpostedInstructions(limit: number): Promise<SurfaceUnpostedInstruction[]>;
  /**
   * Web inputs owed a Slack mirror with no `input_mirror` row yet, oldest
   * first. A topic Slack has not placed has only its earliest such input
   * mirrored: that post places it, and the rest go into its thread after.
   */
  unmirroredInputs(limit: number): Promise<UnmirroredWebInput[]>;
  /**
   * The input stays on the web: an input still `pending` with no post and
   * no mirror row becomes `not_target`, and the rows held for its thread
   * close. False when it was no longer such an input.
   */
  dropInputMirror(inputId: ConversationInputId): Promise<boolean>;
  /**
   * Closes, unsent, the rows held for a web input's thread longer than
   * `holdMs` (`failed`, `input_unplaced`); an input still unplaced is
   * marked `unconfirmed`. No new thread is opened for them. So is a web
   * input received longer than `holdMs` ago that no mirror row was enqueued
   * for: Slack is asked nothing more for it.
   */
  closeOverdueHeld(holdMs: number): Promise<number>;
  /**
   * A post of this app Slack sent back whose message metadata names a
   * mirror's correlation id: when exactly one `uncertain` mirror of that
   * app and channel has it, that row is `sent` with the post's ts, its
   * input takes the post as its alias and the rows held for it go. No
   * candidate, or more than one, links nothing. Text is never compared.
   */
  matchMirrorEcho(echo: {
    workspaceId: string;
    slackAppId: string;
    correlationId: SlackMirrorCorrelationId;
    channelId: string;
    ts: string;
  }): Promise<"linked" | "no_candidate" | "ambiguous">;
  /**
   * Linked turns past the link's mark that ended without their outbox
   * row. A turn that owes an `instruction` row waits for it,
   * so the answer never goes ahead of what it answers.
   */
  unansweredTurns(limit: number): Promise<SurfaceUnansweredTurn[]>;
  /**
   * What engines said after their turns ended, in threads that still hear
   * of turns, that has no follow-up row (`slackAfterTurnDedupeKey`), oldest
   * first; with `after` (a `resultId`), only those past it, so a page of
   * answers with nothing to say is passed. News on the way is not among them.
   */
  afterTurnReplies(
    limit: number,
    after?: string,
  ): Promise<SurfaceAfterTurnReply[]>;
  /**
   * The late starts live threads were not told of, but in one keeping a
   * progress message, which says so itself; and those told of that are over.
   */
  lateStarts?(limit: number): Promise<SurfaceLateStart[]>;
  /**
   * Live primary links that keep a progress message (`report_mode`
   * progress) and have a thread, whose message is owed an update: its
   * session has an unfinished turn or its message is up, and what it should
   * show differs from its last update. A worker counts as waiting for room
   * past `waitedMs`.
   */
  progressDue?(limit: number, waitedMs: number): Promise<SurfaceProgressDue[]>;
  /**
   * Live links that hear only of their work's ends and owe a line beside
   * their turns' replies (SurfaceWorkReportDue), not yet in.
   */
  workReportsDue?(limit: number): Promise<SurfaceWorkReportDue[]>;
  /**
   * Channels the agent reads every message of that have not been told so
   * under the current notice (`slackChannelNoticeDedupeKey`).
   */
  unnoticedChannels?(limit: number): Promise<SurfaceChannelNoticeTarget[]>;
  /** Budget lines agents stand at whose home channel was not told yet. */
  untoldBudgetAlerts?(limit: number): Promise<SurfaceBudgetNoticeTarget[]>;
  /**
   * The card posted as that message for that request, or null when no
   * `input_notice` row of the session sent it.
   */
  promptCard(input: {
    sessionId: string;
    requestId: string;
    channelId: string;
    messageTs: string;
  }): Promise<SurfacePromptCard | null>;
  /**
   * The link whose thread keeps the session's progress message (a primary
   * link with a thread), open or closed but not revoked; null when it has
   * none.
   */
  progressLink(sessionId: string): Promise<SurfaceProgressLink | null>;
  /**
   * The link of the card a row of the session sent as that message (its
   * channel and ts) for that key, a mirror link's when the card went out on
   * one; "earlier" when a row of that key in that channel cannot be tied
   * to the message (posted by an earlier version without its link, or with
   * no ts recorded); null when no row did, or its link is revoked.
   */
  postedCard(input: {
    sessionId: string;
    /** The pressing app's agent: an "earlier" row is only ever its own. */
    agentId: string;
    channelId: string;
    messageTs: string;
    card: SurfacePostedCardKey;
  }): Promise<SurfaceProgressLink | "earlier" | null>;
  /** Requests of live linked sessions without their `input_notice` row. */
  unpromptedRequests(limit: number): Promise<SurfacePendingPrompt[]>;
  /**
   * Requests of sessions attached to a thread for their requester alone
   * (ThreadPersonalSession) without their `notice` row to that requester;
   * none of a requester with no Slack account linked to the thread's team.
   */
  unpromptedOwnerRequests(limit: number): Promise<SurfaceOwnerPrompt[]>;
  /** Moves `sending` rows whose lease ran out to `uncertain`. */
  expireSending(): Promise<SurfaceOutboxLost[]>;
  /**
   * Fails `pending` rows with nowhere left to go: a revoked installation, or
   * a link revoked, muted or turned to summary since the row was enqueued.
   * `late`: an answer given after its turn over a day ago, sent for or not.
   */
  closeUnaddressed(): Promise<
    (Pick<SurfaceOutboxLost, "id" | "kind" | "channelId"> & {
      late?: "tried" | "untried";
    })[]
  >;
  /** `uncertain` replies Slack could not settle either, not told of yet. */
  untoldUncertain(limit: number): Promise<SurfaceOutboxLost[]>;
  /**
   * Due `pending` rows under a lease from the database clock. They stay
   * `pending` until beginSend, so a crash before the send is claimed again.
   */
  claim(input: {
    limit: number;
    leaseMs: number;
  }): Promise<SurfaceOutboxClaim[]>;
  /**
   * `sending` from here on: a lease that runs out now leaves it `uncertain`.
   * `voided_by_delete`: a source of the row was deleted in Slack, and the
   * row is settled so; nothing may go out. Begun, who the row goes out as
   * when the store reads it, under the same locks: a title whose message
   * Slack deleted is never sent; `true` when it reads none.
   * `rate_limited`: a rate limit a send of another row ran into covers this
   * one; it is released, unsent and uncounted, until the limit ends.
   */
  beginSend(
    fence: SurfaceOutboxFence,
  ): Promise<
    boolean | "voided_by_delete" | "rate_limited" | SurfaceOutboxBegun
  >;
  /** False when the lease was lost: the row is someone else's now. */
  /**
   * False when the lease was lost. A sent `input_mirror` row gives its input
   * the post as its Slack alias in the same transaction, and its topic too
   * when the topic had none; `topic_alias_taken` when another topic already
   * holds that thread (a reply taken before this), which is left as it is.
   */
  settle(
    fence: SurfaceOutboxFence,
    outcome: SurfaceOutboxSettle,
  ): Promise<boolean | "topic_alias_taken">;
}

// The outbox as each of its users sees it. A user depends on the narrow port
// it needs; only the store's implementation and the wiring name the whole.

/** Puts a message in the outbox, written in its reader's language. */
export type SurfaceOutboxWriter = Pick<
  SurfaceOutboxStore,
  "enqueue" | "readerLocale"
>;

/**
 * What a pass finds still to say: turns, requests, progress, notices; and a
 * web input it leaves on the web instead.
 */
export type SurfaceOutboxDue = Pick<
  SurfaceOutboxStore,
  | "dropInputMirror"
  | "unansweredTurns"
  | "afterTurnReplies"
  | "lateStarts"
  | "progressDue"
  | "workReportsDue"
  | "unnoticedChannels"
  | "untoldBudgetAlerts"
  | "unpostedInstructions"
  | "unmirroredInputs"
  | "unpromptedRequests"
  | "unpromptedOwnerRequests"
>;

/** A message's send from claim to settle, and the passes that close the rest. */
export type SurfaceOutboxDelivery = Pick<
  SurfaceOutboxStore,
  | "claim"
  | "beginSend"
  | "settle"
  | "expireSending"
  | "closeUnaddressed"
  | "untoldUncertain"
  | "advanceAnswered"
  | "closeFinishedLinks"
  | "closeOverdueHeld"
  | "threadStatus"
  | "postFoot"
>;

/** The cards a person answers on, and the label an agent's post carries. */
export type SurfaceOutboxCards = Pick<
  SurfaceOutboxStore,
  "cards" | "promptCard" | "progressLink" | "postedCard"
>;

/** A mirrored input's own post, seen coming back as an event. */
export type SurfaceMirrorEchoes = Pick<SurfaceOutboxStore, "matchMirrorEcho">;
